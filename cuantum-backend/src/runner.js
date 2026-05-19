// src/runner.js

import { Strategy, StrategyState, Follower, Order, User } from './models.js';
import cuanterusRunner from './sources/cuanterusV2.js';
import { UserCredit } from './models.js';
import { handlePerEntryTP } from './services/tpManager.perEntry.js';
import { rebuildAllTpOnStartup } from './bootstrap/rebuildTpOnStart.js';

// src/runner.js (top imports)
import {
  getClient,
  loadMarkets,
  resolveMarketSymbol,
  fetchAvailableUSD,
  fetchTotalBalanceUSD,
  setTradingMode,
  placeLimitUnified,
  preCheckAndRound,
  placeImmediateReduceOnlyTpUnified,   // <-- kept for aggregated behavior
} from './adapters/ccxtUnified.js';


import {
  placeImmediateTpForPending,
  noteFill,
  maybeAdjustTpAfterN,
  setTpFromEntryPct,
  massTpOnEntirePosition,
} from './services/tpManager.js';
import { sendEmail } from './services/mail.js';
import { logTradeEvent } from './services/tradeLogger.js';

import ccxt from 'ccxt';

// Venue-specific references for Pine-accurate context
const VENUE_REFS = {
  binance: getClient('binance', { options: { defaultType: 'future' } }),
  bybit: getClient('bybit', { options: { defaultType: 'swap' } }),
  okx: getClient('okx', { options: { defaultType: 'swap' } }),
  bitget: getClient('bitget', { options: { defaultType: 'swap' } }),
};

// Global OHLC cache to dedup fetches across strategies
export const globalOhlcCache = {
  data: {},
  lastClear: Date.now()
};

// Auto-clear cache every 5 minutes
setInterval(() => {
  globalOhlcCache.data = {};
  globalOhlcCache.lastClear = Date.now();
}, 5 * 60 * 1000);

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  red: '\x1b[31m',
};
const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';

// ---- PAUSE STATE ----
let RUNNER_PAUSED = (process.env.RUNNER_PAUSED || 'true').toLowerCase() === 'true';
export function setRunnerPaused(v) {
  RUNNER_PAUSED = !!v;
  console.log(`${C.yellow}[Runner] PAUSED = ${RUNNER_PAUSED}${C.reset}`);
}
export function isRunnerPaused() {
  return RUNNER_PAUSED;
}

const f2 = (n) => (Number(n) || 0).toFixed(2);
const f6 = (n) => (Number(n) || 0).toFixed(6);

// ---------------- Shared helpers ----------------

async function awaitFilled(
  ex,
  symbol,
  orderRef,
  {
    timeoutMs = 120000,
    pollMs = 1500,
  } = {},
) {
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
  const isDead = (st) =>
    /(canceled|cancelled|rejected|expired)/i.test(String(st || ''));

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
            if (isDead(st)) {
              throw new Error(
                `Order ${targetId || targetCid} ended with status=${st}`,
              );
            }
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
            if (isDead(st)) {
              throw new Error(
                `Order ${targetId || targetCid} ended with status=${st}`,
              );
            }
          }
        }
      } catch (_) {}

      // 3) fetchOrder (direct)
      try {
        const params = isBybit ? { acknowledged: true } : {};
        const direct = await ex.fetchOrder(
          targetId || targetCid,
          symbol,
          params,
        );
        if (direct) {
          const st = String(direct.status || '').toLowerCase();
          if (isClosed(st)) return direct;
          if (isDead(st)) {
            throw new Error(
              `Order ${targetId || targetCid} ended with status=${st}`,
            );
          }
        }
      } catch (_) {}
    } catch (fatal) {
      throw fatal;
    }

    await new Promise((r) => setTimeout(r, pollMs));
  }

  throw new Error(
    `Order ${targetId || targetCid} not filled within ${timeoutMs}ms`,
  );
}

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
        String(o.info?.reduceOnly).toLowerCase() === 'true' ||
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


async function cancelSideForStrategyFollowers(strategy, side, venueFilter = null) {
  const followers = await Follower.find({
    strategy: strategy._id,
    enabled: true,
    live: true,
  })
    .populate('exchangeAccount')
    .lean();

  for (const f of followers) {
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;
    const venue = (exAcc.venue || '').toLowerCase();
    
    if (venueFilter && venue !== venueFilter.toLowerCase()) continue;

    try {
      const ex = getClient(venue, {
        apiKey: exAcc.apiKey,
        apiSecret: exAcc.apiSecret,
        apiPass: exAcc.apiPass,
      });
      await loadMarkets(ex);
      const baseSym =
        f.symbolOverride ||
        strategy.config?.symbol ||
        strategy.config?.tvSymbol ||
        'BTCUSDT';
      const symbol = resolveMarketSymbol(ex, venue, baseSym);
      await cancelPendingEntriesOfSide(ex, symbol, side);
    } catch (e) {
      if (DBG) {
        console.log(
          `${C.dim}[CancelSide] follower=${f._id} side=${side} err=${e.message}${C.reset}`,
        );
      }
    }
  }
}

// ---------------- CUANTERUS V3 PINE STATE ----------------

function normalizeV3(v = {}) {
  return {
    entry_buy: !!v.entry_buy,
    entry_sell: !!v.entry_sell,
    filled_buy: !!v.filled_buy,
    filled_sell: !!v.filled_sell,
    entry_id: Number.isFinite(v.entry_id) ? v.entry_id : 0,
    buy_id: Number.isFinite(v.buy_id) ? v.buy_id : 1,
    sell_id: Number.isFinite(v.sell_id) ? v.sell_id : 1,
    crossed_bar: Number.isFinite(v.crossed_bar) ? v.crossed_bar : 0,
    limit_entry_price: Number(v.limit_entry_price || 0),
    limit_entry_buy: Number(v.limit_entry_buy || 0),
    limit_entry_sell: Number(v.limit_entry_sell || 0),
    entry_price: Array.isArray(v.entry_price) ? [...v.entry_price] : [],
    exit_buy_price: Array.isArray(v.exit_buy_price)
      ? [...v.exit_buy_price]
      : [],
    exit_buy_id: Array.isArray(v.exit_buy_id) ? [...v.exit_buy_id] : [],
    exit_sell_price: Array.isArray(v.exit_sell_price)
      ? [...v.exit_sell_price]
      : [],
    exit_sell_id: Array.isArray(v.exit_sell_id)
      ? [...v.exit_sell_id]
      : [],
    bar_index: Number.isFinite(v.bar_index) ? v.bar_index : 0,
    last_bar_ts: Number.isFinite(v.last_bar_ts) ? v.last_bar_ts : 0,
  };
}

async function saveV3State(strategyId, baseJson, v3) {
  const json = { ...(baseJson || {}), v3 };
  await StrategyState.updateOne(
    { strategyId },
    { $set: { json, lastHeartbeat: new Date() } },
    { upsert: true },
  );
}

// -------- OHLC context for Pine-accurate logic (Per Venue) --------

async function getPineContext(ref, venue, symbol) {
  const cacheKey = `${venue}:${symbol}`;

  // Check cache (deduplicate simultaneous requests)
  if (globalOhlcCache.data[cacheKey]) {
    return globalOhlcCache.data[cacheKey];
  }

  const promise = (async () => {
    // 4H ATR(20)
    const o4 = await ref.fetchOHLCV(symbol, '4h', undefined, 21);
    if (!o4 || o4.length < 21) {
      throw new Error(`not-enough-4h-candles (${venue} 4h)`);
    }

    let trSum = 0;
    for (let i = 1; i < o4.length; i++) {
      const [, , hi, lo] = o4[i];
      const prevClose = o4[i - 1][4];
      const tr = Math.max(
        hi - lo,
        Math.abs(hi - prevClose),
        Math.abs(lo - prevClose),
      );
      trSum += tr;
    }
    const atr20 = trSum / 20;
    const last4hClose = o4[o4.length - 1][4];
    const ATR4H_percent = ((atr20 / last4hClose) * 100) / 6;

    // 5m context (prev closed + current)
    const o5 = await ref.fetchOHLCV(symbol, '5m', undefined, 3);
    if (!o5 || o5.length < 2) {
      throw new Error(`not-enough-5m-candles (${venue} 5m)`);
    }

    const prev = o5[o5.length - 2];
    const curr = o5[o5.length - 1];

    const prevBar = {
      time: prev[0],
      open: prev[1],
      high: prev[2],
      low: prev[3],
      close: prev[4],
    };
    const bar = {
      time: curr[0],
      open: curr[1],
      high: curr[2],
      low: curr[3],
      close: curr[4],
    };

    return { ATR4H_percent, last4hClose, prevBar, bar };
  })();

  globalOhlcCache.data[cacheKey] = promise;
  return promise;
}

/**
 * Pine-accurate step for CUANTERUS V3 Alerts logic.
 * Uses Binance OHLC (4h + 5m) for:
 *  - when to OPEN BUY/SELL limit (openBuy/openSell)
 *  - when to CANCEL BUY/SELL batches (cancelBuy/cancelSell)
 * Execution/fills remain on follower exchanges.
 */
function pineStepV3(v3, ctx, cfg) {
  const { ATR4H_percent, prevBar, bar } = ctx;
  const { time_entry, buy_strategy, sell_strategy } = cfg;

  const time = bar.time;
  const close = bar.close;
  const high = bar.high;
  const low = bar.low;
  const prev_low = prevBar ? prevBar.low : low;
  const prev_high = prevBar ? prevBar.high : high;

  const events = {
    openBuy: false,
    openSell: false,
    cancelBuy: false,
    cancelSell: false,
  };

  // -------- BUY STRATEGY BLOCK --------
  if (buy_strategy) {
    // Open BUY "limit"
    if (time > time_entry && !v3.entry_buy && !v3.entry_sell) {
      v3.limit_entry_price = close;
      v3.limit_entry_buy = close * (1 - ATR4H_percent / 100);
      v3.limit_entry_sell = close * (1 + ATR4H_percent / 100);

      v3.entry_price.push(close);

      events.openBuy = true;

      v3.entry_buy = true;
      v3.entry_sell = true;
      v3.filled_buy = false;
      v3.filled_sell = false;
      v3.entry_id += 1;
    }

    // Synthetic BUY filled
    if (
      time > time_entry &&
      prev_low > v3.limit_entry_buy &&
      low < v3.limit_entry_buy &&
      v3.entry_buy &&
      v3.entry_sell &&
      !v3.filled_buy
    ) {
      v3.filled_buy = true;
      v3.crossed_bar = v3.bar_index;
    }

    // Synthetic SELL filled (opposite wins)
    if (
      time > time_entry &&
      prev_high < v3.limit_entry_sell &&
      high > v3.limit_entry_sell &&
      v3.entry_buy &&
      v3.entry_sell &&
      !v3.filled_sell
    ) {
      v3.filled_sell = true;
      v3.crossed_bar = v3.bar_index;
    }

    // 1 bar after cross & SELL filled -> cancel BUY side
    if (
      v3.bar_index - v3.crossed_bar === 1 &&
      (v3.entry_buy || v3.entry_sell) &&
      v3.filled_sell
    ) {
      events.cancelBuy = true;
    }

    // 2 bars after -> reset
    if (
      v3.bar_index - v3.crossed_bar === 2 &&
      (v3.entry_buy || v3.entry_sell)
    ) {
      v3.entry_buy = false;
      v3.entry_sell = false;
    }
  }

  // -------- SELL STRATEGY BLOCK --------
  if (sell_strategy) {
    // Open SELL "limit" (if BUY block didn't already arm)
    if (time > time_entry && !v3.entry_buy && !v3.entry_sell) {
      v3.limit_entry_price = close;
      v3.limit_entry_buy = close * (1 - ATR4H_percent / 100);
      v3.limit_entry_sell = close * (1 + ATR4H_percent / 100);

      v3.entry_price.push(close);

      events.openSell = true;

      v3.entry_buy = true;
      v3.entry_sell = true;
      v3.filled_buy = false;
      v3.filled_sell = false;
      v3.entry_id += 1;
    }

    // Synthetic SELL filled
    if (
      time > time_entry &&
      prev_high < v3.limit_entry_sell &&
      high > v3.limit_entry_sell &&
      v3.entry_buy &&
      v3.entry_sell &&
      !v3.filled_sell
    ) {
      v3.filled_sell = true;
      v3.crossed_bar = v3.bar_index;
    }

    // Synthetic BUY filled (opposite wins)
    if (
      time > time_entry &&
      prev_low > v3.limit_entry_buy &&
      low < v3.limit_entry_buy &&
      v3.entry_buy &&
      v3.entry_sell &&
      !v3.filled_buy
    ) {
      v3.filled_buy = true;
      v3.crossed_bar = v3.bar_index;
    }

    // 1 bar after cross & BUY filled -> cancel SELL side
    if (
      v3.bar_index - v3.crossed_bar === 1 &&
      (v3.entry_buy || v3.entry_sell) &&
      v3.filled_buy
    ) {
      events.cancelSell = true;
    }

    // 2 bars after -> reset
    if (
      v3.bar_index - v3.crossed_bar === 2 &&
      (v3.entry_buy || v3.entry_sell)
    ) {
      v3.entry_buy = false;
      v3.entry_sell = false;
    }
  }

  return { nextState: v3, events };
}

// ---------------- ROUTER ----------------

export async function routeTriggersToFollowers(
  strategy,
  strategyTvSymbol,
  _lastPrice,
  triggers,
  venueFilter = null
) {
  const followers = await Follower.find({
    strategy: strategy._id,
    enabled: true,
    live: true,
  })
    .populate('exchangeAccount')
    .lean();

  if (!followers.length) {
    console.log(
      `${C.dim}[Route] No live followers for "${strategy.name}"${C.reset}`,
    );
    return;
  }

  for (const trig of triggers || []) {
    const side = String(trig.side || '').toLowerCase();
    if (side !== 'buy' && side !== 'sell') continue;

    const externalLimit = Number(trig.limitPrice || 0) || null;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc) {
        console.error(
          `${C.red}[RouteError] follower=${f._id} missing exchangeAccount${C.reset}`,
        );
        continue;
      }

      const venue = (exAcc.venue || '').toLowerCase();
      if (venueFilter && venue !== venueFilter.toLowerCase()) continue;
      
      const logPfx = `[Trade][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(
          `${C.yellow}[Credit] skip follower=${f._id} (balance=${creditBal})${C.reset}`,
        );
        continue;
      }

      try {
        const ex = getClient(venue, {
          apiKey: exAcc.apiKey,
          apiSecret: exAcc.apiSecret,
          apiPass: exAcc.apiPass,
        });
        await loadMarkets(ex);

        const baseSym =
          f.symbolOverride ||
          strategyTvSymbol ||
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          'BTCUSDT';

        const symbol = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbol);

        let limitPx = null;
        if (externalLimit) {
          const p = mkt.precision?.price ?? 8;
          limitPx = Number(externalLimit.toFixed(p));
        } else if (trig.limitPrice) {
          const p = mkt.precision?.price ?? 8;
          limitPx = Number(Number(trig.limitPrice).toFixed(p));
        } else if (_lastPrice) {
          const p = mkt.precision?.price ?? 8;
          limitPx = Number(Number(_lastPrice).toFixed(p));
        }

        if (!limitPx || limitPx <= 0) {
          if (DBG) {
            console.log(
              `${C.dim}${logPfx}skip — no valid limitPx${C.reset}`,
            );
          }
          continue;
        }

        // --- Drawdown Check ---
        const maxDD = Number(f.maxDrawdownPercent || 0);
        const startBal = Number(f.startBalance || 0);
        if (maxDD > 0 && startBal > 0) {
          const curBal = await fetchTotalBalanceUSD(ex);
          let ddBal = curBal;
          const unreal = await fetchUnrealizedPnlUSD(ex, symbol);
          if (Number.isFinite(unreal)) {
            const altBal = startBal + unreal;
            ddBal = Math.min(ddBal, altBal);
          }
          const ddLimit = startBal * (1 - maxDD / 100);
          if (ddBal <= ddLimit) {
            console.log(
              `${C.red}[Drawdown] follower=${f._id} STOPPED! Bal=${f2(ddBal)} < Limit=${f2(ddLimit)} (Start=${f2(startBal)}, DD=${maxDD}%, Eq=${f2(curBal)}, UPNL=${f2(unreal)})${C.reset}`
            );
            await Follower.updateOne({ _id: f._id }, { $set: { enabled: false, status: 'paused' } });
            try {
              const userDoc = await User.findById(f.user).select('email').lean();
              const to = String(userDoc?.email || '').trim();
              if (to) {
                const subject = `Bot stopped: drawdown limit reached`;
                const html = `
                  <div>
                    <p>Your bot has been paused because it reached the drawdown limit.</p>
                    <p><strong>Strategy:</strong> ${strategy.name}</p>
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
            continue;
          }
        }
        // ----------------------

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(
          1,
          Math.min(125, Number(f.leverage || 1)),
        );
        // We take 95% of available balance (5% buffer) to leave ample room for fees/margin diffs.
        // This prevents "ab not enough" errors on Bybit.
        // For Bybit, we increase buffer to 10% (0.90) as it is more sensitive to margin fluctuations.
        const isBybit = venue.includes('bybit');
        const buffer = isBybit ? 0.90 : 0.95;
        const safeAvailUSD = availUSD * buffer;
        const walletCap = Math.min(capitalUSD, safeAvailUSD);

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(
            `Qty invalid. needWallet=${f2(
              pre.needWalletUSD,
            )} minQty=${pre.minQty || 'n/a'} minCost=${
              pre.minCost || 'n/a'
            }`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          throw new Error(
            `Capital too small. Need >= ${f2(
              pre.needWalletUSD,
            )} USDT (lev=${leverage}), have ${f2(walletCap)}`,
          );
        }

        await setTradingMode(ex, venue, symbol, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        if (DBG || true) { // Force log for debugging "Qty invalid"
          console.log(
            `${C.dim}${logPfx}Placing ${side} qty=${pre.qtyRounded} px=${pre.pxRounded} (step=${mkt.precision?.amount} min=${pre.minQty})${C.reset}`
          );
        }

        const ord = await placeLimitUnified(
          ex,
          venue,
          symbol,
          side,
          pre.qtyRounded,
          pre.pxRounded,
          {
            postOnly: true,
            reduceOnly: false,
            marginMode: f.marginMode,
            hedgeMode: !!f.hedgeMode,
          },
        );

        // placeImmediateTpForPending is currently a NO-OP (no immediate TP)
        try {
          await placeImmediateTpForPending(
            ex,
            symbol,
            side,
            pre.pxRounded,
            pre.qtyRounded,
            0.002,
            { hedgeMode: !!f.hedgeMode },
          );
        } catch (eTP) {
          if (DBG) {
            console.log(
              `${C.dim}${logPfx}TP pending skipped: ${eTP.message}${C.reset}`,
            );
          }
        }

        await Order.create({
          follower: f._id,
          signal: `native-${Date.now()}-${side}`,
          symbol,
          side,
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          leverage, // Save leverage snapshot
          initialMargin: pre.needWalletUSD,
          venueOrderId: String(ord?.id || ord?.orderId || ''),
          status: 'submitted',
          tag: 'entry',
          meta: {
            tpOffsetPct: f.takeProfitPct ? (f.takeProfitPct / 100) : 0.002, // Store intended TP offset (default 0.2%)
          }
        });

        console.log(
          `${C.green}${logPfx}${strategy.name} ${symbol} ${side.toUpperCase()} ` +
            `qty=${f6(pre.qtyRounded)} @ ${f2(pre.pxRounded)} ` +
            `avail=${f2(availUSD)} cap=${f2(capitalUSD)} lev=${leverage}${C.reset}`,
        );

        // Wait for fill, then attach TP (0.2% price move) only if real position
        // Real fill handling — wait for fill, then place reduce-only TP per-entry (works across venues)
        try {
          const orderId = ord?.id || ord?.orderId;
          if (orderId) {
            const filled = await awaitFilled(ex, symbol, orderId, {
              timeoutMs: 90_000,
              pollMs: 1500,
            });

            // cancel pending entries on the opposite side, like before
            const opposite = side === 'buy' ? 'sell' : 'buy';
            await cancelPendingEntriesOfSide(ex, symbol, opposite);

            // compute filled price/qty safely
            const avgFilledPx = Number(
              filled?.average ?? filled?.price ?? pre.pxRounded
            );
            const filledQty = Number(
              filled?.amount ?? filled?.filled ?? pre.qtyRounded
            );

            if (Number.isFinite(avgFilledPx) && filledQty > 0) {
              // ----- NEW: branch on tp_rules (per_entry vs aggregated) -----
              const tp_rules = f.tp_rules || strategy.tp_rules || strategy.config?.tp_rules || 'per_entry';
              const effectiveTpRules = tp_rules === 'aggregated' ? 'per_entry' : tp_rules;

              if (effectiveTpRules === 'per_entry') {
                // Per-entry TP: let the new service place a reduce-only TP per entry.
                // We attempt to fetch the entry Order doc (created earlier) so we can pass it to the handler.
                let entryDoc = null;
                try {
                  entryDoc = await Order.findOne({ venueOrderId: String(orderId) }).lean();
                } catch (eEntryFetch) {
                  // ignore - will fallback to generated entry object
                }

                if (entryDoc) {
                  entryDoc.avgFillPrice = avgFilledPx;
                  entryDoc.filledQty = filledQty;
                  entryDoc.filled = filledQty;
                  entryDoc.qty = filledQty;
                  entryDoc.price = avgFilledPx;
                } else {
                  // fallback minimal entry object for TP calculation
                  entryDoc = {
                    _id: null,
                    symbol,
                    side,
                    avgFillPrice: avgFilledPx,
                    filledQty,
                    filled: filledQty,
                    qty: filledQty,
                    price: avgFilledPx,
                    venueOrderId: String(orderId),
                  };
                }

                try {
                  await handlePerEntryTP({
                    entry: entryDoc,
                    follower: f,
                    strategy,
                    venue: ex.id || venue,
                    ex,
                    tpOffsetPct: 0.002, // Enforce 0.2% per user request
                  });
                } catch (ePer) {
                  console.error(
                    `${C.red}[TP/per_entry][follower=${f._id}] ${ePer.message}${C.reset}`,
                  );
                }
              } else {
                // EXISTING aggregated/per-entry immediate TP (unchanged behavior)
                // Use follower preference or default 0.2%
                const tpOffsetPct = f.takeProfitPct ? (f.takeProfitPct / 100) : 0.002;

                const tpOk = await placeImmediateReduceOnlyTpUnified(
                  ex,
                  venue,
                  symbol,
                  side,               // entry side
                  avgFilledPx,        // entry price
                  filledQty,          // per-entry qty
                  tpOffsetPct,        // 0.2% or user defined
                  {
                    hedgeMode: !!f.hedgeMode,
                    marginMode: f.marginMode || 'cross',
                  }
                );

                if (tpOk) {
                  // [FIX] Save TP order to DB so it appears in frontend
                  try {
                    const tpPrice = tpOk.price || tpOk.stopPrice || (side === 'buy' ? avgFilledPx * (1 + tpOffsetPct) : avgFilledPx * (1 - tpOffsetPct));
                    
                    const tpDoc = await Order.create({
                        follower: f._id,
                        signal: `tp-${Date.now()}-${side}`,
                        symbol,
                        side: side === 'buy' ? 'sell' : 'buy',
                        type: 'limit',
                        qty: filledQty,
                        price: tpPrice,
                        reduceOnly: true,
                        venueOrderId: String(tpOk.id || tpOk.orderId || ''),
                        status: 'open',
                        tag: 'tp',
                        meta: {
                            linkedEntryId: orderId,
                            tpOffsetPct
                        }
                    });

                    // Link entry -> TP
                    await Order.updateOne(
                        { venueOrderId: String(orderId) },
                        { $set: { linkedTp: tpDoc._id } }
                    );
                    
                    if (DBG) console.log(`${C.green}${logPfx}TP Saved & Linked: ${tpDoc._id}${C.reset}`);
                    await logTradeEvent({
                      strategyId: strategy._id,
                      followerId: f._id,
                      venue,
                      symbol,
                      event: 'tp_submitted',
                      side: side === 'buy' ? 'sell' : 'buy',
                      qty: filledQty,
                      price: tpPrice,
                      orderId: String(tpOk.id || tpOk.orderId || ''),
                      logPfx,
                    });

                  } catch (eDb) {
                     console.error(`${C.red}${logPfx}Failed to save TP to DB: ${eDb.message}${C.reset}`);
                  }
                } else if (DBG) {
                  console.log(
                    `${C.dim}${logPfx}TP watcher: per-entry TP skipped/failed${C.reset}`,
                  );
                }

                // 2) Track this fill for potential aggregate TP
                //    posKey = which side of the hedge this belongs to
                const posKey = f.hedgeMode
                  ? side === 'buy'
                    ? 'LONG'
                    : 'SHORT'
                  : 'BOTH';

                // NOTE: tpManager.noteFill can accept more args than it uses;
                // we pass qty so it can compute unit size for the 5x rule.
                noteFill(
                  symbol,
                  side,
                  ex.id || venue,
                  posKey,
                  filledQty,
                );

                // 3) If position size >= 5x typical order size, place ONE aggregate TP
                //    using the position's average entry price:
                //    - LONG:  entry * (1 + 0.2%)
                //    - SHORT: entry * (1 - 0.2%)
                try {
                  const aggOk = await maybeAdjustTpAfterN(ex, symbol, side, {
                    threshold: 5,                // minimum 5 fills before aggregating
                    ratio: 1,                    // position size must be >= 5x "1x entry"
                    pct: 0.002,                  // 0.2% offset
                    hedgeMode: !!f.hedgeMode,
                  });

                  if (aggOk && DBG) {
                    console.log(
                      `${C.dim}${logPfx}TP watcher: aggregate TP placed from position avg entry${C.reset}`,
                    );
                  }
                } catch (eAgg) {
                  if (DBG) {
                    console.log(
                      `${C.dim}${logPfx}TP watcher: aggregate TP check failed: ${eAgg.message}${C.reset}`,
                    );
                  }
                }
              }
            }


            try {
              await Order.updateOne(
                { venueOrderId: String(orderId) },
                {
                  $set: {
                    status: 'filled',
                    filledAt: new Date(),
                    filledQty: Number(filled?.filled ?? pre.qtyRounded),
                  },
                }
              );
            } catch {}
          }
        } catch (eFill) {
          if (DBG) console.log(`${C.dim}${logPfx}awaitFilled: ${eFill.message}${C.reset}`);
        
        }
      } catch (e) {
        console.error(
          `${C.red}${logPfx}${side} → ${e.message}${C.reset}`,
        );
        try {
          await Order.create({
            follower: f._id,
            signal: `native-${Date.now()}-${side}`,
            symbol:
              f.symbolOverride ||
              strategyTvSymbol ||
              strategy.config?.symbol ||
              'BTCUSDT',
            side,
            type: 'limit',
            qty: 0,
            price: 0,
            reduceOnly: false,
            venueOrderId: '',
            status: 'error',
            error: e.message,
            tag: 'entry',
          });
        } catch {}
      }
    }
  }
}

// ---------------- MAIN LOOP ----------------

// Enforce hedge mode on all live followers' exchange accounts.
// This runs once at runner start. Non-fatal: errors are logged but don't stop the runner.
async function enforceHedgeModeForAllFollowers() {
  console.log(`${C.yellow}[Runner] enforcing HEDGE mode for all live followers...${C.reset}`);
  const followers = await Follower.find({ enabled: true, live: true }).populate('exchangeAccount').lean();

  const seen = new Set();
  for (const f of followers || []) {
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;
    const accKey = String(exAcc._id || `${exAcc.venue}:${exAcc.apiKey}`).toLowerCase();
    if (seen.has(accKey)) continue;
    seen.add(accKey);

    const venue = (exAcc.venue || '').toLowerCase();
    try {
      const ex = getClient(venue, {
        apiKey: exAcc.apiKey,
        apiSecret: exAcc.apiSecret,
        apiPass: exAcc.apiPass,
      });
      await loadMarkets(ex);

      // Try setPositionMode(true) if supported by ccxt/exchange
      try {
        if (typeof ex.setPositionMode === 'function') {
          console.log(`[MODE][${ex.id}] attempting setPositionMode(true) for account ${exAcc._id || exAcc.apiKey}`);
          await ex.setPositionMode(true);
          console.log(`[MODE][${ex.id}] setPositionMode(true) OK`);
        } else {
          if (DBG) console.log(`[MODE][${ex.id}] setPositionMode not available on this client, skipping direct call`);
        }
      } catch (e) {
        console.log(`[MODE][${ex.id}] setPositionMode(true) failed: ${e.message}`);
      }

      // Apply setTradingMode to ensure leverage and margin mode and attempt hedge mode there too
      try {
        await setTradingMode(ex, venue, f.symbolOverride || (f.symbolOverride || 'BTCUSDT'), {
          leverage: Number(f.leverage || 1),
          marginMode: f.marginMode || 'cross',
          hedgeMode: true,
        });
        console.log(`[MODE][${ex.id}] setTradingMode applied (attempted hedge=true)`);
      } catch (e) {
        console.log(`[MODE][${ex.id}] setTradingMode failed: ${e.message}`);
      }

      // persist follower hedgeMode flag in DB (best-effort)
      try {
        await Follower.updateOne({ _id: f._id }, { $set: { hedgeMode: true } });
        if (DBG) console.log(`[MODE][DB] follower ${f._id} hedgeMode set true`);
      } catch (e) {
        if (DBG) console.log(`[MODE][DB] failed to update follower ${f._id} hedgeMode: ${e.message}`);
      }
    } catch (e) {
      console.error(`[MODE][Error] failed to enforce hedge on account ${accKey}: ${e.message}`);
    }
  }

  console.log(`${C.yellow}[Runner] hedge mode enforcement completed${C.reset}`);
}

export async function startRunner() {
  console.log(
    `${C.cyan}[Runner] starting... (PAUSED=${RUNNER_PAUSED})${C.reset}`,
  );

  // Enforce hedge mode once on startup (non-fatal)
  try {
    // Ensure venue markets are loaded (using shared cache)
    for (const venue of Object.keys(VENUE_REFS)) {
      await loadMarkets(VENUE_REFS[venue]);
    }
    await enforceHedgeModeForAllFollowers();
    // Rebuild TPs and restart watchers
    await rebuildAllTpOnStartup();
  } catch (e) {
    console.error(`${C.red}[Runner] startup error: ${e.message}${C.reset}`);
  }

  // OHLC cache cleared per loop
  let lastLoopTime = 0;

  const loop = async () => {
    try {
      // Clear global OHLC cache if new tick (every 1s is enough to separate loops)
      if (Date.now() - lastLoopTime > 1000) {
        globalOhlcCache.data = {};
        lastLoopTime = Date.now();
      }

      if (RUNNER_PAUSED) {
        console.log(
          `${C.yellow}[Runner] paused — skipping strategy scan${C.reset}`,
        );
        setTimeout(loop, 5000);
        return;
      }

      const nowIso = new Date().toISOString();

      // === V2 LEGACY ===
      const v2Nodes = await Strategy.find({
        source: 'node_cuanterus_v2',
        status: 'active',
      }).lean();

      for (const s of v2Nodes) {
        try {
          const st = await StrategyState.findOne({
            strategyId: s._id,
          }).lean();
          let entriesChecked = st?.entriesChecked || 0;
          let entriesTriggered = st?.entriesTriggered || 0;
          entriesChecked += 1;

          const res = await cuanterusRunner(s);
          const lastPrice = Number(
            res?.lastPrice ?? st?.json?.lastPrice ?? null,
          );

          await StrategyState.updateOne(
            { strategyId: s._id },
            {
              $set: {
                json: { ...(st?.json || {}), lastPrice },
                lastHeartbeat: new Date(),
                entriesChecked,
                entriesTriggered: res?.triggered
                  ? entriesTriggered + 1
                  : entriesTriggered,
              },
            },
            { upsert: true },
          );

          const sym = String(
            res?.tvSymbol || s?.config?.symbol || '—',
          ).toUpperCase();
          const tf = s?.config?.tfMin
            ? `${s.config.tfMin}m`
            : '—';
          const color = res?.triggered ? C.green : C.cyan;
          const tag = res?.triggered ? 'TRIGGER' : 'heartbeat';
          const pricePart = Number.isFinite(lastPrice)
            ? ` • last price: ${f2(lastPrice)}`
            : '';

          console.log(
            `${color}[Runner][V2] ${s.name} ${sym} ${tf} — ${tag} @ ${nowIso} — ` +
              `checked: ${entriesChecked}, triggered: ${
                res?.triggered
                  ? entriesTriggered + 1
                  : entriesTriggered
              }${pricePart}${C.reset}`,
          );

          if (
            res?.triggered &&
            Array.isArray(res?.triggers) &&
            res.triggers.length
          ) {
            const tvSymbol =
              res.tvSymbol || s?.config?.symbol || 'BTCUSDT';
            await routeTriggersToFollowers(
              s,
              tvSymbol,
              lastPrice,
              res.triggers,
            );
          }
        } catch (e) {
          console.error(
            `${C.red}[Runner][V2] ${s.name} error: ${e.message}${C.reset}`,
          );
          if (DBG) console.error(e);
        }
      }

      // === V3: CUANTERUS V3 — Pine-style via Per-Venue OHLC ===
      const v3Nodes = await Strategy.find({
        source: 'cuanterus_v3',
        status: 'active',
      }).lean();

      for (const s of v3Nodes) {
        try {
          // 1. Get live followers to determine active venues
          const followers = await Follower.find({
            strategy: s._id,
            enabled: true,
            live: true,
          })
            .populate('exchangeAccount')
            .lean();

          if (!followers.length) continue;

          // Unique set of venues
          const activeVenues = [
            ...new Set(
              followers
                .map((f) => f.exchangeAccount?.venue?.toLowerCase())
                .filter((v) => v && VENUE_REFS[v]) // Only supported venues
            ),
          ];

          if (!activeVenues.length) continue;

          // 2. Load Base State
          const st = await StrategyState.findOne({
            strategyId: s._id,
          }).lean();
          const baseJson = st?.json || {};

          // 3. Iterate Venues
          for (const venue of activeVenues) {
            try {
              const ref = VENUE_REFS[venue];
              await loadMarkets(ref); // Ensure markets loaded for symbol resolution

              const rawSym =
                s.config?.symbol ||
                s.config?.tvSymbol ||
                'BTCUSDT';
              const symbol = resolveMarketSymbol(ref, venue, rawSym);

              // Context
              const ctx = await getPineContext(ref, venue, symbol);
              
              // Venue-specific state (or fallback to legacy v3 for migration)
              const previousVenueState =
                baseJson.venues?.[venue] || baseJson.v3 || {};
              
              let v3 = normalizeV3(previousVenueState);

              // Only on NEW closed 5m bar
              if (ctx.bar.time <= v3.last_bar_ts) continue;

              v3.bar_index = (v3.bar_index || 0) + 1;
              v3.last_bar_ts = ctx.bar.time;

              const cfg = {
                time_entry: Number(
                  s.config?.time_entry || s.config?.timeEntry || 0,
                ),
                buy_strategy:
                  s.config?.buy_strategy !== undefined
                    ? !!s.config.buy_strategy
                    : true,
                sell_strategy:
                  s.config?.sell_strategy !== undefined
                    ? !!s.config.sell_strategy
                    : true,
              };

              const { nextState, events } = pineStepV3(v3, ctx, cfg);

              // Save State (Merge into venues object)
              const updateKey = `json.venues.${venue}`;
              await StrategyState.updateOne(
                { strategyId: s._id },
                {
                  $set: {
                    [updateKey]: nextState,
                    lastHeartbeat: new Date(),
                  },
                },
                { upsert: true }
              );

              // Handle Triggers
              const triggers = [];
              if (events.openBuy) {
                triggers.push({
                  side: 'buy',
                  limitPrice: nextState.limit_entry_buy,
                });
              }
              if (events.openSell) {
                triggers.push({
                  side: 'sell',
                  limitPrice: nextState.limit_entry_sell,
                });
              }

              if (triggers.length) {
                console.log(
                  `${C.green}[Runner][V3][${venue}] ${s.name} open: ` +
                    triggers
                      .map(
                        (t) =>
                          `${t.side.toUpperCase()} @ ${f2(t.limitPrice)}`
                      )
                      .join(', ') +
                    `${C.reset}`
                );
                await routeTriggersToFollowers(
                  s,
                  rawSym,
                  ctx.bar.close, // Pass venue specific close price
                  triggers,
                  venue // Pass venue filter
                );
              } else if (DBG) {
                console.log(
                  `${C.dim}[Runner][V3][${venue}] ${s.name} no new entries on bar_index=${nextState.bar_index}${C.reset}`
                );
              }

              if (events.cancelBuy) {
                console.log(
                  `${C.yellow}[Runner][V3][${venue}] ${s.name} Pine cancel BUY side${C.reset}`
                );
                await cancelSideForStrategyFollowers(s, 'buy', venue);
              }
              if (events.cancelSell) {
                console.log(
                  `${C.yellow}[Runner][V3][${venue}] ${s.name} Pine cancel SELL side${C.reset}`
                );
                await cancelSideForStrategyFollowers(s, 'sell', venue);
              }

            } catch (eVenue) {
              console.error(
                `${C.red}[Runner][V3][${venue}] ${s.name} error: ${eVenue.message}${C.reset}`
              );
            }
          }
        } catch (e) {
          console.error(
            `${C.red}[Runner][V3] ${s.name} error: ${e.message}${C.reset}`
          );
          if (DBG) console.error(e);
        }
      }
    } catch (e) {
      console.error(
        `${C.red}[Runner] loop error: ${e.message}${C.reset}`,
      );
      if (DBG) console.error(e);
    }

    setTimeout(loop, 5000);
  };

  loop();
}

export default {
  startRunner,
  routeTriggersToFollowers,
  setRunnerPaused,
  isRunnerPaused,
};
