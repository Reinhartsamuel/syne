// server/src/orderRouter.js (ESM)
import mongoose from 'mongoose';
import { Strategy, Follower, ExchangeAccount } from './models.js';
import {
  getClient,
  loadMarkets,
  normalizeSymbolInput,
  resolveMarketSymbol,
  setTradingMode,
  placeLimit,
} from './adapters/exchanges.js';

import {
  noteFill,
  maybeAdjustTpAfterN,
  placeImmediateTpForPending,
} from './services/tpManager.js';
import { logTradeEvent } from './services/tradeLogger.js';

const C = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  dim: '\x1b[2m',
};

function fmt(n, d = 8) {
  if (n == null || isNaN(n)) return '-';
  return Number(n).toFixed(d);
}

// === Robust awaitFilled shared with runner ===
async function awaitFilled(ex, symbol, orderRef, {
  timeoutMs = 120000,
  pollMs = 1500,
} = {}) {
  const idLower = String(ex.id || '').toLowerCase();
  const isBybit = idLower === 'bybit';

  let targetId = null;
  let targetCid = null;

  if (typeof orderRef === 'string') {
    targetId = orderRef;
  } else if (orderRef && typeof orderRef === 'object') {
    targetId = String(orderRef.id || orderRef.orderId || '') || null;
    targetCid = String(orderRef.clientOrderId || orderRef.clOrdId || '') || null;
  }

  if (!targetId && !targetCid) {
    throw new Error('awaitFilled: missing order id/clientOrderId');
  }

  const matchOrder = (o = {}) => {
    const oid = String(o.id || o.orderId || '');
    const cid = String(o.clientOrderId || o.clOrdId || '');
    if (targetId && oid && oid === targetId) return true;
    if (targetCid && cid && cid === targetCid) return true;
    return false;
  };

  const isClosed = (st) => String(st || '').toLowerCase() === 'closed';
  const isDead = (st) => /(canceled|cancelled|rejected|expired)/i.test(String(st || ''));

  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      // 1) open orders
      try {
        const open = await ex.fetchOpenOrders(symbol);
        if (open && open.length) {
          const hit = open.find(matchOrder);
          if (hit) {
            const st = String(hit.status || '').toLowerCase();
            if (isClosed(st)) return hit;
            if (isDead(st)) throw new Error(`Order ${targetId || targetCid} ended with status=${st}`);
          }
        }
      } catch (_) {}

      // 2) closed orders
      try {
        const closed = await ex.fetchClosedOrders(symbol, undefined, 200);
        if (closed && closed.length) {
          const fin = closed.find(matchOrder);
          if (fin) {
            const st = String(fin.status || '').toLowerCase();
            if (isClosed(st)) return fin;
            if (isDead(st)) throw new Error(`Order ${targetId || targetCid} ended with status=${st}`);
          }
        }
      } catch (_) {}

      // 3) direct fetchOrder
      try {
        const params = isBybit ? { acknowledged: true } : {};
        const direct = await ex.fetchOrder(targetId || targetCid, symbol, params);
        if (direct) {
          const st = String(direct.status || '').toLowerCase();
          if (isClosed(st)) return direct;
          if (isDead(st)) throw new Error(`Order ${targetId || targetCid} ended with status=${st}`);
        }
      } catch (_) {}

    } catch (fatal) {
      throw fatal;
    }

    await new Promise(r => setTimeout(r, pollMs));
  }

  throw new Error(`Order ${targetId || targetCid} not filled within ${timeoutMs}ms`);
}

/** Cancel all OPEN, non-reduceOnly pending ENTRY orders for the given side on a symbol. */
async function cancelPendingEntriesOfSide(ex, symbol, sideToCancel) {
  const sideL = String(sideToCancel).toLowerCase();

  try {
    const oo = await ex.fetchOpenOrders(symbol);

    for (const o of oo || []) {
      const s = String(o.side || '').toLowerCase();
      if (s !== sideL) continue;

      // 🔑 DO NOT CANCEL REDUCE-ONLY (TP / SL)
      const reduceOnly =
        o.reduceOnly === true ||
        o.info?.reduceOnly === true ||
        o.info?.tradeSide === 'close';

      if (reduceOnly) continue;

      const st = String(o.status || 'open').toLowerCase();
      if (/(closed|canceled|cancelled|rejected|expired)/i.test(st)) continue;

      await ex.cancelOrder(o.id, symbol);
    }
  } catch (e) {
    console.log(
      `[CancelEntries] ${symbol} ${sideL} failed: ${e.message}`,
    );
  }
}


// Quantizers respecting exchange precision/limits
function quantizePrice(market, price) {
  if (!market?.precision?.price) return price;
  const p = market.precision.price;
  const factor = Math.pow(10, p);
  return Math.round(price * factor) / factor;
}

function quantizeAmount(market, amount) {
  if (market?.precision?.amount != null) {
    const a = market.precision.amount;
    const factor = Math.pow(10, a);
    return Math.floor(amount * factor) / factor;
  }
  if (market?.limits?.amount?.min != null) {
    const step = market.limits.amount.min;
    return Math.floor(amount / step) * step;
  }
  return amount;
}

function notionalOK(market, price, amount) {
  const minCost = market?.limits?.cost?.min;
  if (!minCost) return true;
  return price * amount >= minCost;
}

function sizeByCapital(capitalUSD, leverage, price) {
  const cap = Number(capitalUSD || 0);
  const lev = Number(leverage || 1);
  if (cap <= 0 || price <= 0) return 0;
  return (cap * lev) / price;
}

/**
 * fanOutOrders(signalId, payload)
 * payload: {
 *   strategyId,
 *   action: 'buy'|'sell',
 *   symbol: 'BINANCE:BTCUSDT.P' (or TV code),
 *   price,
 *   reduceOnly?: boolean,
 *   tag?: 'entry'|'tp_single'|'tp_mass'
 * }
 */
export async function fanOutOrders(signalId, payload) {
  const { strategyId, action, price, reduceOnly = false, tag = 'entry' } = payload || {};
  if (!strategyId) throw new Error('fanOutOrders: strategyId required');
  if (!action) throw new Error('fanOutOrders: action required');
  if (!price) throw new Error('fanOutOrders: price required');

  // infer unified symbol from tv-like code
  let unified = null;
  if (payload.symbol && typeof payload.symbol === 'string') {
    let raw = payload.symbol;
    if (raw.includes(':')) raw = raw.split(':')[1];
    raw = raw.replace('.P', '').replace('-PERP', '').replace('PERP', '');
    unified = normalizeSymbolInput(raw);
  }

  const strategy = await Strategy.findById(strategyId).lean();
  if (!strategy) {
    console.warn(`${C.yellow}[Router] strategy ${strategyId} not found${C.reset}`);
    return { ok: false, msg: 'strategy-not-found' };
  }

  const followers = await Follower.find({
    strategyId: strategy._id,
    enabled: true,
  }).lean();

  if (!followers.length) {
    console.log(`${C.dim}[Router] no enabled followers for strategy ${strategy.name}${Creset}`);
    return { ok: true, count: 0 };
  }

  console.log(`${C.cyan}[Router] ${strategy.name}: fan-out ${action.toUpperCase()} ${tag} @ ${fmt(price, 4)} to ${followers.length} follower(s)${C.reset}`);

  const results = [];

  for (const f of followers) {
    try {
      const exAcc = await ExchangeAccount.findById(f.exchangeAccountId).lean();
      if (!exAcc) {
        console.warn(`${C.yellow}[Router] follower ${f._id}: exchangeAccount not found${Creset}`);
        continue;
      }
      if (exAcc.enabled === false) {
        console.log(`${C.dim}[Router] follower ${f._id}: exchange disabled, skip${Creset}`);
        continue;
      }

      const venue = (exAcc.venue || '').toLowerCase();
      const accountType = (f.accountType || exAcc.accountType || 'futures').toLowerCase();
      const marginMode = (f.marginMode || 'cross').toLowerCase();
      const leverage = Number(f.leverage || 1);
      const hedgeMode = !!f.hedgeMode;

      const capitalUSD = Number(f.capitalUSD || f.allocationUSD || 0);
      if (!(capitalUSD > 0)) {
        console.warn(`${C.yellow}[Router] follower ${f._id}: capitalUSD not set, skip${Creset}`);
        continue;
      }

      const chosenSym =
        f.symbol ||
        f.settings?.symbol ||
        strategy?.config?.symbol ||
        unified ||
        'BTCUSDT';
      const unifiedSym = normalizeSymbolInput(chosenSym);

      const client = getClient(venue, {
        apiKey: exAcc.apiKey,
        apiSecret: exAcc.apiSecret,
        apiPass: exAcc.apiPass,
      });
      await loadMarkets(client);

      const mSymbol = resolveMarketSymbol(client, unifiedSym);
      const market = client.markets?.[mSymbol];

      await setTradingMode(client, venue, mSymbol, {
        accountType,
        marginMode,
        leverage,
        hedgeMode,
      });

      let qty = sizeByCapital(capitalUSD, leverage, price);
      qty = quantizeAmount(market, qty);

      if (!qty || qty <= 0) {
        console.warn(`${C.yellow}[Router] follower ${f._id}: qty computed 0; capital=${capitalUSD} lev=${leverage} price=${price}${Creset}`);
        continue;
      }
      if (!notionalOK(market, price, qty)) {
        console.warn(`${C.yellow}[Router] follower ${f._id}: qty fails minNotional; price=${price} qty=${qty}${Creset}`);
        continue;
      }

      const limitPrice = quantizePrice(market, price);

      const order = await placeLimit(
        client,
        venue,
        mSymbol,
        action,
        qty,
        limitPrice,
        {
          reduceOnly,
          accountType,
          marginMode,
          hedgeMode,
          postOnly: true,
        }
      );

      console.log(
        `${C.green}[Router][OK] follower=${f._id} ${venue} ${mSymbol} ` +
        `${action.toUpperCase()} ${fmt(qty, 6)} @ ${fmt(limitPrice, market?.precision?.price ?? 4)} ` +
        `(tag=${tag}) orderId=${order?.id || order?.clientOrderId || 'n/a'}${Creset}`
      );
      await logTradeEvent({
        strategyId,
        venue,
        symbol: mSymbol,
        event: 'entry_submitted',
        side: action,
        qty,
        price: limitPrice,
        orderId: order?.id || order?.clientOrderId,
        followerId: f._id,
        logPfx: '[Router] ',
      });

      // === ENTRY LOGIC: TP only AFTER entry fill ===
      if (!reduceOnly && tag === 'entry') {
        // on fill:
        try {
          const refId = order?.id || order?.clientOrderId;
          if (refId) {
            const filled = await awaitFilled(client, mSymbol, refId, {
              timeoutMs: 90_000,
              pollMs: 1500,
            });

            await logTradeEvent({
              strategyId,
              venue,
              symbol: mSymbol,
              event: 'entry_filled',
              side: action,
              qty,
              price: Number(filled.average ?? filled.price ?? limitPrice),
              orderId: refId,
              followerId: f._id,
              logPfx: '[Router] ',
            });
            const opposite = action === 'buy' ? 'sell' : 'buy';
            await cancelPendingEntriesOfSide(client, mSymbol, opposite);

            const filledQty = Number(filled?.filled ?? filled?.amount ?? qty);
            const filledAvg = Number(filled?.average ?? filled?.price ?? limitPrice);
            if (filledQty > 0 && filledAvg > 0) {
              const tpRes = await placeImmediateTpForPending(client, mSymbol, action, filledAvg, filledQty, 0.02, { hedgeMode });
              if (tpRes?.ok) {
                await logTradeEvent({
                  strategyId,
                  venue,
                  symbol: mSymbol,
                  event: 'tp_submitted',
                  side: action === 'buy' ? 'sell' : 'buy',
                  qty: tpRes.qty ?? filledQty,
                  price: tpRes.price ?? 0,
                  orderId: '',
                  followerId: f._id,
                  logPfx: '[Router] ',
                });
              } else {
                await logTradeEvent({
                  strategyId,
                  venue,
                  symbol: mSymbol,
                  event: 'tp_failed',
                  side: action === 'buy' ? 'sell' : 'buy',
                  qty: filledQty,
                  price: 0,
                  orderId: '',
                  followerId: f._id,
                  meta: { error: tpRes?.error || 'tp placement failed' },
                  logPfx: '[Router] ',
                });
              }
            }

          }
        } catch (eFill) {
          console.log(`${C.dim}[Router] awaitFilled skipped: ${eFill.message}${Creset}`);
        }
      }

      results.push({ followerId: f._id, ok: true, orderId: order?.id || null });
    } catch (e) {
      console.error(`${C.red}[Router][ERR] follower=${f._id} ${e.message}${Creset}`);
      results.push({ followerId: f._id, ok: false, error: e.message });
    }
  }

  const okCount = results.filter(r => r.ok).length;
  const errCount = results.length - okCount;
  console.log(`${C.cyan}[Router] fan-out done: ok=${okCount} err=${errCount}${Creset}`);

  return { ok: true, count: results.length, okCount, errCount, results };
}

export default { fanOutOrders };
