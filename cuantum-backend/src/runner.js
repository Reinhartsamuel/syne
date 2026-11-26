// src/runner.js

import { Strategy, StrategyState, Follower, Order, User } from './models.js';
import cuanterusRunner from './sources/cuanterusV2.js';
import { UserCredit } from './models.js';
import { handlePerEntryTP } from './services/tpManager.perEntry.js';
import {
  GRID_SOURCE,
  atrWilder,
  ema,
  normalizeGridCfg,
  normalizeGridState,
  gridStep,
  resolveLegStatus,
} from './sources/gridAtr.js';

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
  placeImmediateReduceOnlyTpUnified,
  placeImmediateReduceOnlySlUnified,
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
import { handleEntryFill } from './services/handleEntryFill.js';
import { filterTriggersPerBar } from './services/v2SignalDedupe.js';
import {
  recordSignals,
  triggerSignalRows,
  gridEventSignalRows,
  heartbeatSignalRow,
  heartbeatDue,
  liveFollowerCount,
  skipAlreadyRecorded,
  fmtPrice,
  fmtPct,
} from './services/signalLog.js';
import { watchFillAndPlaceTp } from './services/watchFillAndPlaceTp.js';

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

// Resolve the TP offset used for a follower+strategy: an explicit follower
// override (takeProfitPct, expressed as a percent) wins, then the strategy's own
// config.tpOffsetPct, then the historical 0.2% default. Values >= 1 are treated as
// percent and divided by 100, mirroring normalizePercentValue() in watchFillAndPlaceTp.
function resolveTpOffsetPct(f, strategy) {
  const followerPct = Number(f?.takeProfitPct);
  if (Number.isFinite(followerPct) && followerPct > 0) return followerPct / 100;

  const cfg = strategy?.config || {};
  const raw = Number(cfg.tpOffsetPct ?? cfg.tp_offset_pct ?? cfg.tpOffsetpct);
  if (!Number.isFinite(raw) || raw <= 0) return 0.002;
  return raw >= 1 ? raw / 100 : raw;
}

// Order-block context for the tp_ob engine. resolveTpObPlan() in
// services/watchFillAndPlaceTp.js reads these off the entry order's `meta`; the
// native V2 signal has no OB levels of its own, so only defined strategy-config
// values are forwarded and the plan degrades gracefully when none are present.
function obContextFromConfig(cfg = {}) {
  const num = (keys) => {
    for (const k of keys) {
      const v = cfg[k];
      if (v === undefined || v === null || v === '') continue;
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return undefined;
  };

  const meta = {};
  const obTop = num(['obTop', 'ob_top']);
  if (obTop !== undefined) meta.obTop = obTop;
  const obBot = num(['obBot', 'ob_bot']);
  if (obBot !== undefined) meta.obBot = obBot;
  const atr = num(['atr', 'atrValue', 'atr_val']);
  if (atr !== undefined) meta.atr = atr;
  const rr = num(['rr', 'i_rr']);
  if (rr !== undefined) meta.rr = rr;
  const slBuffer = num(['slBuffer', 'sl_buffer']);
  if (slBuffer !== undefined) meta.slBuffer = slBuffer;
  const structureTp = num(['structureTp', 'structureTP']);
  if (structureTp !== undefined) meta.structureTp = structureTp;
  const partialPct = num(['partialPct', 'partial_pct']);
  if (partialPct !== undefined) meta.partialPct = partialPct;
  if (cfg.usePartial !== undefined) meta.usePartial = cfg.usePartial;

  return meta;
}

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

  // Timeout: return unfilled order reference instead of throwing
  // This allows callers to register a persistent watcher for delayed fills
  const orderRefObj = targetId ? { id: targetId } : { clientOrderId: targetCid };
  return { filled: false, order: orderRefObj };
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

        // Credentials for the delegated TP engines (watchFillAndPlaceTp builds its
        // own ccxt client). Same account as `ex`, passed separately so the injected
        // dependency matches the webhook call signature exactly.
        const credentials = {
          apiKey: exAcc.apiKey,
          apiSecret: exAcc.apiSecret,
          apiPass: exAcc.apiPass,
        };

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

        const tp_rules =
          f.tp_rules ||
          strategy.tp_rules ||
          strategy.config?.tp_rules ||
          'per_entry';
        const tpOffsetPct = resolveTpOffsetPct(f, strategy);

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
            // Intended TP offset: follower override, else the strategy's own
            // config.tpOffsetPct (previously ignored on this path, which always
            // wrote 0.002), else 0.2%.
            tpOffsetPct,
            // Which TP engine owns this entry — consumed by the delegated engines
            // and by tpMaintenance.rebuildTpAfterRestart().
            tpRules: tp_rules,
            ...obContextFromConfig(strategy.config),
          }
        });

        console.log(
          `${C.green}${logPfx}${strategy.name} ${symbol} ${side.toUpperCase()} ` +
            `qty=${f6(pre.qtyRounded)} @ ${f2(pre.pxRounded)} ` +
            `avail=${f2(availUSD)} cap=${f2(capitalUSD)} lev=${leverage}${C.reset}`,
        );

        // Detached fill handler — fire-and-forget so the runner loop never blocks
        try {
          const orderId = ord?.id || ord?.orderId;
          if (orderId) {
            handleEntryFill({
              ex, venue, symbol, side, orderId: String(orderId),
              pre, f, strategy, tp_rules,
              credentials,
              tpOffsetPct,
              marginMode: f.marginMode || 'cross',
              hedgeMode: !!f.hedgeMode,
              logPfx,
              _awaitFilled: awaitFilled,
              _cancelPendingEntriesOfSide: cancelPendingEntriesOfSide,
              _handlePerEntryTP: handlePerEntryTP,
              _placeImmediateReduceOnlyTpUnified: placeImmediateReduceOnlyTpUnified,
              _watchFillAndPlaceTp: watchFillAndPlaceTp,
              _logTradeEvent: logTradeEvent,
              _noteFill: noteFill,
              _maybeAdjustTpAfterN: maybeAdjustTpAfterN,
              _Order: Order,
            }).catch(eFill => {
              if (DBG) console.log(`${C.dim}${logPfx}handleEntryFill: ${eFill.message}${C.reset}`);
            });
          }
        } catch (eSpawn) {
          if (DBG) console.log(`${logPfx}handleEntryFill spawn failed: ${eSpawn.message}`);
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

// ---- Signal-only grid preview ---------------------------------------------
// A grid strategy with no live follower never reaches the venue loop below
// (venues are derived from followers), so its engine produced no visible
// output at all. This advances a SHADOW ladder in
// `json.venues[<venue>].gridPreview` on a public market-data venue and records
// what the engine would have done. It places no orders and never touches the
// live grid state, so enabling a follower later still starts from the real,
// empty grid.
const GRID_PREVIEW_MIN_INTERVAL_MS = Math.max(
  10_000,
  Number(process.env.GRID_PREVIEW_INTERVAL_MS || 60_000),
);
const GRID_PREVIEW_VENUE = String(
  process.env.GRID_PREVIEW_VENUE || 'binance',
).toLowerCase();
const gridPreviewLastRun = new Map();

/** Public venue used for signal-only grid evaluation (must exist in VENUE_REFS). */
export function gridPreviewVenue() {
  return VENUE_REFS[GRID_PREVIEW_VENUE] ? GRID_PREVIEW_VENUE : 'binance';
}

/** Rate-limit gate: the preview needs ATR-TF candles, once a minute is plenty. */
function gridPreviewDue(strategyId) {
  const last = gridPreviewLastRun.get(String(strategyId)) || 0;
  return Date.now() - last >= GRID_PREVIEW_MIN_INTERVAL_MS;
}

async function runGridSignalPreview(strategy, prevState) {
  gridPreviewLastRun.set(String(strategy._id), Date.now());

  const venue = gridPreviewVenue();
  const ref = VENUE_REFS[venue];
  if (!ref) return;
  const cfg = normalizeGridCfg(strategy.config);
  await loadMarkets(ref);
  const symbol = resolveMarketSymbol(ref, venue, cfg.symbol);
  const ctx = await getGridAtrContext(ref, venue, symbol, cfg);

  const prev = normalizeGridState(prevState?.json?.venues?.[venue]?.gridPreview);
  const { state: grid, events } = gridStep(prev, ctx, cfg);

  // Skips are deduped per (reason, engine bar): the preview runs every minute
  // while a blocking condition can hold for hours.
  const rows = [];
  for (const row of gridEventSignalRows(events, {
    cfg,
    ctx,
    source: GRID_SOURCE,
    symbol,
    timeframe: cfg.atrTf,
    venue,
  })) {
    if (
      row.type === 'skip' &&
      (await skipAlreadyRecorded(strategy._id, row.meta?.reason, row.barTs))
    ) {
      continue;
    }
    rows.push(row);
  }

  let written = await recordSignals(strategy, rows, { mode: 'signal-only' });

  // Dry-run liveness: when the engine produced no actionable event this tick
  // (grid holding, or flat awaiting a lay), still record a heartbeat so the
  // strategy detail page shows it is running. Throttled via signalHeartbeatAt.
  if (!written && heartbeatDue(prevState?.json?.signalHeartbeatAt)) {
    const activeLevels =
      grid?.active && Array.isArray(grid.levels) ? grid.levels.length : 0;
    const atrFrac = Number(grid?.atrFrac);
    const detail = activeLevels
      ? `grid holding · ${activeLevels} leg(s) · base ${fmtPrice(grid.base)} · ATR ${fmtPct(atrFrac)}`
      : 'grid flat · awaiting lay';
    written += await recordSignals(
      strategy,
      [
        heartbeatSignalRow({
          source: GRID_SOURCE,
          price: ctx.close,
          symbol,
          timeframe: cfg.atrTf,
          venue,
          barTs: ctx.barTs,
          detail,
          meta: {
            engine: 'grid_atr',
            active: activeLevels > 0,
            levels: activeLevels,
            base: Number.isFinite(Number(grid?.base)) ? Number(grid.base) : null,
            atrFrac: Number.isFinite(atrFrac) ? atrFrac : null,
            close: Number.isFinite(Number(ctx.close)) ? Number(ctx.close) : null,
            barTs: ctx.barTs,
          },
        }),
      ],
      { mode: 'signal-only' },
    );
  }

  const previewSet = {
    [`json.venues.${venue}.gridPreview`]: grid,
    lastHeartbeat: new Date(),
  };
  if (written) previewSet['json.signalHeartbeatAt'] = Date.now();
  await StrategyState.updateOne(
    { strategyId: strategy._id },
    { $set: previewSet },
    { upsert: true },
  );

  if (written) {
    console.log(
      `${C.dim}[Runner][GRID-preview][${venue}] ${strategy.name} recorded ${written} signal-only row(s)${C.reset}`,
    );
  }
}

// ================= ATR GRID (cuanterus_grid_atr) =================
// Volatility-scaled multi-leg ladder: ATR(N) on a reference TF sets the leg
// spacing; per-leg TP/SL offsets are ATR fractions computed at lay time.
// Decision logic lives in the pure module src/sources/gridAtr.js; this section
// owns persistence (StrategyState.json.venues[venue].grid), order routing and
// reconciliation against Order docs.
//
// Safety model:
//   - Only strategies with source=GRID_SOURCE are scanned here; V2/V3 paths
//     are untouched.
//   - No orders are placed unless the strategy has live+enabled followers
//     (Follower.enabled=true, live=true, funded exchangeAccount). All other
//     time the section is read-only (context fetch + state bookkeeping).
//   - Leg sizing is NOT wallet-based (unlike V2's full-position sizing): each
//     leg is capped by cfg.qtyPerLevelUsd and by cfg.maxGridNotionalUsd /
//     nLegs. With neither cap set the ladder is skipped (fail-closed).
//   - Daily recenter budget (maxRecenters) + per-follower drawdown/credit
//     checks (reused below) bound whipsaw loss.
//   - Orders are post-only limits: a leg that has already been crossed by the
//     market is skipped instead of being chased with a marketable order.

/** ATR-TF market context for one venue: last CLOSED bar + Wilder ATR + EMAs. */
async function getGridAtrContext(ref, venue, symbol, cfg) {
  const cacheKey = `grid:${venue}:${symbol}:${cfg.atrTf}`;
  if (globalOhlcCache.data[cacheKey]) return globalOhlcCache.data[cacheKey];

  const promise = (async () => {
    const need =
      Math.max(cfg.atrPeriod, cfg.trendEmaFast, cfg.trendEmaSlow) + 6;
    const o = await ref.fetchOHLCV(symbol, cfg.atrTf, undefined, need);
    if (!o || o.length < cfg.atrPeriod + 1) {
      throw new Error(`not-enough-${cfg.atrTf}-candles (${venue})`);
    }
    // o[o.length - 1] is the forming bar — decide on the last CLOSED bar only.
    const closed = o.slice(0, -1);
    const last = closed[closed.length - 1];
    const atr = atrWilder(closed, cfg.atrPeriod);
    if (!Number.isFinite(atr) || atr <= 0) {
      throw new Error(`zero-atr (${venue} ${cfg.atrTf})`);
    }
    const closes = closed.map((b) => b[4]);
    const ctx = {
      barTs: last[0],
      close: last[4],
      atr,
      atrFrac: atr / last[4],
    };
    if (cfg.trendEmaSlow > 0) ctx.emaSlow = ema(closes, cfg.trendEmaSlow);
    if (cfg.trendEmaFast > 0) ctx.emaFast = ema(closes, cfg.trendEmaFast);
    return ctx;
  })();

  globalOhlcCache.data[cacheKey] = promise;
  return promise;
}

/**
 * Update leg statuses from Order docs (single source of truth).
 * Only touches legs of the CURRENT base (meta.grid.base), so stale docs from
 * an older base (whose TP/SL may still be open) are never mixed in.
 * Also places missing TP/SL for filled entries that timed out during handleEntryFill.
 */
async function reconcileGridLegs(strategy, venue, grid, limit = 300) {
  if (!grid.active || !grid.levels.length || !grid.base) return;
  const open = grid.levels.filter((l) =>
    ['pending', 'filled'].includes(l.status)
  );
  if (!open.length) return;

  const docs = await Order.find({
    strategy: strategy._id,
    'meta.grid.venue': venue,
    'meta.grid.base': grid.base,
    'meta.grid.leg': { $in: open.map((l) => l.leg) },
  })
    .select('venueOrderId status tag meta follower')
    .lean()
    .limit(limit);
  if (!docs.length) return;

  const byLeg = new Map();
  for (const d of docs) {
    const leg = Number(d.meta?.grid?.leg) || 0;
    if (!open.some((l) => l.leg === leg)) continue;
    if (!byLeg.has(leg)) {
      byLeg.set(leg, { entryDocs: [], tpDocs: [], slDocs: [] });
    }
    const g = byLeg.get(leg);
    if (d.tag === 'entry') g.entryDocs.push(d);
    else if (d.tag === 'tp') g.tpDocs.push(d);
    else if (d.tag === 'sl') g.slDocs.push(d);
  }

  // Collect followers for this venue to get exchange clients for TP/SL placement
  const followers = await Follower.find({
    strategy: strategy._id,
    enabled: true,
    live: true,
  })
    .populate('exchangeAccount')
    .lean();

  const venueFollowers = followers.filter(
    (f) => String(f.exchangeAccount?.venue || '').toLowerCase() === venue
  );

  for (const l of open) {
    const g = byLeg.get(l.leg);
    if (g) {
      l.status = resolveLegStatus(g);
      
      // Check for filled entries without TP/SL (delayed fills after timeout)
      const entryDoc = g.entryDocs?.[0];
      const hasTp = g.tpDocs && g.tpDocs.length > 0;
      const hasSl = g.slDocs && g.slDocs.length > 0;
      
      // If entry is filled but missing TP or SL, place them using grid ATR offsets
      if (entryDoc && resolveLegStatus(g) === 'filled' && (!hasTp || !hasSl)) {
        const follower = venueFollowers.find((f) => String(f._id) === String(entryDoc.follower));
        if (!follower || !follower.exchangeAccount) continue;
        
        const exAcc = follower.exchangeAccount;
        try {
          const ex = getClient(venue, {
            apiKey: exAcc.apiKey,
            apiSecret: exAcc.apiSecret,
            apiPass: exAcc.apiPass,
          });
          await loadMarkets(ex);
          const mkt = ex.market(symbol);
          if (!mkt) continue;

          const side = entryDoc.side;
          const filledPx = Number(entryDoc.price || entryDoc.avgFillPrice);
          const filledQty = Number(entryDoc.filledQty || entryDoc.qty);
          const leverage = Math.max(1, Math.min(125, Number(follower.leverage || 1)));
          const exitSide = side === 'buy' ? 'sell' : 'buy';
          
          const availUSD = await fetchAvailableUSD(ex, venue);
          const isBybit = venue.includes('bybit');
          const buffer = isBybit ? 0.9 : 0.95;
          const walletCap = Math.min(Number(follower.capitalUSD || 0), availUSD * buffer);
          if (!(walletCap > 0)) continue;

          await setTradingMode(ex, venue, symbol, {
            leverage,
            marginMode: follower.marginMode || 'cross',
            hedgeMode: !!follower.hedgeMode,
          });

          const gridTpFrac = Number(grid.tpFrac) || 0;
          const gridSlFrac = Number(grid.slFrac) || 0;

          // Place missing TP
          if (!hasTp && gridTpFrac > 0) {
            const tpPrice = side === 'buy' 
              ? filledPx * (1 + gridTpFrac) 
              : filledPx * (1 - gridTpFrac);
            
            const tpOk = await placeImmediateReduceOnlyTpUnified(
              ex, venue, symbol, side, filledPx, filledQty, gridTpFrac,
              { hedgeMode: !!follower.hedgeMode, marginMode: follower.marginMode || 'cross' },
            );
            if (tpOk) {
              const tpOrderId = String(tpOk.id || tpOk.orderId || '');
              await Order.create({
                follower: follower._id,
                strategy: strategy._id,
                signal: `tp-${Date.now()}-${side}-reconcile`,
                symbol,
                side: exitSide,
                type: 'limit',
                qty: filledQty,
                price: tpPrice,
                reduceOnly: true,
                venueOrderId: tpOrderId,
                status: 'open',
                tag: 'tp',
                meta: { linkedEntryId: entryDoc.venueOrderId, tpOffsetPct: gridTpFrac, grid: entryDoc.meta?.grid },
              });
              await Order.updateOne(
                { venueOrderId: entryDoc.venueOrderId },
                { $set: { linkedTp: (await Order.findOne({ venueOrderId: tpOrderId }).select('_id').lean())._id } },
              );
              console.log(
                `${C.green}[Grid][${venue}] [Reconcile] follower=${follower._id} leg=${l.leg} TP placed @ ${tpPrice.toFixed(6)} (offset ${(gridTpFrac * 100).toFixed(3)}%)${C.reset}`,
              );
            }
          }

          // Place missing SL
          if (!hasSl && gridSlFrac > 0) {
            const slPrice = side === 'buy' 
              ? filledPx * (1 - gridSlFrac) 
              : filledPx * (1 + gridSlFrac);
            
            const slOk = await placeImmediateReduceOnlySlUnified(
              ex, venue, symbol, side, filledPx, filledQty, gridSlFrac,
              { hedgeMode: !!follower.hedgeMode, marginMode: follower.marginMode || 'cross' },
            );
            if (slOk) {
              const slOrderId = String(slOk.id || slOk.orderId || '');
              await Order.create({
                follower: follower._id,
                strategy: strategy._id,
                signal: `sl-${Date.now()}-${side}-reconcile`,
                symbol,
                side: exitSide,
                type: 'limit',
                qty: filledQty,
                price: slPrice,
                reduceOnly: true,
                venueOrderId: slOrderId,
                status: 'open',
                tag: 'sl',
                meta: { linkedEntryId: entryDoc.venueOrderId, slOffsetPct: gridSlFrac, grid: entryDoc.meta?.grid },
              });
              console.log(
                `${C.green}[Grid][${venue}] [Reconcile] follower=${follower._id} leg=${l.leg} SL placed @ ${slPrice.toFixed(6)} (offset ${(gridSlFrac * 100).toFixed(3)}%)${C.reset}`,
              );
            }
          }
        } catch (e) {
          console.error(`${C.red}[Grid][${venue}] [Reconcile] leg=${l.leg} error: ${e.message}${C.reset}`);
        }
      }
    }
  }
}

/**
 * Cancel the PENDING grid entry orders (and their linked TP/SL, if any) for
 * one venue before a fresh lay / recenter. `openOrders` is the PREVIOUS
 * venue grid state's { followerId: { leg: venueOrderId } } map.
 */
async function cancelGridOpenEntries(strategy, venue, openOrders, followers) {
  const byFol = openOrders && typeof openOrders === 'object' ? openOrders : {};
  const fols = followers.filter(
    (f) => byFol[String(f._id)] && String(f.exchangeAccount?.venue || '').toLowerCase() === venue
  );
  for (const f of fols) {
    const map = byFol[String(f._id)] || {};
    const ids = [...new Set(Object.values(map).filter(Boolean))];
    if (!ids.length) continue;
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;
    try {
      const ex = getClient(venue, {
        apiKey: exAcc.apiKey,
        apiSecret: exAcc.apiSecret,
        apiPass: exAcc.apiPass,
      });
      await loadMarkets(ex);
      const symbol = resolveMarketSymbol(
        ex,
        venue,
        strategy.config?.symbol || strategy.config?.tvSymbol || 'BTCUSDT',
      );
      // Already-canceled entries are excluded so a repeated tick (fail-safe
      // re-runs on every loop while the budget skip persists) is a no-op.
      const entries = await Order.find({
        strategy: strategy._id,
        venueOrderId: { $in: ids },
        tag: 'entry',
        status: { $ne: 'canceled' },
      }).lean();
      for (const e of entries) {
        try {
          await ex.cancelOrder(e.venueOrderId, symbol, undefined);
        } catch (_) {
          /* already filled or gone — fine */
        }
        await Order.updateOne(
          { _id: e._id },
          { $set: { status: 'canceled' } },
        );
        // linked TP (if one was ever placed for this entry)
        if (e.linkedTp) {
          const tp = await Order.findById(e.linkedTp).lean();
          if (tp?.venueOrderId) {
            try {
              await ex.cancelOrder(tp.venueOrderId, symbol, undefined);
            } catch (_) {}
            await Order.updateOne(
              { _id: tp._id },
              { $set: { status: 'canceled' } },
            );
          }
        }
        // linked SL docs
        const sls = await Order.find({
          strategy: strategy._id,
          tag: 'sl',
          'meta.linkedEntryId': String(e.venueOrderId),
        })
          .select('venueOrderId')
          .lean();
        for (const sl of sls) {
          if (!sl.venueOrderId) continue;
          try {
            await ex.cancelOrder(sl.venueOrderId, symbol, undefined);
          } catch (_) {}
          await Order.updateOne({ _id: sl._id }, { $set: { status: 'canceled' } });
        }
      }
      console.log(
        `${C.yellow}[Grid][${venue}] ${strategy.name} canceled ${entries.length} stale entry order(s) for follower=${f._id}${C.reset}`,
      );
    } catch (e) {
      console.error(
        `${C.red}[Grid][${venue}] ${strategy.name} cancel error: ${e.message}${C.reset}`,
      );
    }
  }
}

/**
 * Place the fresh ladder for every live follower of this strategy on this
 * venue. Per-leg notional sizing (see safety model above). Records
 * venueOrderIds in `grid.openOrders` for later cancel/reconcile.
 */
async function placeGridLadder(strategy, venue, symbol, legs, grid, cfg, followers) {
  const nLegs = legs.length;
  // If maxGridNotionalUsd is 0, use follower capital as the cap (auto mode)
  // The actual cap is determined per-follower inside the loop
  const capMax = cfg.maxGridNotionalUsd > 0 ? cfg.maxGridNotionalUsd : 0;
  const perLegUsd =
    capMax > 0 ? Math.min(capMax / nLegs, cfg.qtyPerLevelUsd > 0 ? cfg.qtyPerLevelUsd : Infinity) : 0;

  const fols = followers.filter(
    (f) => String(f.exchangeAccount?.venue || '').toLowerCase() === venue
  );
  for (const f of fols) {
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;
    const logPfx = `[Grid][${venue}] follower=${f._id} `;

    const creditBal = Number((await UserCredit.findOne({ user: f.user }).lean())?.balance || 0);
    if (creditBal <= 0) {
      console.log(`${C.yellow}[Grid][${venue}] ${f._id} skip — no credit${C.reset}`);
      continue;
    }

    let ex;
    try {
      ex = getClient(venue, {
        apiKey: exAcc.apiKey,
        apiSecret: exAcc.apiSecret,
        apiPass: exAcc.apiPass,
      });
      await loadMarkets(ex);
      const mkt = ex.market(symbol);
      if (!mkt) continue;

      const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
      const availUSD = await fetchAvailableUSD(ex, venue);
      const isBybit = venue.includes('bybit');
      const buffer = isBybit ? 0.9 : 0.95;
      const walletCap = Math.min(Number(f.capitalUSD || 0), availUSD * buffer);
      if (!(walletCap > 0)) {
        console.log(`${C.yellow}${logPfx}skip — no wallet capital${C.reset}`);
        continue;
      }

      // Determine per-leg notional cap for this follower
      const followerCapMax = capMax > 0 ? capMax : (Number(f.capitalUSD) || 5000);
      const followerPerLegUsd = Math.min(
        followerCapMax / nLegs,
        cfg.qtyPerLevelUsd > 0 ? cfg.qtyPerLevelUsd : Infinity
      );

      if (!(followerPerLegUsd > 0)) {
        console.log(
          `${C.yellow}${logPfx}SKIP ladder — no notional cap (follower capital too low)${C.reset}`,
        );
        continue;
      }

      // Market sanity: never place a post-only leg that is already crossed.
      let lastPx = 0;
      try {
        lastPx = Number((await ex.fetchTicker(symbol))?.last || 0);
      } catch (_) {}
      if (!(lastPx > 0)) continue;

      // Track cumulative wallet margin needed across all legs for this follower
      let cumulativeNeedWallet = 0;

      const placedByLeg = new Map();
      for (const leg of legs) {
        if (leg.side === 'buy' && leg.price > lastPx * 1.005) continue;
        if (leg.side === 'sell' && leg.price < lastPx * 0.995) continue;

        const qtyRaw = followerPerLegUsd / leg.price;
        const pre = preCheckAndRound(mkt, leg.price, qtyRaw, leverage, ex);
        if (!pre.ok) continue;

        // Cumulative wallet check: skip leg if it would exceed wallet cap
        if (cumulativeNeedWallet + pre.needWalletUSD > walletCap + 1e-9) {
          console.log(
            `${C.yellow}${logPfx}skip leg ${leg.leg} — cumulative margin ${f2(cumulativeNeedWallet + pre.needWalletUSD)} would exceed wallet cap ${f2(walletCap)}${C.reset}`,
          );
          continue;
        }

        await setTradingMode(ex, venue, symbol, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        let ord;
        try {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbol,
            leg.side,
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        } catch (ePlace) {
          console.log(
            `${C.yellow}${logPfx}leg=${leg.leg} ${leg.side} @ ${f2(pre.pxRounded)} rejected: ${ePlace.message}${C.reset}`,
          );
          continue;
        }
        const orderId = String(ord?.id || ord?.orderId || '');
        if (!orderId) continue;

        // Update cumulative wallet after successful placement
        cumulativeNeedWallet += pre.needWalletUSD;

        const gridMeta = {
          leg: leg.leg,
          side: leg.side,
          base: grid.base,
          mode: grid.mode,
          venue,
          followerId: String(f._id),
          tpPrice: leg.tpPrice,
          slPrice: leg.slPrice || 0,
        };

        await Order.create({
          follower: f._id,
          strategy: strategy._id,
          signal: `grid-${Date.now()}-${leg.leg}`,
          symbol,
          side: leg.side,
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          leverage,
          initialMargin: pre.needWalletUSD,
          venueOrderId: orderId,
          status: 'submitted',
          tag: 'entry',
          meta: {
            tpOffsetPct: grid.tpFrac,
            tpRules: strategy.tp_rules || 'per_entry',
            grid: gridMeta,
          },
        });

        placedByLeg.set(leg.leg, orderId);
        // Detached fill handler with per-leg ATR TP/SL offsets.
        handleEntryFill({
          ex,
          venue,
          symbol,
          side: leg.side,
          orderId,
          pre,
          f,
          strategy,
          tp_rules: 'per_entry',
          credentials: {
            apiKey: exAcc.apiKey,
            apiSecret: exAcc.apiSecret,
            apiPass: exAcc.apiPass,
          },
          tpOffsetPct: grid.tpFrac,
          slOffsetPct: grid.slFrac,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
          logPfx,
          gridMeta,
          gridTpOffsetPct: grid.tpFrac,
          gridSlOffsetPct: grid.slFrac,
          _awaitFilled: awaitFilled,
          _cancelPendingEntriesOfSide: cancelPendingEntriesOfSide,
          _handlePerEntryTP: handlePerEntryTP,
          _placeImmediateReduceOnlyTpUnified,
          _placeImmediateReduceOnlySlUnified,
          _watchFillAndPlaceTp: watchFillAndPlaceTp,
          _logTradeEvent: logTradeEvent,
          _noteFill: noteFill,
          _maybeAdjustTpAfterN: maybeAdjustTpAfterN,
          _Order: Order,
        }).catch((eFill) => {
          if (DBG) console.log(`${C.dim}${logPfx}handleEntryFill: ${eFill.message}${C.reset}`);
        });
      }

      if (placedByLeg.size) {
        // Record what was actually placed: { leg: venueOrderId }
        grid.openOrders[String(f._id)] = Object.fromEntries(placedByLeg);
        console.log(
          `${C.green}[Grid][${venue}] ${strategy.name} laid ${placedByLeg.size}/${legs.length} legs for follower=${f._id} (per-leg ~$${f2(perLegUsd)})${C.reset}`,
        );
      } else {
        console.log(`${C.yellow}${logPfx}no leg placed (market crossed / min-size / capital)${C.reset}`);
      }
    } catch (e) {
      console.error(`${C.red}${logPfx}ladder error: ${e.message}${C.reset}`);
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

/**
 * Strategy ids that currently have at least one enabled + live follower.
 * Index-backed (Follower {enabled,live,strategy}) and cached for a few seconds
 * so the runner loop does not re-scan Follower on every ~5s tick. Empty set on
 * error (fail toward dry-run heartbeats, which route nothing).
 */
const LIVE_IDS_CACHE_MS = 10_000;
let _liveIdsCache = { at: 0, set: new Set() };
async function liveFollowerStrategyIdSet() {
  const now = Date.now();
  if (now - _liveIdsCache.at < LIVE_IDS_CACHE_MS) return _liveIdsCache.set;
  try {
    const ids = await Follower.find({ enabled: true, live: true }).distinct(
      'strategy',
    );
    _liveIdsCache = { at: now, set: new Set(ids.map((id) => String(id))) };
    return _liveIdsCache.set;
  } catch {
    return new Set();
  }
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
    // rebuildAllTpOnStartup is already called in index.js — skip duplicate here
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

      // Strategies with an enabled + live follower (routed for real). Every
      // other active strategy runs dry-run only and gets a liveness heartbeat
      // row so the dashboard can show it is running.
      const liveIds = await liveFollowerStrategyIdSet();

      // === V2 LEGACY ===
      const v2Nodes = await Strategy.find({
        source: 'node_cuanterus_v2',
        status: 'active',
      }).lean();

      for (const s of v2Nodes) {
        try {
          const hasLiveFollower = liveIds.has(String(s._id));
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

          // This engine keeps no state: it recomputes the cross from the last two
          // candles on every tick, so the same signal was routed again and again
          // while the candle was still forming. Route at most one trigger per
          // (bar, side); the marker lives in StrategyState.json.v2 so it also
          // survives a mid-bar restart.
          const barTs = Number(res?.barTs ?? res?.triggers?.[0]?.ts ?? 0);
          const dedupe = filterTriggersPerBar({
            triggers: res?.triggers,
            barTs,
            state: st?.json?.v2,
          });
          const triggersToRoute = dedupe.triggers;
          const isTriggering = triggersToRoute.length > 0;
          const entriesTriggeredNext = isTriggering
            ? entriesTriggered + 1
            : entriesTriggered;

          if (dedupe.skipped.length) {
            console.log(
              `${C.dim}[Runner][V2] ${s.name} suppressed ${
                dedupe.skipped.length
              } duplicate trigger(s) for bar ${
                barTs > 0 ? new Date(barTs).toISOString() : 'unknown'
              }${C.reset}`,
            );
          }

          await StrategyState.updateOne(
            { strategyId: s._id },
            {
              $set: {
                json: { ...(st?.json || {}), lastPrice, v2: dedupe.state },
                lastHeartbeat: new Date(),
                entriesChecked,
                entriesTriggered: entriesTriggeredNext,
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
          const color = isTriggering ? C.green : C.cyan;
          const tag = isTriggering ? 'TRIGGER' : 'heartbeat';
          const pricePart = Number.isFinite(lastPrice)
            ? ` • last price: ${f2(lastPrice)}`
            : '';

          console.log(
            `${color}[Runner][V2] ${s.name} ${sym} ${tf} — ${tag} @ ${nowIso} — ` +
              `checked: ${entriesChecked}, triggered: ${entriesTriggeredNext}${pricePart}${C.reset}`,
          );

          if (isTriggering) {
            const tvSymbol =
              res.tvSymbol || s?.config?.symbol || 'BTCUSDT';
            const liveFollowers = await liveFollowerCount(s._id);
            await routeTriggersToFollowers(
              s,
              tvSymbol,
              lastPrice,
              triggersToRoute,
            );
            // Signal log: the decision is recorded whether or not a live
            // follower executed it (see src/services/signalLog.js).
            await recordSignals(
              s,
              triggerSignalRows(triggersToRoute, {
                price: lastPrice,
                symbol: tvSymbol,
                timeframe: tf === '—' ? undefined : tf,
                barTs,
                label: 'EMA cross',
              }),
              { mode: liveFollowers > 0 ? 'live' : 'signal-only' },
            );
          } else if (
            !hasLiveFollower &&
            heartbeatDue(st?.json?.signalHeartbeatAt)
          ) {
            // Dry-run liveness: nothing was triggered and no live follower is
            // attached, so nothing routes. Record a heartbeat row anyway so the
            // strategy detail page shows the engine is running (no orders).
            await recordSignals(
              s,
              [
                heartbeatSignalRow({
                  source: s.source,
                  price: lastPrice,
                  symbol: sym === '—' ? undefined : sym,
                  timeframe: tf === '—' ? undefined : tf,
                  barTs,
                  detail: `engine scanning · ${sym} ${tf} · no trigger this bar`,
                  meta: { engine: 'v2', price: lastPrice, barTs, entriesChecked },
                }),
              ],
              { mode: 'signal-only' },
            );
            await StrategyState.updateOne(
              { strategyId: s._id },
              { $set: { 'json.signalHeartbeatAt': Date.now() } },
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
                // Signal log (live: the V3 path only runs with live followers)
                await recordSignals(
                  s,
                  triggerSignalRows(triggers, {
                    price: ctx.bar.close,
                    symbol: rawSym,
                    timeframe: s?.timeframe,
                    venue,
                    barTs: ctx.bar.time,
                    label: 'Pine open',
                  }),
                  { mode: 'live' }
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
            `${C.red}[Runner][V3] ${s.name} error: ${e.message}${C.reset}`,
          );
          if (DBG) console.error(e);
        }
      }

      // === GRID ATR: cuanterus_grid_atr — volatility-scaled multi-leg ladder ===
      const gridNodes = await Strategy.find({
        source: GRID_SOURCE,
        status: 'active',
      }).lean();

      for (const s of gridNodes) {
        try {
          const followers = await Follower.find({
            strategy: s._id,
            enabled: true,
            live: true,
          })
            .populate('exchangeAccount')
            .lean();

          if (!followers.length) {
            // Nothing to route — keep a signal-only decision stream instead so
            // the strategy stays visible in the UI before it trades for real.
            if (gridPreviewDue(s._id)) {
              try {
                const previewState = await StrategyState.findOne({
                  strategyId: s._id,
                }).lean();
                await runGridSignalPreview(s, previewState);
              } catch (ePrev) {
                console.error(
                  `${C.red}[Runner][GRID-preview] ${s.name} error: ${ePrev.message}${C.reset}`,
                );
              }
            }
            if (DBG)
              console.log(
                `${C.dim}[Runner][GRID] ${s.name} no live followers — signal-only preview${C.reset}`,
              );
            continue;
          }

          const activeVenues = [
            ...new Set(
              followers
                .map((f) => f.exchangeAccount?.venue?.toLowerCase())
                .filter((v) => v && VENUE_REFS[v]),
            ),
          ];
          if (!activeVenues.length) continue;

          const st = await StrategyState.findOne({ strategyId: s._id }).lean();
          const baseJson = st?.json || {};
          const cfg = normalizeGridCfg(s.config);

          for (const venue of activeVenues) {
            try {
              const ref = VENUE_REFS[venue];
              await loadMarkets(ref);
              const rawSym =
                s.config?.symbol || s.config?.tvSymbol || 'BTCUSDT';
              const symbol = resolveMarketSymbol(ref, venue, rawSym);

              const ctx = await getGridAtrContext(ref, venue, symbol, cfg);
              const logPfx = `[Runner][GRID][${venue}] ${s.name} `;

              // Previous venue grid state (also the cancel source for lay)
              const prevGrid = normalizeGridState(
                baseJson.venues?.[venue]?.grid,
              );

              const { state: grid, lay, events } = gridStep(
                prevGrid,
                ctx,
                cfg,
              );

              // Reconcile CURRENT-base leg statuses from Order docs
              if (grid.active && grid.levels.length) {
                await reconcileGridLegs(s, venue, grid);
              }

              if (lay) {
                // Cancel stale pending entries of the previous base first.
                await cancelGridOpenEntries(
                  s,
                  venue,
                  prevGrid.openOrders,
                  followers,
                );
                // Filled legs of the old base keep their open TP/SL; note it.
                const oldFilled = prevGrid.levels?.filter(
                  (l) =>
                    ['filled', 'tp_filled', 'sl_filled'].includes(l.status),
                ).length || 0;
                await placeGridLadder(
                  s,
                  venue,
                  symbol,
                  lay,
                  grid,
                  cfg,
                  followers,
                );
                const ev = events.find(
                  (e) => e.type === 'lay' || e.type === 'recenter',
                );
                console.log(
                  `${ev?.type === 'recenter' ? C.yellow : C.green}${logPfx}${ev?.type.toUpperCase()} base=${f2(grid.base)} atr%=${(
                    grid.atrFrac * 100
                  ).toFixed(3)} legs=${lay.length}${
                    oldFilled ? ` (old base: ${oldFilled} filled leg(s) keep TP/SL)` : ''
                  }${C.reset}`,
                );
                // Signal log: the ladder that was actually routed.
                await recordSignals(
                  s,
                  gridEventSignalRows(
                    events.filter(
                      (e) => e.type === 'lay' || e.type === 'recenter',
                    ),
                    {
                      cfg,
                      ctx,
                      source: GRID_SOURCE,
                      symbol,
                      timeframe: cfg.atrTf,
                      venue,
                    },
                  ),
                  { mode: 'live' },
                );
              }

              // Fail-safe: when the daily recenter budget is exhausted, the
              // old base's pending entries must not keep filling — cancel
              // them so the grid self-closes and stays closed until the UTC
              // day rolls over. Self-limiting: already-canceled entry docs
              // are excluded by the query below, so repeated ticks are no-ops.
              const budgetSkip = events.find(
                (e) => e.type === 'skip' && e.reason === 'max_recenters',
              );
              if (budgetSkip) {
                const openCount = Object.values(grid.openOrders || {}).reduce(
                  (n, m) => n + (m ? Object.keys(m).length : 0),
                  0,
                );
                if (openCount > 0) {
                  console.log(
                    `${C.red}[Runner][GRID][${venue}] ${s.name} daily recenter budget exhausted — canceling ${openCount} pending leg order(s); grid closes until UTC day rollover${C.reset}`,
                  );
                  await cancelGridOpenEntries(s, venue, grid.openOrders, followers);
                  if (
                    !(await skipAlreadyRecorded(
                      s._id,
                      'max_recenters',
                      ctx.barTs,
                    ))
                  ) {
                    await recordSignals(
                      s,
                      gridEventSignalRows([budgetSkip], {
                        cfg,
                        ctx,
                        source: GRID_SOURCE,
                        symbol,
                        timeframe: cfg.atrTf,
                        venue,
                      }),
                      { mode: 'live' },
                    );
                  }
                }
              }

              for (const ev of events) {
                if (ev.type === 'close') {
                  console.log(
                    `${C.green}${logPfx}CLOSED all legs resolved (base=${f2(ev.base)})${C.reset}`,
                  );
                  await recordSignals(
                    s,
                    gridEventSignalRows([ev], {
                      cfg,
                      ctx,
                      source: GRID_SOURCE,
                      symbol,
                      timeframe: cfg.atrTf,
                      venue,
                    }),
                    { mode: 'live' },
                  );
                } else if (ev.type === 'skip') {
                  if (DBG)
                    console.log(
                      `${C.dim}${logPfx}skip: ${ev.reason}${ev.want ? ` (want ${ev.want})` : ''}${C.reset}`,
                    );
                }
              }

              await StrategyState.updateOne(
                { strategyId: s._id },
                {
                  $set: {
                    [`json.venues.${venue}.grid`]: grid,
                    lastHeartbeat: new Date(),
                  },
                },
                { upsert: true },
              );

              if (!lay && DBG) {
                console.log(
                  `${C.dim}${logPfx}tick close=${f2(ctx.close)} atr=${f6(ctx.atr)} active=${grid.active}${C.reset}`,
                );
              }
            } catch (eVenue) {
              console.error(
                `${C.red}[Runner][GRID][${venue}] ${s.name} error: ${eVenue.message}${C.reset}`,
              );
              if (DBG) console.error(eVenue);
            }
          }
        } catch (e) {
          console.error(
            `${C.red}[Runner][GRID] ${s.name} error: ${e.message}${C.reset}`,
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
