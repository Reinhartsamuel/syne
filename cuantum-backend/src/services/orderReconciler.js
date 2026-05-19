import { Order } from '../models.js';
import { getClient, loadMarkets } from '../adapters/ccxtUnified.js';
import { watchFillAndPlaceTp } from './watchFillAndPlaceTp.js';

const INTERVAL_MS = 60 * 1000; // 1 minute
const RECONCILE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 hours

function isOkxOrderNotFound(err) {
    const msg = String(err?.message || err || '');
    return msg.includes('"code":"51603"') || msg.toLowerCase().includes('order does not exist');
}

export function startOrderReconciler() {
    console.log('[Reconciler] Started background order reconciliation');
    const tick = async () => {
        try {
            await reconcileOrders();
        } catch (e) {
            console.error('[Reconciler] Loop error:', e);
        } finally {
            setTimeout(tick, INTERVAL_MS);
        }
    };
    tick();
}

async function reconcileOrders() {
    const cutoff = new Date(Date.now() - RECONCILE_WINDOW_MS);
    
    // Find submitted orders
    const orders = await Order.find({
        status: 'submitted',
        createdAt: { $gt: cutoff },
        venueOrderId: { $exists: true, $ne: '' }
    }).populate({
        path: 'follower',
        populate: [
            { path: 'exchangeAccount' },
            { path: 'strategy' }
        ]
    }).lean();

    if (!orders.length) return;

    console.log(`[Reconciler] checking ${orders.length} submitted orders`);

    // Group by exchange account to avoid creating clients repeatedly
    const ordersByAccount = {};
    for (const order of orders) {
        if (!order.follower || !order.follower.exchangeAccount) continue;
        const accId = order.follower.exchangeAccount._id.toString();
        if (!ordersByAccount[accId]) {
            ordersByAccount[accId] = {
                account: order.follower.exchangeAccount,
                orders: []
            };
        }
        ordersByAccount[accId].orders.push(order);
    }

    // Process each account
    for (const accId in ordersByAccount) {
        const { account, orders } = ordersByAccount[accId];
        await processAccountOrders(account, orders);
    }

    const tpOrders = await Order.find({
        status: { $in: ['submitted', 'open'] },
        tag: { $regex: '^tp' },
        createdAt: { $gt: cutoff },
        venueOrderId: { $exists: true, $ne: '' }
    }).populate({
        path: 'follower',
        populate: [
            { path: 'exchangeAccount' },
            { path: 'strategy' }
        ]
    }).lean();

    if (!tpOrders.length) return;

    const tpsByAccount = {};
    for (const order of tpOrders) {
        if (!order.follower || !order.follower.exchangeAccount) continue;
        const accId = order.follower.exchangeAccount._id.toString();
        if (!tpsByAccount[accId]) {
            tpsByAccount[accId] = {
                account: order.follower.exchangeAccount,
                orders: []
            };
        }
        tpsByAccount[accId].orders.push(order);
    }

    for (const accId in tpsByAccount) {
        const { account, orders } = tpsByAccount[accId];
        await processTpOrders(account, orders);
    }
}

async function processAccountOrders(account, orders) {
    try {
        const { venue, apiKey, apiSecret, apiPass } = account;
        if (!apiKey || !apiSecret) return;

        const ex = getClient(venue, { apiKey, apiSecret, apiPass });
        await loadMarkets(ex);

        for (const order of orders) {
            try {
                // Fetch order from exchange
                let fetched;
                try {
                    const fetchParams = venue === 'bybit' ? { acknowledged: true } : undefined;
                    fetched = await ex.fetchOrder(order.venueOrderId, order.symbol, fetchParams);
                } catch (e) {
                    // Fallback: If fetchOrder failed, try history (especially for Bybit/OKX)
                    // "Order not found" often means it's moved to history
                    if (venue === 'bybit' || venue === 'okx') {
                         try {
                             // Try searching in closed/canceled history specifically by ID
                             // Bybit/OKX support filtering by orderId in history endpoints via params
                             const closed = await ex.fetchClosedOrders(order.symbol, undefined, 5, { orderId: order.venueOrderId });
                             if (closed && closed.length) {
                                 fetched = closed.find(o => String(o.id) === String(order.venueOrderId));
                             }
                             
                             if (!fetched) {
                                 const canceled = await ex.fetchCanceledOrders(order.symbol, undefined, 5, { orderId: order.venueOrderId });
                                 if (canceled && canceled.length) {
                                     fetched = canceled.find(o => String(o.id) === String(order.venueOrderId));
                                 }
                             }
                         } catch (histErr) {
                             // Ignore history fetch errors, allow original error to be thrown
                         }
                    }
                    
                    if (!fetched) throw e;
                }
                
                if (fetched) {
                    const status = fetched.status; // 'open', 'closed', 'canceled', 'expired', 'rejected'
                    let filled = parseFloat(fetched.filled || 0);
                    const avgPrice = parseFloat(fetched.average || fetched.price || 0);
                    
                    // OKX Specific: Normalize contract size to base currency
                    // OKX returns 'filled' in contracts (e.g. 1), but we want coins (e.g. 0.01)
                    if (venue === 'okx' && filled > 0) {
                        try {
                             const market = ex.market(order.symbol);
                             const ctVal = Number(market.contractSize || market.info?.ctVal || 0);
                             if (ctVal > 0) {
                                 // Check if filled is likely in contracts (integer-ish) vs coins (float)
                                 // But safest is to always multiply if it's OKX Swap/Futures
                                 if (market.swap || market.future) {
                                     filled = filled * ctVal;
                                 }
                             }
                        } catch (_) {}
                    }
                    
                    let newStatus = order.status;
                    
                    // Logic Update: If any fill occurred, consider it filled (matching watchFillAndPlaceTp behavior)
                    if (filled > 0) {
                        newStatus = 'filled';
                    } else if (status === 'canceled' || status === 'expired' || status === 'rejected') {
                        newStatus = 'canceled';
                    } else if (status === 'closed' && filled <= 0) {
                        // 'closed' with 0 filled usually means canceled
                        newStatus = 'canceled';
                    }

                    // If we found a change or we have better data (filledQty)
                    const isFilledNow = newStatus === 'filled';
                    const wasFilled = order.status === 'filled';
                    
                    // Check for significant quantity change (increase OR correction)
                    // We allow correction (reduction) if the difference is significant, to fix OKX contract vs coin issues
                    const qtyChanged = Math.abs(filled - (order.filledQty || 0)) > 0.0000001;
                    
                    if (newStatus !== order.status || (isFilledNow && qtyChanged)) {
                        await Order.updateOne(
                            { _id: order._id },
                            { 
                                status: newStatus,
                                filledQty: filled,
                                filledPrice: avgPrice,
                                updatedAt: new Date()
                            }
                        );
                        console.log(`[Reconciler] Updated order ${order._id} (${order.symbol}): ${order.status} -> ${newStatus}, Qty: ${order.filledQty} -> ${filled}`);
                        
                        if (newStatus === 'filled' && !order.linkedTp) {
                             console.warn(`[Reconciler] ⚠️  WARNING: Order ${order.venueOrderId} filled but NO Linked TP found. Attempting rescue...`);
                             
                             // Rescue: Trigger watchFillAndPlaceTp immediately
                             // It will detect "filled" instantly and place TP
                             const strategy = order.follower.strategy;
                             const tpOffsetPct = strategy?.config?.tpOffsetPct || 0.002;
                             
                             watchFillAndPlaceTp({
                                venue: account.venue,
                                credentials: { apiKey, apiSecret, apiPass },
                                symbol: order.symbol,
                                side: order.side,
                                orderId: order.venueOrderId,
                                entryPrice: order.filledPrice || avgPrice || order.price,
                                qty: order.filledQty || filled || order.qty,
                                hedgeMode: !!order.follower.hedgeMode,
                                marginMode: order.follower.marginMode || 'cross',
                                logPfx: `[RescueTP][${order.venueOrderId}] `,
                                followerId: order.follower._id,
                                strategyId: strategy?._id,
                                tpRules: order?.meta?.tpRules || strategy?.tp_rules || 'per_entry',
                                tpOffsetPct
                             }).catch(e => console.error(`[Reconciler] Rescue TP failed: ${e.message}`));
                        }
                    }
                }
            } catch (e) {
                // Order might not exist (e.g. 404) or API error
                if (venue === 'okx' && isOkxOrderNotFound(e)) {
                    await Order.updateOne(
                        { _id: order._id },
                        { status: 'canceled', note: 'not_found', updatedAt: new Date() }
                    );
                    console.log(`[Reconciler] OKX order not found, marking canceled ${order.venueOrderId}`);
                    continue;
                }
                console.warn(`[Reconciler] Failed to fetch order ${order.venueOrderId} (${venue}): ${e.message}`);
            }
        }
    } catch (e) {
        console.error(`[Reconciler] Account error ${account.venue}: ${e.message}`);
    }
}

async function processTpOrders(account, orders) {
    try {
        const { venue, apiKey, apiSecret, apiPass } = account;
        if (!apiKey || !apiSecret) return;

        const ex = getClient(venue, { apiKey, apiSecret, apiPass });
        await loadMarkets(ex);

        for (const order of orders) {
            try {
                let fetched;
                try {
                    const fetchParams = venue === 'bybit' ? { acknowledged: true } : undefined;
                    fetched = await ex.fetchOrder(order.venueOrderId, order.symbol, fetchParams);
                } catch (e) {
                    if (venue === 'bybit' || venue === 'okx') {
                        try {
                            const closed = await ex.fetchClosedOrders(order.symbol, undefined, 5, { orderId: order.venueOrderId });
                            if (closed && closed.length) {
                                fetched = closed.find(o => String(o.id) === String(order.venueOrderId));
                            }
                            if (!fetched) {
                                const canceled = await ex.fetchCanceledOrders(order.symbol, undefined, 5, { orderId: order.venueOrderId });
                                if (canceled && canceled.length) {
                                    fetched = canceled.find(o => String(o.id) === String(order.venueOrderId));
                                }
                            }
                        } catch {}
                    }
                    if (!fetched) throw e;
                }

                if (fetched) {
                    const status = fetched.status;
                    let filled = parseFloat(fetched.filled || 0);
                    const avgPrice = parseFloat(fetched.average || fetched.price || 0);

                    if (venue === 'okx' && filled > 0) {
                        try {
                            const market = ex.market(order.symbol);
                            const ctVal = Number(market.contractSize || market.info?.ctVal || 0);
                            if (ctVal > 0) {
                                if (market.swap || market.future) {
                                    filled = filled * ctVal;
                                }
                            }
                        } catch (_) {}
                    }

                    let newStatus = order.status;
                    if (filled > 0) {
                        newStatus = 'closed';
                    } else if (status === 'canceled' || status === 'expired' || status === 'rejected') {
                        newStatus = 'canceled';
                    } else if (status === 'closed' && filled <= 0) {
                        newStatus = 'canceled';
                    }

                    const qtyChanged = Math.abs(filled - (order.filledQty || 0)) > 0.0000001;
                    if (newStatus !== order.status || qtyChanged) {
                        await Order.updateOne(
                            { _id: order._id },
                            {
                                status: newStatus,
                                filledQty: filled,
                                filledPrice: avgPrice,
                                updatedAt: new Date()
                            }
                        );
                        if (newStatus === 'closed' && filled > 0 && avgPrice > 0) {
                            let entry = null;
                            try {
                                entry = await Order.findOne({ linkedTp: order._id });
                            } catch {}
                            const entryPrice = Number(order.meta?.entryPrice || entry?.filledPrice || entry?.price || 0);
                            const qty = Number(filled || order.qty || 0);
                            if (entryPrice > 0 && qty > 0) {
                                const isLong = entry ? String(entry.side || '').toLowerCase() === 'buy' : String(order.side || '').toLowerCase() === 'sell';
                                const pnl = isLong ? (avgPrice - entryPrice) * qty : (entryPrice - avgPrice) * qty;
                                await Order.updateOne(
                                    { _id: order._id },
                                    { realizedPnl: pnl, pnlSettled: false }
                                );
                                if (entry) {
                                    await Order.updateOne(
                                        { _id: entry._id },
                                        { status: 'closed', realizedPnl: pnl, pnlSettled: false }
                                    );
                                }
                            }
                        }
                    }
                }
            } catch (e) {
                if (venue === 'okx' && isOkxOrderNotFound(e)) {
                    await Order.updateOne(
                        { _id: order._id },
                        { status: 'canceled', note: 'not_found', updatedAt: new Date() }
                    );
                    console.log(`[Reconciler] OKX TP not found, marking canceled ${order.venueOrderId}`);
                    continue;
                }
                console.warn(`[Reconciler] Failed to fetch TP ${order.venueOrderId} (${venue}): ${e.message}`);
            }
        }
    } catch (e) {
        console.error(`[Reconciler] TP account error ${account.venue}: ${e.message}`);
    }
}
