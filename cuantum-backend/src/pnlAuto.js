// src/pnlAuto.js
import mongoose from 'mongoose';
import {
  Follower, PlatformConfig, UserCredit, CreditTxn,
  ProfitLog, ProfitCheckpoint, Order, User, TradeEvent
} from './models.js';

import {
  getClient, loadMarkets, resolveMarketSymbol, loadMarketsSafe, fetchTotalBalanceUSD,
} from './adapters/ccxtUnified.js';

import { logTradeEvent } from './services/tradeLogger.js';
import { sendEmail } from './services/mail.js';
import { getLivePositionSize } from './adapters/positionUtils.js';

const C = {
  reset:'\x1b[0m', dim:'\x1b[2m', yellow:'\x1b[33m',
  green:'\x1b[32m', red:'\x1b[31m', cyan:'\x1b[36m'
};
const SERVER_START_TS = Date.now();
const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';
const f2 = (n) => (Number(n) || 0).toFixed(2);

/* ------------------- helpers: platform config + wallet ------------------- */
async function ensureConfig() {
  let cfg = await PlatformConfig.findOne();
  if (!cfg) cfg = await PlatformConfig.create({});
  return cfg; // has profitFeePct (default 0.10)
}
async function ensureWallet(userId) {
  // Use findOneAndUpdate with upsert to prevent race conditions during creation
  return await UserCredit.findOneAndUpdate(
    { user: userId },
    { $setOnInsert: { user: userId, balance: 0, currency: 'CREDIT' } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

async function fetchUnrealizedPnlUSD(ex, symbol) {
  try {
    const positions = await ex.fetchPositions([symbol]).catch(() => []);
    if (!Array.isArray(positions) || positions.length === 0) return 0;
    let sum = 0;
    for (const p of positions) {
      const sym = String(p.symbol || p.info?.symbol || p.info?.instId || '').toUpperCase();
      const symKey = String(symbol || '').toUpperCase();
      if (sym && symKey && sym !== symKey && !sym.includes(symKey) && !symKey.includes(sym)) continue;
      const raw =
        p.unrealizedPnl ??
        p.unrealisedPnl ??
        p.info?.unrealisedPnl ??
        p.info?.unrealizedPnl ??
        p.info?.upl ??
        0;
      const n = Number(raw || 0);
      if (Number.isFinite(n)) sum += n;
    }
    return sum;
  } catch (_) {
    return 0;
  }
}

async function cancelAllOpenOrders(ex, symbol) {
  try {
    const oo = await ex.fetchOpenOrders(symbol);
    for (const o of oo || []) {
      const st = String(o.status || 'open').toLowerCase();
      if (/(closed|canceled|cancelled|rejected|expired)/i.test(st)) continue;
      await ex.cancelOrder(o.id, symbol);
    }
  } catch (e) {
    console.log(`[Drawdown] cancel orders failed: ${e.message}`);
  }
}

async function closeAllPositionsForFollower({ ex, venue, symbol, follower }) {
  let closed = 0;
  try {
    const positions = await ex.fetchPositions([symbol]).catch(() => []);
    if (!Array.isArray(positions) || positions.length === 0) return 0;

    for (const p of positions) {
      const sym = String(p.symbol || p.info?.symbol || p.info?.instId || '').toUpperCase();
      const symKey = String(symbol || '').toUpperCase();
      if (sym && sym !== symKey && !sym.includes(symKey) && !symKey.includes(sym)) continue;

      const rawContracts = Number(
        p.contracts ||
          p.positionAmt ||
          p.info?.size ||
          p.info?.total ||
          p.info?.available ||
          0,
      );
      if (!rawContracts) continue;

      let pSide = String(
        p.side ||
          p.info?.holdSide ||
          p.info?.posSide ||
          p.info?.positionSide ||
          p.info?.side ||
          '',
      ).toLowerCase();
      if (pSide === 'buy') pSide = 'long';
      if (pSide === 'sell') pSide = 'short';
      if (!pSide || pSide === 'net') {
        pSide = rawContracts > 0 ? 'long' : 'short';
      }

      const contracts = Math.abs(rawContracts);
      if (!(contracts > 0)) continue;
      const closeSide = pSide === 'long' ? 'sell' : 'buy';

      if (venue === 'bitget') {
        const tdMode =
          (follower.marginMode || 'cross').toLowerCase() === 'isolated'
            ? 'isolated'
            : 'cross';
        const baseParams = {
          tdMode,
          productType: 'USDT-FUTURES',
          marginCoin: 'USDT',
        };
        const attempts = [];
        if (follower.hedgeMode) {
          attempts.push({ ...baseParams, reduceOnly: true, posSide: pSide });
          attempts.push({ ...baseParams, tradeSide: 'close', posSide: pSide });
        } else {
          attempts.push({ ...baseParams, tradeSide: 'close', posSide: 'net' });
          attempts.push({ ...baseParams, reduceOnly: true, posSide: 'net' });
        }
        attempts.push({ ...baseParams, reduceOnly: true });
        attempts.push({ ...baseParams, tradeSide: 'close' });
        attempts.push({ ...baseParams, oneWayMode: true, reduceOnly: true });
        attempts.push({ ...baseParams, posSide: 'net', reduceOnly: true });
        let lastErr;
        for (const pTry of attempts) {
          try {
            await ex.createOrder(
              symbol,
              'market',
              closeSide,
              contracts,
              undefined,
              pTry,
            );
            closed++;
            lastErr = null;
            break;
          } catch (e) {
            lastErr = e;
            const msg = String(e?.message || '');
            if (msg.includes('40774')) {
              try {
                const mkt = ex.market(symbol);
                const symbolId = mkt?.id || mkt?.info?.symbol || symbol;
                const v1Side = pSide === 'long' ? 'close_long' : 'close_short';
                const payload = {
                  symbol: symbolId,
                  marginCoin: 'USDT',
                  size: String(contracts),
                  side: v1Side,
                  orderType: 'market',
                  timeInForceValue: 'normal',
                };
                let v1Resp;
                if (typeof ex.privateMixPostV1MixOrderPlaceOrder === 'function') {
                  v1Resp = await ex.privateMixPostV1MixOrderPlaceOrder(payload);
                } else if (typeof ex.privateMixPostMixV1OrderPlaceOrder === 'function') {
                  v1Resp = await ex.privateMixPostMixV1OrderPlaceOrder(payload);
                }
                if (v1Resp?.data?.orderId || v1Resp?.data?.orderId === 0) {
                  closed++;
                  lastErr = null;
                  break;
                }
              } catch (e2) {
                lastErr = e2;
              }
            }
          }
        }
        if (lastErr) {
          console.log(`[Drawdown] bitget close failed: ${lastErr.message}`);
        }
        continue;
      }

      const params = { reduceOnly: true };
      if (venue.includes('binance')) {
        params.positionSide = pSide === 'long' ? 'LONG' : 'SHORT';
      }
      if (venue.includes('bybit')) {
        params.positionIdx = follower.hedgeMode
          ? pSide === 'long'
            ? '1'
            : '2'
          : '0';
      }
      if (venue === 'okx' && follower.hedgeMode) {
        params.posSide = pSide;
      }

      await ex.createOrder(
        symbol,
        'market',
        closeSide,
        contracts,
        undefined,
        params,
      );
      closed++;
    }
  } catch (e) {
    console.log(`[Drawdown] close positions failed: ${e.message}`);
  }
  return closed;
}

async function enforceDrawdownForFollower(f) {
  const maxDD = Number(f.maxDrawdownPercent || 0);
  const startBal = Number(f.startBalance || 0);
  if (!(maxDD > 0 && startBal > 0)) return false;

  const exAcc = f.exchangeAccount;
  if (!exAcc) return false;
  const venue = (exAcc.venue || '').toLowerCase();
  const ex = getClient(venue, {
    apiKey: exAcc.apiKey,
    apiSecret: exAcc.apiSecret,
    apiPass: exAcc.apiPass,
  });
  await loadMarkets(ex);

  const baseSym =
    f.symbolOverride ||
    f.strategy?.config?.symbol ||
    f.strategy?.config?.tvSymbol ||
    'BTCUSDT';
  const symbol = resolveMarketSymbol(ex, venue, baseSym);

  const curBal = await fetchTotalBalanceUSD(ex);
  let ddBal = curBal;
  const unreal = await fetchUnrealizedPnlUSD(ex, symbol);
  if (Number.isFinite(unreal)) {
    const altBal = startBal + unreal;
    ddBal = Math.min(ddBal, altBal);
  }
  const ddLimit = startBal * (1 - maxDD / 100);
  if (ddBal > ddLimit) return false;

  console.log(
    `${C.red}[Drawdown] follower=${f._id} STOPPED! Bal=${f2(ddBal)} < Limit=${f2(ddLimit)} (Start=${f2(startBal)}, DD=${maxDD}%, Eq=${f2(curBal)}, UPNL=${f2(unreal)})${C.reset}`
  );
  await Follower.updateOne(
    { _id: f._id },
    { $set: { enabled: false, status: 'paused' } },
  );
  try {
    const userDoc = await User.findById(f.user).select('email').lean();
    const to = String(userDoc?.email || '').trim();
    if (to) {
      const subject = `Bot stopped: drawdown limit reached`;
      const html = `
        <div>
          <p>Your bot has been paused because it reached the drawdown limit.</p>
          <p><strong>Strategy:</strong> ${f.strategy?.name || ''}</p>
          <p><strong>Follower ID:</strong> ${f._id}</p>
          <p><strong>Venue:</strong> ${venue}</p>
          <p><strong>Symbol:</strong> ${symbol}</p>
          <p><strong>Start Balance:</strong> ${f2(startBal)}</p>
          <p><strong>Drawdown Limit:</strong> ${f2(ddLimit)} (${maxDD}%)</p>
          <p><strong>Current Balance:</strong> ${f2(ddBal)}</p>
        </div>
      `;
      await sendEmail(to, subject, html);
    }
  } catch (_) {}
  await cancelAllOpenOrders(ex, symbol);
  await closeAllPositionsForFollower({ ex, venue, symbol, follower: f });
  return true;
}

export async function chargeProfit({ userId, followerId, strategyId, profitUsd, tradeTs, orderId, orderDoc, venue, symbol }) {
  const eventVenue = venue || 'unknown';
  const eventSymbol = symbol || orderDoc?.symbol || '';
  const eventSide = orderDoc?.side || '';
  const eventQty = orderDoc?.filledQty || orderDoc?.qty || 0;
  const eventPrice = orderDoc?.filledPrice || orderDoc?.price || 0;
  const eventOrderId = orderId || orderDoc?.venueOrderId || '';
  // Safety: Strictly ensure profit is positive
  if (profitUsd <= 0) {
      if (DBG) console.log(`${C.yellow}[PNL][SKIP] Charge requested for non-positive profit: $${profitUsd}${C.reset}`);
      
      // Even if loss/breakeven, we should record it on the Order so it appears in Dashboard
      if (orderDoc) {
          orderDoc.realizedPnl = profitUsd;
          orderDoc.feeCharged = 0;
          orderDoc.pnlSettled = true;
          // Ensure status is closed if it's a loss too, just to be clean
          if (orderDoc.status === 'filled') orderDoc.status = 'closed';
          await orderDoc.save();

          // [NEW] Close parent Entry order if linked
          if (orderDoc._id) {
              try {
                 const entryOrder = await Order.findOne({ linkedTp: orderDoc._id });
                 if (entryOrder) {
                     entryOrder.status = 'closed';
                     entryOrder.realizedPnl = profitUsd; 
                     entryOrder.pnlSettled = true; 
                     await entryOrder.save();
                 }
              } catch(e) { }
          }
      }
      await logTradeEvent({
        strategyId,
        followerId,
        venue: eventVenue,
        symbol: eventSymbol,
        event: 'pnl_settled',
        side: eventSide,
        qty: eventQty,
        price: eventPrice,
        orderId: eventOrderId,
        pnl: profitUsd,
        meta: { feeCharged: 0 },
        logPfx: '[PNL] ',
      });
      return;
  }

  // Safety: Explicitly skip Manual Trades (though pnlSettled check in caller handles this usually)
  if (orderDoc && (orderDoc.isManual || orderDoc.type === 'manual')) {
      if (DBG) console.log(`${C.yellow}[PNL][SKIP] Charge skipped for MANUAL trade ${orderDoc.venueOrderId}${C.reset}`);
      orderDoc.realizedPnl = profitUsd;
      orderDoc.feeCharged = 0;
      orderDoc.pnlSettled = true;
      orderDoc.status = 'closed';
      await orderDoc.save();
      await logTradeEvent({
        strategyId,
        followerId,
        venue: eventVenue,
        symbol: eventSymbol,
        event: 'pnl_settled',
        side: eventSide,
        qty: eventQty,
        price: eventPrice,
        orderId: eventOrderId,
        pnl: profitUsd,
        meta: { feeCharged: 0, manual: true },
        logPfx: '[PNL] ',
      });
      return;
  }

  const cfg = await ensureConfig();
  
  // Determine fee percentage based on user plan
  const user = await User.findById(userId);
  let pct = Number(cfg.basicFeePct ?? 0.25); // Default to basic

  if (user) {
    const plan = (user.subscriptionPlan || 'none').toLowerCase();
    if (plan === 'pro') {
      pct = Number(cfg.proFeePct ?? 0.15);
    } else {
      // 'basic' or 'none' -> basic fee
      pct = Number(cfg.basicFeePct ?? 0.25);
    }
  }

  const fee = Math.max(0, profitUsd * pct);

  let w = await ensureWallet(userId);
  let applied = 0;
  
  // Atomic deduction retry loop to prevent VersionError
  for (let i = 0; i < 3; i++) {
      const before = Number(w.balance || 0);
      applied = Math.min(before, fee);
      
      if (applied <= 0) {
          applied = 0;
          break;
      }
      
      const res = await UserCredit.updateOne(
          { _id: w._id, balance: { $gte: applied } },
          { $inc: { balance: -applied } }
      );
      
      if (res.modifiedCount > 0) {
          w.balance = before - applied; // Update local instance for logs
          break;
      } else {
          // Failed (balance changed). Reload and retry.
          w = await UserCredit.findById(w._id);
          if (!w) throw new Error('Wallet not found during charge');
      }
  }

  // --- Referral Commission ---
  if (applied > 0 && user && user.referrer) {
    try {
      const refPct = Number(cfg.referralRewardPct || 0.01);
      const commission = applied * refPct;
      if (commission > 0) {
        const refWallet = await ensureWallet(user.referrer);
        // Atomic update for referrer
        await UserCredit.updateOne(
            { _id: refWallet._id }, 
            { $inc: { balance: commission } }
        );

        await CreditTxn.create({
          user: user.referrer,
          type: 'deposit', 
          amount: commission,
          meta: { 
             type: 'referral_reward',
             fromUser: userId,
             feeCollected: applied,
             pct: refPct
          }
        });
        if (DBG) console.log(`${C.cyan}[PNL][Referral] User ${userId} -> Referrer ${user.referrer} +$${commission.toFixed(4)}${C.reset}`);
      }
    } catch (e) {
      console.error(`[PNL][Referral] Error processing referral for ${userId}:`, e);
    }
  }
  // ---------------------------

  await CreditTxn.create({
    user: userId,
    type: 'fee',
    amount: -applied,
    meta: { followerId, strategyId, profitUsd, feeCalc: fee }
  });

  let paused = false;
  if (applied + 1e-9 < fee) {
    paused = true;
    await (await import('./models.js')).Follower.updateOne(
      { _id: followerId },
      { $set: { enabled: false, status: 'paused_credit' } }
    );
  }

  await ProfitLog.create({
    user: userId,
    follower: followerId,
    strategy: strategyId,
    profitUsd,
    feeCharged: applied,
    balanceAfter: w.balance,
    tradeTime: tradeTs ? new Date(tradeTs) : undefined,
    orderId: orderId ? String(orderId) : undefined
  });

  // Update the Order doc if provided
  if (orderDoc) {
      orderDoc.realizedPnl = profitUsd;
      orderDoc.feeCharged = applied;
      orderDoc.pnlSettled = true;
      // Mark as closed when settled
      orderDoc.status = 'closed';
      await orderDoc.save();

      // [NEW] Close parent Entry order if linked
      if (orderDoc._id) {
          try {
             const entryOrder = await Order.findOne({ linkedTp: orderDoc._id });
             if (entryOrder) {
                 entryOrder.status = 'closed';
                 entryOrder.realizedPnl = profitUsd; 
                 entryOrder.pnlSettled = true; 
                 await entryOrder.save();
             }
          } catch(e) { }
      }
  }

  await logTradeEvent({
    strategyId,
    followerId,
    venue: eventVenue,
    symbol: eventSymbol,
    event: 'pnl_settled',
    side: eventSide,
    qty: eventQty,
    price: eventPrice,
    orderId: eventOrderId,
    pnl: profitUsd,
    meta: { feeCharged: applied, feePlanned: fee, feePct: pct, paused },
    logPfx: '[PNL] ',
  });
  if (applied > 0) {
    await logTradeEvent({
      strategyId,
      followerId,
      venue: eventVenue,
      symbol: eventSymbol,
      event: 'fee_charged',
      side: eventSide,
      qty: eventQty,
      price: eventPrice,
      orderId: eventOrderId,
      pnl: profitUsd,
      meta: { feeCharged: applied, feePlanned: fee, feePct: pct, paused },
      logPfx: '[PNL] ',
    });
  }
  if (DBG) console.log(`${C.green}[PNL][charge] follower=${followerId} +$${profitUsd.toFixed(2)} fee=${applied.toFixed(2)} bal=${w.balance.toFixed(2)} paused=${paused}${C.reset}`);
}

/* ----------------------- venue PnL fetchers ------------------------------ */
/**
 * All fetchers return Array<{ ts:number, pnlUsd:number }> with
 * strictly positive pnlUsd (already filtered).
 *
 * They accept unified symbol but convert to venue market id as needed.
 * If the underlying ccxt raw method is missing, they return [] gracefully.
 */
function okxParams(params = {}) {
  const out = {};
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    // OKX API strictly requires strings for all parameters
    out[k] = String(v);
  }
  return out;
}

/** BINANCE USD-M — official income log (REALIZED_PNL) in USDT */
async function fetchBinanceUsdmRealizedPnL(ex, symbolUnified, sinceTs) {
  if (!ex.fapiPrivateGetIncome) return [];
  await loadMarketsSafe(ex);
  let symbolId;
  try {
    const m = ex.market(symbolUnified);
    symbolId = m?.id || symbolUnified;
  } catch {}
  const params = {
    incomeType: 'REALIZED_PNL',
    startTime: Math.max(0, Number(sinceTs || 0)),
    limit: 1000
  };
  if (symbolId) params.symbol = symbolId;
  const resp = await ex.fapiPrivateGetIncome(params);
  const out = [];
  const tradeMap = new Map();
  if (symbolId && ex.fapiPrivateGetUserTrades) {
    try {
      const trades = await ex.fapiPrivateGetUserTrades({
        symbol: symbolId,
        startTime: Math.max(0, Number(sinceTs || 0)),
        limit: 1000
      });
      for (const t of (trades || [])) {
        const tradeId = String(t?.id || t?.tradeId || t?.tId || '');
        const orderId = String(t?.orderId || '');
        const qty = Math.abs(Number(t?.qty || t?.quantity || t?.amount || 0));
        if (tradeId && orderId) {
          tradeMap.set(tradeId, { orderId, qty });
        }
      }
    } catch {}
  }
  for (const it of (resp || [])) {
    const asset = (it?.asset || '').toUpperCase();
    const income = Number(it?.income || 0);
    const ts = Number(it?.time || 0);
    const tradeId = String(it?.tradeId || it?.tranId || '');
    const mapped = tradeId ? tradeMap.get(tradeId) : null;
    const orderId = mapped?.orderId;
    const qty = mapped?.qty;
    if (asset === 'USDT' && income !== 0 && ts > (sinceTs || 0)) {
      out.push({ 
          ts, 
          pnlUsd: income, 
          symbol: it?.symbol || symbolId, 
          orderId, 
          qty,
          tradeId
      });
    }
  }
  return out.sort((a,b)=>a.ts-b.ts);
}

/** BYBIT v5 — closed PnL (linear) */
async function fetchBybitPnl(ex, symbolUnified, sinceTs) {
  // Needs raw method; if not present, no-op.
  if (!ex.privateGetV5PositionClosedPnl) return [];
  await loadMarketsSafe(ex);
  const m = ex.market(symbolUnified); // unified symbol -> market
  const id = m?.id || symbolUnified;  // ex: "BTCUSDT"
  const params = {
    category: 'linear',
    symbol: id,
    startTime: Math.max(0, Number(sinceTs || 0)),
    limit: 200
  };
  const raw = await ex.privateGetV5PositionClosedPnl(params);
  // Shape: { result: { list: [ { realisedPnl, currency, createdTime, ... }, ... ] } }
  const list = raw?.result?.list || raw?.list || [];
  const out = [];
  for (const it of list) {
    const ccy = (it?.currency || it?.settleCoin || '').toUpperCase();
    const pnl = Number(it?.realisedPnl ?? it?.closedPnl ?? 0);
    const ts  = Number(it?.createdTime || it?.updatedTime || 0);
    const orderId = it?.orderId;
    const qty = Number(it?.qty || it?.size || 0); // Capture qty for fuzzy match
    // Bybit returns pnl in quote (USDT) for linear contracts.
    if (pnl !== 0 && ts > (sinceTs || 0) && (ccy === '' || ccy === 'USDT')) {
      out.push({ ts, pnlUsd: pnl, orderId, qty });
    }
  }
  return out.sort((a,b)=>a.ts-b.ts);
}

/** OKX — account bills (pnl) in USDT; use *archive* then fallback to *bills* */
async function fetchOkxPnl(ex, _symbolUnified, sinceTs) {
  // OKX bill endpoints may not be present in older ccxt builds; try both.
  // REMOVED type: 'pnl' because it causes 51000 Parameter type error.
  // We fetch all bill types (trades, fees, etc.) and filter by pnl != 0 below.
  // REMOVED limit: 100 (default is 100) to minimize parameter errors.
  const params = { ccy: 'USDT' };
  const out = [];

  // helper to parse bill arrays
  const parseBills = (arr) => {
    for (const it of (arr || [])) {
      // Bills fields vary; prefer pnl or profit
      const pnl = Number(it?.pnl ?? it?.profit ?? it?.balChg ?? 0);
      const ccy = (it?.ccy || '').toUpperCase();
      const ts  = Number(it?.ts || it?.billId || 0); // ts preferred; billId as last resort monotonic
      const orderId = it?.ordId || it?.orderId; // Capture orderId if available
      let qty = Number(it?.sz || it?.size || 0); // Capture size if available
      
      // OKX: Normalize contract size to base currency for PnL matching
      if (it.instId || _symbolUnified) {
          try {
            let m = it.instId ? (ex.markets_by_id?.[it.instId] || ex.marketsById?.[it.instId]) : null;
            if (!m && it.instId && ex.markets) {
                 m = Object.values(ex.markets).find(mk => mk.id === it.instId);
            }
            if (!m && _symbolUnified) {
                try { m = ex.market(_symbolUnified); } catch {}
            }
            if (m) {
                const ctVal = Number(m.contractSize || m.info?.ctVal || 0);
                if ((m.swap || m.future) && ctVal > 0) {
                     const looksContract = Number.isInteger(qty) || (qty >= 1 && ctVal <= 0.1);
                     if (looksContract) qty = qty * ctVal;
                }
            }
          } catch (e) {
          }
      }
      
      if (ccy === 'USDT' && pnl !== 0 && ts > (sinceTs || 0)) {
        out.push({ ts, pnlUsd: pnl, orderId, qty });
      }
    }
  };

  try {
    if (ex.privateGetAccountBillsArchive) {
      try {
          const r1 = await ex.privateGetAccountBillsArchive(okxParams(params));
          parseBills(r1?.data || r1 || []);
      } catch (e) {
          if (DBG) console.log(`${C.dim}[PNL][okx][archiveWarn] okx ${JSON.stringify(e.message)}${C.reset}`);
      }
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[PNL][okx][archiveWarn] outer ${e.message}${C.reset}`);
  }

  // if nothing from archive, try live bills
  if (!out.length && ex.privateGetAccountBills) {
    try {
      const r2 = await ex.privateGetAccountBills(okxParams(params));
      parseBills(r2?.data || r2 || []);
    } catch (e) {
      if (DBG) console.log(`${C.dim}[PNL][okx][billsWarn] okx ${JSON.stringify(e.message)}${C.reset}`);
    }
  }

  return out.sort((a,b)=>a.ts-b.ts);
}

/** BITGET — mix account bills (USDT) */
async function fetchBitgetPnl(ex, symbolUnified, sinceTs) {
  // Bitget has multiple bill endpoints; try mix account bill first
  await loadMarkets(ex);
  const out = [];
  const normalizedUnified = String(symbolUnified || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
  const parse = (arr) => {
    for (const it of (arr || [])) {
      const pnl = Number(
        it?.profit ??
        it?.pnl ??
        it?.realizedPnl ??
        it?.realisedPnl ??
        it?.rpl ??
        it?.amount ??
        0
      );
      const ccy = (it?.marginCoin || it?.coin || it?.ccy || '').toUpperCase();
      let ts  = Number(it?.cTime || it?.ts || it?.createTime || 0);
      if (ts > 0 && ts < 1e12) ts = ts * 1000;
      const orderId = it?.orderId || it?.bizOrderId || it?.tradeId || it?.id;
      let qty = Number(it?.size ?? it?.qty ?? it?.amount ?? 0); // Try to capture size
      let symbol = it?.symbol || it?.instrumentId || it?.instId || ''; // Capture symbol
      
      // Normalize Bitget symbol: strip contract suffixes like _UMCBL
      if (typeof symbol === 'string' && symbol.includes('_')) {
        symbol = symbol.split('_')[0];
      }
      const normalizedEventSym = String(symbol || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();
      try {
        const rawId = it?.symbol || it?.instrumentId || it?.instId || '';
        const m = ex.marketsById?.[rawId] || ex.markets_by_id?.[rawId] || ex.markets?.[symbol];
        const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
        if ((m?.swap || m?.future) && ctVal > 0) {
          const looksContract = Number.isInteger(qty) || (qty >= 1 && ctVal <= 0.1);
          if (looksContract) qty = qty * ctVal;
        }
      } catch {}
      
      // Safety: Exclude non-trade types (transfers, deposits, etc.)
      const type = (it?.businessType || it?.type || '').toLowerCase();
      if (type.includes('transfer') || type.includes('deposit') || type.includes('withdraw')) {
          continue;
      }

      // USDT linear — positive/negative pnl
      if (pnl !== 0 && ts > (sinceTs || 0) && (ccy === '' || ccy === 'USDT')) {
        if (
          !normalizedEventSym ||
          normalizedUnified.includes(normalizedEventSym) ||
          normalizedEventSym.includes(normalizedUnified)
        ) {
          out.push({ ts, pnlUsd: pnl, orderId, qty, symbol });
        }
      }
    }
  };

  // try: /api/v2/mix/account/bill (New V2) - Preferred
  try {
    if (ex.privateMixGetV2MixAccountBill) {
      const startTime = Math.max(0, Number(sinceTs || 0));
      const r = await ex.privateMixGetV2MixAccountBill({
        productType: 'USDT-FUTURES',
        startTime: startTime > 0 ? startTime : undefined,
        limit: 100
      });
      // V2 response: { code, msg, data: { list: [...] } }
      // CCXT might unwrap it partially. Safe to check r.data?.list or r.list
      const list = r?.data?.list || r?.list || [];
      
      if (DBG) console.log(`${C.dim}[PNL][bitget][v2] Found ${list.length} raw bills${C.reset}`);
      
      parse(list);
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[PNL][bitget][v2BillWarn] ${e.message}${C.reset}`);
  }

  // fallback: /api/mix/v1/account/accountBill (if available in ccxt build)
  try {
    if (out.length === 0 && ex.privateMixGetAccountAccountBill) {
      const startTime = Math.max(0, Number(sinceTs || 0));
      const r1 = await ex.privateMixGetAccountAccountBill({
        productType: 'USDT-FUTURES',
        startTime: startTime > 0 ? startTime : undefined,
        pageSize: 100
      });
      const list1 = r1?.data?.list || r1?.list || r1?.data || [];
      parse(list1);
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[PNL][bitget][v1BillWarn] ${e.message}${C.reset}`);
  }

  // NOTE: V1 API is decommissioned (code 30032). Removed V1 and Ledger fallbacks to avoid log spam.
  // If V2 returns nothing, it means no PnL events found in range.

  if (out.length === 0 && DBG) {
      console.log(`${C.dim}[PNL][bitget] No PnL events found via V2.${C.reset}`);
  }

  return out.sort((a,b)=>a.ts-b.ts);
}

/* ------------------------- fetcher selector ------------------------------ */
async function getFetcher(venue) {
  const v = (venue || '').toLowerCase();
  if (v.includes('binance')) return fetchBinanceUsdmRealizedPnL;
  if (v === 'bybit') return fetchBybitPnl;
  if (v === 'okx') return fetchOkxPnl;
  if (v === 'bitget') return fetchBitgetPnl;
  return async () => [];
}

/* ------------------- single follower harvest routine -------------------- */
async function harvestFollower(f) {
  const exAcc = f.exchangeAccount;
  if (!exAcc) return;

  const venue = (exAcc.venue || '').toLowerCase();
  const ex = getClient(venue, {
    apiKey: exAcc.apiKey,
    apiSecret: exAcc.apiSecret,
    apiPass: exAcc.apiPass,
  });

  await loadMarkets(ex);

  // Use *exact* unified symbol you trade for this follower
  const tvSymbol = f.symbolOverride || (f.strategy?.config?.symbol) || 'BTCUSDT';
  let symbolUnified = tvSymbol;
  try {
    symbolUnified = resolveMarketSymbol(ex, venue, tvSymbol);
  } catch {
    if (symbolUnified && !symbolUnified.includes('/') && symbolUnified.endsWith('USDT')) {
      const base = symbolUnified.replace('USDT', '');
      if (base) symbolUnified = `${base}/USDT:USDT`;
    }
  }

  // checkpoint (last 24h default)
  let cp = await ProfitCheckpoint.findOne({ follower: f._id, venue, symbol: symbolUnified });
  if (!cp) cp = await ProfitCheckpoint.create({
    follower: f._id, user: f.user, venue, symbol: symbolUnified,
    sinceTs: Date.now() - 24 * 7200 * 1000
  });

  const sinceTs = Number(cp.sinceTs || 0); // Use checkpoint
  const fetcher = await getFetcher(venue);

  // RE-INTRODUCED SAFETY: Restrict history to server start time (with 30m grace) 
  // to avoid double-charging old history if checkpoints are inconsistent,
  // while still allowing recovery of trades filled during restart.
  const GRACE_MS = 10 * 60 * 1000; 
  let effectiveSince = venue === 'bitget'
    ? sinceTs
    : Math.max(sinceTs, SERVER_START_TS - GRACE_MS);

  const backfillHours = Number(process.env.PNL_BACKFILL_HOURS || 0);
  if (backfillHours > 0) {
    const backfillSince = Date.now() - backfillHours * 3600 * 1000;
    effectiveSince = Math.min(effectiveSince, backfillSince);
  }

  if (venue === 'okx') {
    try {
      const symbols = [symbolUnified];
      if (!symbolUnified.includes(':')) symbols.push(symbolUnified + ':USDT');
      const lastEntry = await Order.findOne({
        follower: f._id,
        symbol: { $in: symbols },
        tag: 'entry',
      }).sort({ createdAt: -1 }).select('createdAt').lean();
      if (lastEntry?.createdAt) {
        const entryTs = new Date(lastEntry.createdAt).getTime();
        const windowStart = entryTs - 5 * 60 * 1000;
        effectiveSince = Math.max(effectiveSince, windowStart);
      }
    } catch {}
  }

  let events = [];
  try {
    events = await fetcher(ex, symbolUnified, effectiveSince);
  } catch (e) {
    if (DBG) console.log(`${C.dim}[PNL][warn] ${venue} follower=${f._id} ${e.message}${C.reset}`);
    return;
  }
  if (!events.length) return;

  // Apply charges and advance checkpoint
  const strategyId = f.strategy?._id || f.strategy;
  let maxTs = sinceTs;

  for (const ev of events) {
    if (!ev || ev.pnlUsd === 0) continue;
    const ts = Number(ev.ts || 0);

    // Filter by symbol if event has it (e.g. Binance)
    // This prevents processing ETH PnL events in the BTC follower loop
    if (ev.symbol) {
        const evSym = String(ev.symbol).replace(/[^A-Z0-9]/g, ''); // e.g. BTCUSDT
        const uniSym = String(symbolUnified).replace(/[^A-Z0-9]/g, ''); // e.g. BTCUSDTUSDT
        // Check if symbols loosely match
        if (!uniSym.includes(evSym) && !evSym.includes(uniSym)) {
            continue; 
        }
    }

    let order = null;
    let matchedByOrderId = false;

    // 1. Strict Match (if orderId available)
    if (ev.orderId) {
      order = await Order.findOne({
        follower: f._id,
        venueOrderId: String(ev.orderId)
      });
      if (order) matchedByOrderId = true;
    }
    
    // 2. Fuzzy Match (if no strict match)
    // This handles cases where venueOrderId format differs or wasn't captured correctly
    // OR if the exchange (e.g. Binance) doesn't return orderId in PnL events
    if (!order) {
          // STRATEGY: Aggressive matching to rescue valid strategy trades
          // 1. Look for orders on this symbol for this follower
          // 2. Look back 24h (in case of long-running open orders that just filled)
          // 3. Status can be anything "active" (open, submitted) OR "filled/closed"
          
          const rangeMs = 24 * 3600 * 1000; 
          const minTs = new Date(ts - rangeMs);
          // Allow up to 1 hour future clock skew/processing delay for updatedAt
          const maxTsFuzzy = new Date(ts + 3600 * 1000);

          // Helper to normalize symbol matching (handle :USDT suffix)
          const symbols = [symbolUnified];
          if (!symbolUnified.includes(':')) symbols.push(symbolUnified + ':USDT');
          
          const potentialMatches = await Order.find({
               follower: f._id,
               symbol: { $in: symbols },
               tag: { $regex: '^(tp|sl|cut_loss)' },
               status: { $in: ['submitted', 'open', 'live', 'partially_filled', 'filled', 'closed'] },
               $or: [
                   { updatedAt: { $gte: minTs, $lte: maxTsFuzzy } },
                   { createdAt: { $gte: minTs, $lte: maxTsFuzzy } }
               ]
          }).sort({ updatedAt: -1 });

          let candidates = potentialMatches;
          if (ev.qty && candidates.length > 0) {
             candidates = candidates.filter(o => {
                 const q = Number(o.qty || o.filledQty || 0);
                 const diff = Math.abs(q - Number(ev.qty));
                 return diff < (Number(ev.qty) * 0.01) || diff < 0.00001;
             });
          }

          if (candidates.length === 1) {
             order = candidates[0];
             if (order && DBG) console.log(`${C.yellow}[PNL] Matched by QTY: Order ${order.venueOrderId}${C.reset}`);
          }

          if (!order && candidates.length > 0) {
             const tightWindow = 60000;
             const byTime = candidates.filter(o => {
                 const t = new Date(o.updatedAt).getTime();
                 return Math.abs(t - ts) < tightWindow;
             });
             if (byTime.length === 1) {
               order = byTime[0];
               if (order && DBG) console.log(`${C.yellow}[PNL] Matched by TIME: Order ${order.venueOrderId}${C.reset}`);
             }
          }

          if (!order) {
             const entryCandidatesRaw = await Order.find({
                 follower: f._id,
                 symbol: { $in: symbols },
                 tag: 'entry',
                 status: { $in: ['submitted', 'open', 'live', 'partially_filled', 'filled', 'closed'] },
                 $or: [
                     { updatedAt: { $gte: minTs, $lte: maxTsFuzzy } },
                     { createdAt: { $gte: minTs, $lte: maxTsFuzzy } }
                 ]
             }).sort({ updatedAt: -1 });

             let entryCandidates = entryCandidatesRaw;
             if (ev.qty && entryCandidates.length > 0) {
                entryCandidates = entryCandidates.filter(o => {
                    const q = Number(o.qty || o.filledQty || 0);
                    const diff = Math.abs(q - Number(ev.qty));
                    return diff < (Number(ev.qty) * 0.01) || diff < 0.00001;
                });
             }

             if (entryCandidates.length === 1) {
                order = entryCandidates[0];
                if (order && DBG) console.log(`${C.yellow}[PNL] Matched ENTRY by QTY: Order ${order.venueOrderId}${C.reset}`);
             }

             if (!order && entryCandidates.length > 0) {
                const tightWindow = 60000;
                const byTime = entryCandidates.filter(o => {
                    const t = new Date(o.updatedAt).getTime();
                    return Math.abs(t - ts) < tightWindow;
                });
                if (byTime.length === 1) {
                   order = byTime[0];
                   if (order && DBG) console.log(`${C.yellow}[PNL] Matched ENTRY by TIME: Order ${order.venueOrderId}${C.reset}`);
                }
             }
          }

          // D. Binance Specific Match Attempt using 'tradeId' if available in meta
          // Sometimes Order.meta might store the tradeId or similar.
          // (Implementation dependent on how Order is stored)
    }

    if (!order) {
        const allowManual = false;
        
        if (allowManual) {
             const manualOrderId = ev.orderId ? String(ev.orderId) : `manual-${venue}-${ts}`;
             
             // Check if strict manual order exists (by venueOrderId)
             const manualExists = await Order.findOne({ venueOrderId: manualOrderId });
             if (manualExists) {
                if (DBG) console.log(`${C.yellow}[PNL][SKIP] Manual order ${manualOrderId} already exists${C.reset}`);
                if (ts > maxTs) maxTs = ts;
                continue;
             }

             try {
                 order = await Order.create({
                     follower: f._id,
                     venueOrderId: manualOrderId,
                     symbol: ev.symbol || symbolUnified, 
                     side: ev.pnlUsd >= 0 ? 'win' : 'loss', // approximate
                     type: 'manual',
                     status: 'closed',
                     qty: ev.qty || 0,
                     filledQty: ev.qty || 0,
                     price: 0,
                     filledPrice: 0,
                     realizedPnl: ev.pnlUsd,
                     pnlSettled: true, // Mark settled to skip fee charging logic entirely
                     isManual: true,
                     meta: { manual: true, pnlEventTs: ts, note: 'Imported from exchange PnL' }
                 });
                 if (DBG) console.log(`${C.green}[PNL][MANUAL] Created manual order ${manualOrderId} PnL=${ev.pnlUsd}${C.reset}`);

                 // Also log TradeEvent so it appears in history
                 await logTradeEvent({
                    strategyId,
                    followerId: f._id,
                    venue,
                    symbol: ev.symbol || symbolUnified,
                    event: 'manual_pnl',
                    side: ev.pnlUsd >= 0 ? 'win' : 'loss',
                    qty: ev.qty || 0,
                    price: 0,
                    pnl: ev.pnlUsd,
                    orderId: manualOrderId,
                    meta: { manual: true },
                    logPfx: '[PNL-Manual] '
                 });

             } catch (e) {
                 // Ignore duplicate key error (race condition)
                 if (!e.message.includes('duplicate')) {
                    if (DBG) console.log(`${C.red}[PNL][MANUAL] Failed to create: ${e.message}${C.reset}`);
                 }
             }
        }
    }

    if (!order) {
        // Log manual/unmatched trades so we can debug why they are skipped
        // Check if we should warn louder
        if (DBG || process.env.PNL_DEBUG) console.log(`${C.red}[PNL][SKIP] Manual/Unmatched orderId=${ev.orderId || 'N/A'} follower=${f._id} ts=${new Date(ts).toISOString()} PnL=${ev.pnlUsd}${C.reset}`);
        
        // CRITICAL: Must advance maxTs even if skipped, otherwise we loop forever on this event
        if (ts > maxTs) maxTs = ts;
        continue;
    }

    if (matchedByOrderId && order.tag === 'entry') {
        const candidateTp = await Order.findOne({
            follower: f._id,
            tag: { $regex: '^tp' },
            linkedTp: { $exists: false },
            symbol: order.symbol,
            $or: [
                { updatedAt: { $gte: new Date(ts - 3600 * 1000), $lte: new Date(ts + 3600 * 1000) } },
                { createdAt: { $gte: new Date(ts - 3600 * 1000), $lte: new Date(ts + 3600 * 1000) } }
            ]
        }).sort({ updatedAt: -1 });

        if (candidateTp) {
            order = candidateTp;
        }
    }

    // [Safety Check] Ensure order belongs to THIS follower
    // This prevents cross-contamination if multiple followers share same API key (edge case)
    // or if DB query was too loose.
    if (String(order.follower) !== String(f._id)) {
         if (DBG) console.log(`${C.red}[PNL][SKIP] Order ${order.venueOrderId} belongs to follower ${order.follower}, not current ${f._id}${C.reset}`);
         if (ts > maxTs) maxTs = ts;
         continue;
    }

    // [MetaTrader Style PnL Correction]
    // If this is a per-entry TP order (has meta.entryPrice), we MUST calculate PnL 
    // based on (Exit - Entry) instead of trusting the exchange's Average Entry PnL.
    if (order.meta && order.meta.entryPrice && !order.pnlSettled) {
         try {
             let exitPrice = order.filledPrice;
             let filledQty = order.filledQty || ev.qty; // ev.qty is usually reliable for the event
             
             if ((!exitPrice || !filledQty) && order.venueOrderId) {
                  const fresh = await ex.fetchOrder(order.venueOrderId, symbolUnified);
                  exitPrice = Number(fresh.average || fresh.price || 0);

                  const exId = (ex.id || '').toLowerCase();
                  if (exId === 'okx') {
                      const m = ex.markets?.[symbolUnified];
                      const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
                      const amt = Number(fresh.amount || 0);
                      const ct = Number(fresh.filled || 0);
                      if (amt > 0) {
                          filledQty = amt;
                      } else if (ctVal > 0 && ct > 0) {
                          filledQty = ct * ctVal;
                      } else {
                          filledQty = ct;
                      }
                  } else {
                      filledQty = Number(fresh.filled || fresh.amount || 0);
                  }
                  
                  if (exitPrice > 0) {
                    order.filledPrice = exitPrice;
                    order.filledQty = filledQty;
                    order.status = 'filled';
                    await order.save();
                  }
             }
             
             if (exitPrice > 0 && filledQty > 0) {
                 const entryPrice = Number(order.meta.entryPrice);
                 // TP Sell closes Long, TP Buy closes Short
                 const isLongClose = order.side === 'sell'; 
                 
                 let recalcedPnl = 0;
                 if (isLongClose) {
                     recalcedPnl = (exitPrice - entryPrice) * filledQty;
                 } else {
                     recalcedPnl = (entryPrice - exitPrice) * filledQty;
                 }
                 
                 // Apply Correction if diff is significant (> 1 cent)
                 // Or if sign flipped (Loss vs Win)
                 if (Math.abs(recalcedPnl - ev.pnlUsd) > 0.01) {
                     if (DBG) console.log(`${C.yellow}[PNL][Recalc] Correcting PnL for Order ${order.venueOrderId}: Exchange=${ev.pnlUsd.toFixed(4)} -> Local=${recalcedPnl.toFixed(4)} (Entry: ${entryPrice}, Exit: ${exitPrice})${C.reset}`);
                     ev.pnlUsd = recalcedPnl;
                     ev.isRecalculated = true;
                 }
             }
         } catch (e) {
             if (DBG) console.log(`${C.dim}[PNL][RecalcError] ${e.message}${C.reset}`);
         }
    }
    
    // Check if already settled on the Order itself
    if (order.pnlSettled) {
        if (DBG) console.log(`${C.yellow}[PNL][SKIP] Order ${order.venueOrderId} already settled via pnlSettled flag${C.reset}`);
        if (ts > maxTs) maxTs = ts;
        continue;
    }
    
    // Healing: If we have PnL, the order is definitely filled.
    if (order.status !== 'filled' && order.status !== 'closed') {
       order.status = 'filled';
       if (!order.filledQty && ev.qty) order.filledQty = ev.qty;
       await order.save();
       if (DBG) console.log(`${C.green}[PNL][Heal] Updated order ${order.venueOrderId} status to filled${C.reset}`);
    }

    // 1. Log TradeEvent for metrics (TP filled)
    try {
      // Check for duplicate event to avoid double-counting stats during re-scan
      const eventExists = await TradeEvent.findOne({
          orderId: ev.orderId ? String(ev.orderId) : `pnl-${ts}`,
          event: 'tp_filled' // Only check for this specific event type
      });
      
      if (!eventExists) {
          await logTradeEvent({
            strategyId,
            followerId: f._id,
            venue,
            symbol: symbolUnified,
            event: 'tp_filled',
            side: ev.pnlUsd > 0 ? 'win' : 'loss', // approximate side
            qty: 0, // volume unknown from simple PnL stream
            price: 0,
            pnl: ev.pnlUsd,
            orderId: ev.orderId ? String(ev.orderId) : `pnl-${ts}`, // pseudo order ID if missing
            logPfx: '[PNL-Auto] '
          });
      }
    } catch (e) {
      if (DBG) console.log(`${C.dim}[PNL][logEventWarn] ${e.message}${C.reset}`);
    }

    // 2. Charge Profit (only if positive) OR Update Order for Loss
    // We pass both win and loss to chargeProfit. 
    // It handles losses by just updating the order doc without charging wallet.
    if (ev.pnlUsd !== 0) {
      try {
        // Idempotency Check: Prevent double processing
        // For wins, we check ProfitLog. For losses, we rely on order.pnlSettled check above.
        // But if we have an orderId and it was a win, we might find a ProfitLog.
        if (ev.orderId && ev.pnlUsd > 0) {
             const existing = await ProfitLog.findOne({
                  follower: f._id,
                  orderId: String(ev.orderId)
             });
             if (existing) {
                  if (DBG) console.log(`${C.yellow}[PNL][SKIP] Already charged orderId=${ev.orderId}${C.reset}`);
                  if (ts > maxTs) maxTs = ts; // Ensure we advance even if skipped
                  continue;
             }
        }

        await chargeProfit({ 
          userId: f.user, 
          followerId: f._id, 
          strategyId, 
          profitUsd: ev.pnlUsd, 
          tradeTs: ts,
          orderId: ev.orderId,
          orderDoc: order,
          venue,
          symbol: symbolUnified,
        });
      } catch (e) {
        if (DBG) console.log(`${C.dim}[PNL][chargeWarn] follower=${f._id} ${e.message}${C.reset}`);
      }
    }
    
    if (ts > maxTs) maxTs = ts;
  }

  if (maxTs > sinceTs) {
    cp.sinceTs = maxTs + 1;
    await cp.save();
  }
}

/* --------------------- healer: fix missed charges --------------------- */
async function healUnsettledOrders() {
  try {
    // 1. Find orders that have realized profit but are not marked as settled
    const candidates = await Order.find({
      status: { $in: ['filled', 'closed'] },
      realizedPnl: { $gt: 0 },
      pnlSettled: { $ne: true },
      updatedAt: { $gte: new Date(Date.now() - 7 * 24 * 3600 * 1000) } // Last 7 days safety
    }).sort({ updatedAt: -1 }).limit(50);

    if (candidates.length > 0 && DBG) {
      console.log(`${C.cyan}[PNL][Healer] Found ${candidates.length} unsettled orders. Attempting charge...${C.reset}`);
    }

    for (const o of candidates) {
      try {
        // Double check if already charged in ProfitLog to avoid double charging
        const exists = await ProfitLog.findOne({ 
            follower: o.follower, 
            orderId: String(o.venueOrderId || o._id) 
        });
        
        if (exists) {
            // It was charged but flag wasn't set. Fix flag.
            o.pnlSettled = true;
            o.feeCharged = exists.feeCharged;
            o.status = 'closed'; // Ensure closed
            await o.save();
            console.log(`${C.green}[PNL][Healer] Fixed flag for order ${o._id}${C.reset}`);
            continue;
        }

        // Not charged yet. Charge it.
        const f = await Follower.findById(o.follower);
        if (!f) continue;

        await chargeProfit({
          userId: f.user,
          followerId: f._id,
          strategyId: f.strategy,
          profitUsd: o.realizedPnl,
          tradeTs: o.filledAt || o.updatedAt,
          orderId: o.venueOrderId,
          orderDoc: o,
          symbol: o.symbol || '',
          venue: o.meta?.venue || o.meta?.exchange || '',
        });
        
        console.log(`${C.green}[PNL][Healer] Charged missed fee for order ${o._id} ($${o.realizedPnl})${C.reset}`);
      } catch (e) {
        console.error(`${C.red}[PNL][Healer] Failed to charge ${o._id}: ${e.message}${C.reset}`);
      }
    }

    const zeroPnlTps = await Order.find({
      tag: { $regex: '^(tp|sl|cut_loss)' },
      status: { $in: ['filled', 'closed'] },
      $or: [
        { realizedPnl: { $exists: false } },
        { realizedPnl: 0 },
      ],
      updatedAt: { $gte: new Date(Date.now() - 7 * 24 * 3600 * 1000) }
    }).limit(50);

    for (const tp of zeroPnlTps) {
      try {
        const f = await Follower.findById(tp.follower).populate('exchangeAccount');
        if (!f || !f.exchangeAccount) continue;

        const venue = String(f.exchangeAccount.venue || '').toLowerCase();
        const ex = getClient(venue, {
          apiKey: f.exchangeAccount.apiKey,
          apiSecret: f.exchangeAccount.apiSecret,
          apiPass: f.exchangeAccount.apiPass,
        });

        let exitPrice = Number(tp.filledPrice || 0);
        let qty = Number(tp.filledQty || tp.qty || 0);

        if (!(exitPrice > 0) || !(qty > 0)) {
          try {
            const fresh = await ex.fetchOrder(tp.venueOrderId, tp.symbol);
            exitPrice = Number(fresh?.average || fresh?.price || 0);
            qty = Number(fresh?.filled || fresh?.amount || 0);
            const m = ex.market(tp.symbol);
            const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
            if (ctVal > 0) {
              const looksContract = Number.isInteger(qty) || (qty >= 1 && ctVal <= 0.1);
              if (looksContract) qty = qty * ctVal;
            }
          } catch {}
        }

        const entry = await Order.findOne({ linkedTp: tp._id });
        const entryPrice = Number(tp.meta?.entryPrice || entry?.filledPrice || entry?.price || 0);
        if (!(exitPrice > 0 && qty > 0 && entryPrice > 0)) continue;

        const pnl = tp.side === 'sell'
          ? (exitPrice - entryPrice) * qty
          : (entryPrice - exitPrice) * qty;

        tp.realizedPnl = pnl;
        tp.filledPrice = exitPrice;
        tp.filledQty = qty;
        tp.pnlSettled = false;
        await tp.save();

        if (entry) {
          entry.status = 'closed';
          entry.realizedPnl = pnl;
          entry.pnlSettled = false;
          await entry.save();
        }
      } catch {}
    }

    const openTpEntries = await Order.find({
      tag: 'entry',
      linkedTp: { $exists: true, $ne: null },
      realizedPnl: { $ne: null },
      pnlSettled: { $ne: true },
      updatedAt: { $gte: new Date(Date.now() - 7 * 24 * 3600 * 1000) }
    }).limit(50);

    for (const entry of openTpEntries) {
      try {
        const tp = await Order.findById(entry.linkedTp).select('status filledPrice filledQty');
        if (!tp) continue;
        const isTpClosed = ['filled', 'closed'].includes(String(tp.status || ''));
        if (isTpClosed) continue;
        const nextStatus = Number(entry.filledQty || 0) > 0 ? 'filled' : 'submitted';
        entry.status = nextStatus;
        entry.realizedPnl = null;
        entry.feeCharged = null;
        entry.pnlSettled = false;
        await entry.save();
      } catch {}
    }

    const zeroPnlEntries = await Order.find({
      tag: 'entry',
      status: { $in: ['filled', 'closed'] },
      $or: [
        { realizedPnl: { $exists: false } },
        { realizedPnl: 0 },
      ],
      updatedAt: { $gte: new Date(Date.now() - 7 * 24 * 3600 * 1000) }
    }).limit(50);

    for (const entry of zeroPnlEntries) {
      try {
        const f = await Follower.findById(entry.follower).populate('exchangeAccount');
        if (!f || !f.exchangeAccount) continue;

        const venue = String(f.exchangeAccount.venue || '').toLowerCase();
        if (venue !== 'bitget') continue;

        const ex = getClient(venue, {
          apiKey: f.exchangeAccount.apiKey,
          apiSecret: f.exchangeAccount.apiSecret,
          apiPass: f.exchangeAccount.apiPass,
        });

        const entryQtyRaw = Number(entry.filledQty || entry.qty || 0);
        const entryPx = Number(entry.filledPrice || entry.price || 0);
        if (!(entryQtyRaw > 0 && entryPx > 0)) continue;

        const isLong = entry.side === 'buy';
        const exitSide = isLong ? 'sell' : 'buy';

        if (entry.linkedTp) {
          const tp = await Order.findById(entry.linkedTp);
          if (tp) {
            const isTpClosed = ['filled', 'closed'].includes(String(tp.status || ''));
            const exitPrice = Number(tp.filledPrice || 0);
            const exitQty = Number(tp.filledQty || 0);
            if (isTpClosed && exitPrice > 0 && exitQty > 0) {
              const qtyUsed = Math.min(exitQty, entryQtyRaw);
              const pnl = isLong ? (exitPrice - entryPx) * qtyUsed : (entryPx - exitPrice) * qtyUsed;
              entry.realizedPnl = pnl;
              entry.pnlSettled = false;
              entry.status = 'closed';
              await entry.save();
              tp.realizedPnl = pnl;
              tp.pnlSettled = false;
              await tp.save();
              continue;
            }
          }
        }

        await loadMarketsSafe(ex);
        let symbolUnified = entry.symbol;
        try {
          const resolved = resolveMarketSymbol(ex, venue, entry.symbol);
          if (resolved) symbolUnified = resolved;
        } catch {}
        if (symbolUnified && !symbolUnified.includes('/') && symbolUnified.endsWith('USDT')) {
          const base = symbolUnified.replace('USDT', '');
          if (base) symbolUnified = `${base}/USDT:USDT`;
        }
        const sinceTs = new Date(entry.createdAt).getTime() - 5 * 60 * 1000;
        let trades = [];
        try {
          const params = symbolUnified?.includes('USDT') ? { productType: 'USDT-FUTURES', marginCoin: 'USDT' } : {};
          trades = await ex.fetchMyTrades(symbolUnified, sinceTs, undefined, params);
        } catch {}

        let ctVal = 0;
        try {
          const m = ex.market(symbolUnified);
          ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
        } catch {}

        let vAmt = 0;
        let vPx = 0;

        for (const t of trades || []) {
          const rawSide = String(t.side || '').toLowerCase();
          let tSide = rawSide;
          if (rawSide === 'close_long') tSide = 'sell';
          if (rawSide === 'close_short') tSide = 'buy';
          if (tSide !== exitSide) continue;
          let qty = Number(t.amount || 0);
          if (ctVal > 0) {
            const looksContract = Number.isInteger(qty) || (qty >= 1 && ctVal <= 0.1);
            if (looksContract) qty = qty * ctVal;
          }
          const price = Number(t.price || 0);
          if (qty > 0 && price > 0) {
            vAmt += qty;
            vPx += qty * price;
          }
        }

        if (!(vAmt > 0)) {
          try {
            const params = symbolUnified?.includes('USDT') ? { productType: 'USDT-FUTURES', marginCoin: 'USDT' } : {};
            const closedOrders = await ex.fetchClosedOrders(symbolUnified, sinceTs, undefined, params);
            for (const o of closedOrders || []) {
              const rawSide = String(o.side || '').toLowerCase();
              let side = rawSide;
              if (rawSide === 'close_long') side = 'sell';
              if (rawSide === 'close_short') side = 'buy';
              if (side !== exitSide) continue;
              let qty = Number(o.filled || o.amount || 0);
              if (ctVal > 0) {
                const looksContract = Number.isInteger(qty) || (qty >= 1 && ctVal <= 0.1);
                if (looksContract) qty = qty * ctVal;
              }
              const price = Number(o.average || o.price || 0);
              if (qty > 0 && price > 0) {
                vAmt += qty;
                vPx += qty * price;
              }
            }
          } catch {}
        }

        if (!(vAmt > 0)) continue;
        const exitPx = vPx / vAmt;
        const qtyUsed = Math.min(vAmt, entryQtyRaw);
        const pnl = isLong ? (exitPx - entryPx) * qtyUsed : (entryPx - exitPx) * qtyUsed;

        entry.realizedPnl = pnl;
        entry.pnlSettled = false;
        entry.status = 'closed';
        await entry.save();

        if (entry.linkedTp) {
          const tp = await Order.findById(entry.linkedTp);
          if (tp) {
            tp.realizedPnl = pnl;
            tp.pnlSettled = false;
            await tp.save();
          }
        }
      } catch {}
    }

    // 2. Find orders that are settled but NOT closed (Fix "Status Filled" issue)
    //    This now covers ALL settled orders (including breakeven/zero PnL),
    //    since once pnlSettled is true we know fees have been processed (or skipped).
    const stuckFilled = await Order.find({
        status: 'filled',
        pnlSettled: true,
    }).limit(50);

    if (stuckFilled.length > 0) {
        console.log(`${C.cyan}[PNL][Healer] Found ${stuckFilled.length} settled orders stuck in 'filled'. Closing...${C.reset}`);
        for (const o of stuckFilled) {
            o.status = 'closed';
            await o.save();
            console.log(`${C.green}[PNL][Healer] Closed stuck order ${o._id}${C.reset}`);
        }
    }

    // 3. Find Entry orders (filled) linked to TP orders that might be filled on exchange
    const filledWithTp = await Order.find({
        status: { $in: ['filled', 'submitted', 'open'] },
        tag: { $regex: '^tp' },
        pnlSettled: { $ne: true },
        updatedAt: { $gte: new Date(Date.now() - 7 * 24 * 3600 * 1000) } 
    }).limit(20); // Small batch to avoid rate limits

    for (const tp of filledWithTp) {
        try {
            const f = await Follower.findById(tp.follower).populate('exchangeAccount');
            if (!f || !f.exchangeAccount) continue;

            const venue = f.exchangeAccount.venue.toLowerCase();
            const ex = getClient(venue, {
                apiKey: f.exchangeAccount.apiKey,
                apiSecret: f.exchangeAccount.apiSecret,
                apiPass: f.exchangeAccount.apiPass,
            });

            const fresh = await ex.fetchOrder(tp.venueOrderId, tp.symbol);
            if (fresh && (fresh.status === 'closed' || fresh.filled >= fresh.amount)) {
                console.log(`${C.cyan}[PNL][Healer] TP ${tp.venueOrderId} is filled on exchange. Finalizing...${C.reset}`);
                
                const exitPrice = Number(fresh.average || fresh.price || 0);
                let qty = Number(fresh.filled || fresh.amount || 0);
                try {
                  const m = ex.market(tp.symbol);
                  const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
                  if (ctVal > 0) {
                    const looksContract = Number.isInteger(qty) || (qty >= 1 && ctVal <= 0.1);
                    if (looksContract) qty = qty * ctVal;
                  }
                } catch {}
                
                // We don't have entryPrice here easily, but we can call chargeProfit if we find it
                // Or just let the harvester pick it up now that we removed the SERVER_START_TS restriction
                // Actually, the harvester will only pick it up if sinceTs is before the fill time.
                
                // Better: Just mark it as filled/closed in DB so the existing healer logic can take over
                 tp.status = 'closed';
                 tp.filledPrice = exitPrice;
                 tp.filledQty = qty;

                 if (tp.meta?.entryPrice) {
                     const entryPrice = Number(tp.meta.entryPrice);
                     const pnl = tp.side === 'sell'
                         ? (exitPrice - entryPrice) * qty
                         : (entryPrice - exitPrice) * qty;
                     tp.realizedPnl = pnl;
                     console.log(`${C.green}[PNL][Healer] Calculated PnL for TP ${tp.venueOrderId}: $${pnl.toFixed(4)}${C.reset}`);
                 }

                 await tp.save();

                 // Also try to close parent
                 const entry = await Order.findOne({ linkedTp: tp._id });
                 if (entry) {
                     entry.status = 'closed';
                    if (tp.realizedPnl) {
                        entry.realizedPnl = tp.realizedPnl;
                        entry.pnlSettled = false;
                    }
                     await entry.save();
                 }
             }
         } catch (e) {
             // ignore fetch errors
         }
     }

     // 4. Find Entry orders (filled) linked to Closed TP orders (Sync status)
     const filledEntries = await Order.find({
         status: 'filled',
         tag: 'entry',
         linkedTp: { $exists: true, $ne: null },
         updatedAt: { $gte: new Date(Date.now() - 30 * 24 * 3600 * 1000) }
     }).limit(50);

     for (const o of filledEntries) {
         if (!o.linkedTp) continue;
         const tp = await Order.findById(o.linkedTp);
         if (tp && tp.status === 'closed') {
             o.status = 'closed';
             o.pnlSettled = false; 
              if ((!o.realizedPnl || o.realizedPnl === 0) && tp.realizedPnl) {
                  o.realizedPnl = tp.realizedPnl;
              }
              await o.save();
              if (DBG) console.log(`${C.green}[PNL][Healer] Closed parent Entry ${o._id} because TP ${tp._id} is closed${C.reset}`);
         }
     }

  // Price-based fallback close for entries with TP when direct fetch failed
  try {
    const fallbackEntries = await Order.find({
      status: 'filled',
      tag: 'entry',
      linkedTp: { $exists: true, $ne: null },
      updatedAt: { $lte: new Date(Date.now() - 3 * 60 * 1000) }
    }).limit(50);

    for (const entry of fallbackEntries) {
      const tp = await Order.findById(entry.linkedTp);
      if (!tp) continue;
      if (tp.status === 'closed') continue;

      const f = await Follower.findById(entry.follower).populate('exchangeAccount');
      if (!f || !f.exchangeAccount) continue;

      const venue = String(f.exchangeAccount.venue || '').toLowerCase();
      const ex = getClient(venue, {
        apiKey: f.exchangeAccount.apiKey,
        apiSecret: f.exchangeAccount.apiSecret,
        apiPass: f.exchangeAccount.apiPass,
      });

      await loadMarkets(ex);
      const symbolUnified = resolveMarketSymbol(ex, venue, entry.symbol);
      const liveQty = await getLivePositionSize({ ex, symbol: symbolUnified, entrySide: entry.side });
      if (liveQty > 0) continue;
      try {
        const freshTp = await ex.fetchOrder(tp.venueOrderId, symbolUnified);
        const st = String(freshTp?.status || '').toLowerCase();
        if (st && st !== 'closed') continue;
      } catch {}
      const ticker = await ex.fetchTicker(symbolUnified);
      const current = Number(ticker.last || ticker.mark || ticker.info?.lastPrice || 0);
      if (!(current > 0)) continue;

      const m = ex.market(symbolUnified);
      const tick = Number(m?.precision?.price || m?.limits?.price?.tick || 0) || 0;
      const eps = tick ? tick * 2 : current * 0.0002;

      const tpPx = Number(tp.price || tp.meta?.tpPrice || 0);
      if (!(tpPx > 0)) continue;

      const isLong = entry.side === 'buy';
      const reached = isLong ? (current >= tpPx - eps) : (current <= tpPx + eps);
      if (!reached) continue;
      if (!reached) {
        let vwapPx = 0;
        let vAmt = 0;
        try {
          const sinceTs = new Date(entry.createdAt).getTime() - 5 * 60 * 1000;
          const trades = await ex.fetchMyTrades(symbolUnified, sinceTs);
          const opp = isLong ? 'sell' : 'buy';
          for (const t of (trades || [])) {
            if (String(t.side || '').toLowerCase() !== opp) continue;
            let a = Number(t.amount || 0);
            const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
            if (ctVal > 0) {
              const looksContract = Number.isInteger(a) || (a >= 1 && ctVal <= 0.1);
              if (looksContract) a = a * ctVal;
            }
            const p = Number(t.price || 0);
            if (a > 0 && p > 0) {
              vAmt += a;
              vwapPx += a * p;
            }
          }
        } catch {}
        if (vAmt > 0) {
          vwapPx = vwapPx / vAmt;
          if (isLong ? (vwapPx >= tpPx - eps) : (vwapPx <= tpPx + eps)) {
            current = vwapPx;
          } else {
            continue;
          }
        } else {
          continue;
        }
      }
      let qty = Number(entry.filledQty || entry.qty || tp.qty || 0);
      try {
        const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
        if (ctVal > 0) {
          const looksContract = Number.isInteger(qty) || (qty >= 1 && ctVal <= 0.1);
          if (looksContract) qty = qty * ctVal;
        }
      } catch {}
      if (!(qty > 0)) continue;

      const entryPx = Number(entry.price || tp.meta?.entryPrice || 0);
      const exitPx = isLong ? Math.max(tpPx, current) : Math.min(tpPx, current);
      if (!(entryPx > 0)) continue;

      const pnl = isLong ? (exitPx - entryPx) * qty : (entryPx - exitPx) * qty;

      if (pnl < 0) continue;
      tp.status = 'closed';
      tp.filledQty = qty;
      tp.filledPrice = exitPx;
      tp.realizedPnl = pnl;
      await tp.save();
      tp.pnlSettled = false;

      entry.status = 'closed';
      entry.realizedPnl = pnl;
      entry.pnlSettled = false;
      await logTradeEvent({
        strategyId: f.strategy,
        followerId: f._id,
        venue,
        symbol: symbolUnified,
        event: 'tp_filled',
        side: isLong ? 'win' : 'win',
        qty,
        price: exitPx,
        pnl,
        orderId: tp.venueOrderId || String(tp._id),
        logPfx: '[PNL-Fallback] '
      });
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[PNL][PriceFallbackWarn] ${e.message}${C.reset}`);
  }

    const orphanEntries = await Order.find({
      status: 'filled',
      tag: 'entry',
      $or: [
        { linkedTp: { $exists: false } },
        { linkedTp: null },
      ],
      updatedAt: { $lte: new Date(Date.now() - 3 * 60 * 1000) },
    }).limit(50);

    for (const entry of orphanEntries) {
      try {
        const f = await Follower.findById(entry.follower).populate('exchangeAccount');
        if (!f || !f.exchangeAccount) continue;

        const venue = String(f.exchangeAccount.venue || '').toLowerCase();
        const ex = getClient(venue, {
          apiKey: f.exchangeAccount.apiKey,
          apiSecret: f.exchangeAccount.apiSecret,
          apiPass: f.exchangeAccount.apiPass,
        });

        await loadMarkets(ex);
        const symbolUnified = resolveMarketSymbol(ex, venue, entry.symbol);
        const liveQty = await getLivePositionSize({ ex, symbol: symbolUnified, entrySide: entry.side });
        if (liveQty > 0) continue;

        entry.status = 'closed';
        await entry.save();
        if (DBG) console.log(`${C.green}[PNL][Healer] Closed orphan filled entry ${entry._id}${C.reset}`);
      } catch (e) {
        if (DBG) console.log(`${C.dim}[PNL][OrphanEntryWarn] ${e.message}${C.reset}`);
      }
    }

  } catch (e) {
    console.error(`${C.red}[PNL][Healer] Error: ${e.message}${C.reset}`);
  }
}

/* --------------------- public: start background loop --------------------- */
export function startAutoPnlHarvester() {
  const INTERVAL_MS = Number(process.env.PNL_HARVEST_MS || 30_000);

  const tick = async () => {
    try {
      // 1. Run standard harvester
      const followers = await Follower.find({ enabled: true, live: true })
        .populate('exchangeAccount strategy')
        .lean();

      if (!followers.length && DBG) console.log(`${C.dim}[PNL] no active followers${C.reset}`);

      for (const f of followers) {
        try {
          const stopped = await enforceDrawdownForFollower(f);
          if (stopped) continue;
          await harvestFollower(f);
        } catch (e) {
          if (DBG) console.log(`${C.dim}[PNL][followerWarn] ${f._id} ${e.message}${C.reset}`);
        }
      }
      
      // 2. Run healer (occasionally or every tick? every tick is fine if limit is low)
      await healUnsettledOrders();

    } catch (e) {
      console.error(`${C.red}[PNL] loop error: ${e.message}${C.reset}`);
    } finally {
      setTimeout(tick, INTERVAL_MS);
    }
  };

  console.log(`${C.cyan}[PNL] auto-harvester started (every ${INTERVAL_MS}ms)${C.reset}`);
  tick();
}

export async function runPnlHarvesterOnce({ venue } = {}) {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(uri, { dbName: 'copier' });
  }

  const followers = await Follower.find({ enabled: true, live: true })
    .populate('exchangeAccount strategy')
    .lean();

  for (const f of followers) {
    const v = String(f.exchangeAccount?.venue || '').toLowerCase();
    if (venue && v !== String(venue).toLowerCase()) continue;
    try {
      const stopped = await enforceDrawdownForFollower(f);
      if (stopped) continue;
      await harvestFollower(f);
    } catch (e) {
      if (DBG) console.log(`${C.dim}[PNL][followerWarn] ${f._id} ${e.message}${C.reset}`);
    }
  }

  await healUnsettledOrders();
}
