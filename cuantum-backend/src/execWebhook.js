// src/execWebhook.js
import express from 'express';
import ccxt from 'ccxt';

import {
  Strategy,
  StrategyState,
  Follower,
  Order,
  UserCredit,
  FollowerFill,
} from './models.js';

import { awaitFilled } from './services/awaitFill.js';
import { watchTpFillAndFinalize } from './services/watchTpFillAndFinalize.js';

import { routeTriggersToFollowers } from './runner.js';
import cuanterusRunner from './sources/cuanterusV2.js';

import {
  getClient,
  loadMarkets,
  resolveMarketSymbol,
  fetchAvailableUSD,
  setTradingMode,
  preCheckAndRound,
  placeLimitUnified,
  placeImmediateReduceOnlyTpUnified, // returns created TP order or null
  placeImmediateReduceOnlySlUnified,
  placeLimitUnifiedTPincluded,
  loadMarketsSafe,
  calcTpPrice,
  waitForPosition
} from './adapters/ccxtUnified.js';
import { executeSpotBuy, executeSpotSell } from './execWebhookSpot.js';
import { logTradeEvent } from './services/tradeLogger.js';

const router = express.Router();
const binanceRef = new ccxt.binanceusdm({ enableRateLimit: true });

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  red: '\x1b[31m',
};

const f2 = (n) => (Number(n) || 0).toFixed(2);
const f6 = (n) => (Number(n) || 0).toFixed(6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// =====================================================
// Common helpers
// =====================================================

async function loadStrategyAndCheckSecret({ secret, strategyId, strategyName }) {
  if (!secret) throw new Error('Missing secret');

  const q = strategyId
    ? { _id: strategyId, status: 'active' }
    : { name: strategyName, status: 'active' };

  const strategy = await Strategy.findOne(q).lean();
  if (!strategy) throw new Error('Strategy not found or inactive');
  if (!strategy.secret || strategy.secret !== secret) {
    throw new Error('Invalid secret');
  }
  return strategy;
}

function mapToBinanceSymbol(sym) {
  const clean = String(sym || '').replace(/[:/]/g, '').toUpperCase();
  if (clean.endsWith('USDT')) {
    const base = clean.slice(0, -4);
    return `${base}/USDT:USDT`;
  }
  return 'BTC/USDT:USDT';
}

function getStrategyLogContext(strategy, payload = {}) {
  const pair = String(
    payload?.symbol ||
      strategy?.symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT',
  ).trim();
  const tfRaw =
    payload?.timeframe ||
    strategy?.timeframe ||
    strategy?.config?.timeframe ||
    strategy?.config?.tf ||
    strategy?.config?.interval;
  const timeframe = tfRaw ? String(tfRaw).trim().toUpperCase() : 'N/A';
  return `strategy="${strategy?.name || 'unknown'}" pair=${pair} tf=${timeframe}`;
}

function normalizeTpRule(value, fallback = 'per_entry') {
  const raw = String(value || fallback || 'per_entry')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (raw === '3_level_tp' || raw === '3level_tp') return '3level_tp';
  if (raw === '5_level_tp' || raw === '5level_tp') return '5level_tp';
  if (raw === 'tp_ob') return 'tp_ob';
  if (raw === 'aggregated') return 'aggregated';
  if (raw === 'per_entry') return 'per_entry';
  return String(fallback || 'per_entry')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/**
 * CUANTERUS-style reference using Binance OHLC:
 * ATR4H_percent = (ATR20(4H)/close * 100)/6
 * limit_entry_buy  = prev5mClose * (1 - ATR4H_percent/100)
 * limit_entry_sell = prev5mClose * (1 + ATR4H_percent/100)
 */
async function getPineEntryLevelsFromBinance(tvSymbolLike) {
  // Ensure markets loaded (cached)
  await loadMarkets(binanceRef);
  
  const binanceSymbol = mapToBinanceSymbol(tvSymbolLike);

  // 4H candles for ATR
  const o4 = await binanceRef.fetchOHLCV(binanceSymbol, '4h', undefined, 21);
  if (!o4 || o4.length < 21) throw new Error('not-enough-4h-candles (binance 4h)');

  let trSum = 0;
  for (let i = 1; i < o4.length; i++) {
    const [, , hi, lo] = o4[i];
    const prevClose = o4[i - 1][4];
    const tr = Math.max(hi - lo, Math.abs(hi - prevClose), Math.abs(lo - prevClose));
    trSum += tr;
  }
  const atr20 = trSum / 20;
  const last4hClose = o4[o4.length - 1][4];
  const ATR4H_percent = ((atr20 / last4hClose) * 100) / 6;

  // previous closed 1m
  const o1 = await binanceRef.fetchOHLCV(binanceSymbol, '1m', undefined, 3);
  if (!o1 || o1.length < 2) throw new Error('not-enough-1m-candles (binance 1m)');
  const prev = o1[o1.length - 2];
  const prev1mClose = prev[4];

  const limit_entry_buy = prev1mClose * (1 - ATR4H_percent / 100);
  const limit_entry_sell = prev1mClose * (1 + ATR4H_percent / 100);

  return {
    ATR4H_percent,
    last4hClose,
    prev1mClose,
    limit_entry_buy,
    limit_entry_sell,
  };
}

function readFiniteNumber(...values) {
  for (const v of values) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return NaN;
}

function resolveTp3VolModeAuto(source, fallback = 'LV') {
  const src = source || {};
  const modeRaw = String(
    src.tp3VolMode ??
      src.tp3_vol_mode ??
      src.volMode ??
      src.vol_mode ??
      src.gtrVolMode ??
      src.gtr_vol_mode ??
      src.volatilityMode ??
      src.regime ??
      '',
  ).toUpperCase();

  if (modeRaw === 'HV' || modeRaw === 'LV') return modeRaw;

  const slFib = readFiniteNumber(
    src.slFibLevel,
    src.slFib,
    src.sl_fib,
    src.stopLossFib,
    src.gtrSlFib,
    src.phaseASlFib,
  );
  if (Number.isFinite(slFib)) {
    const dHv = Math.abs(slFib - 1.2);
    const dLv = Math.abs(slFib - 1.13);
    return dHv <= dLv ? 'HV' : 'LV';
  }

  const tp1Fib = readFiniteNumber(
    src.tp1FibLevel,
    src.tp1Fib,
    src.tp1_fib,
    src.gtrTp1Fib,
    src.phaseATp1Fib,
  );
  if (Number.isFinite(tp1Fib)) {
    const dHv = Math.abs(tp1Fib - 0.294);
    const dLv = Math.abs(tp1Fib - 0.364);
    return dHv <= dLv ? 'HV' : 'LV';
  }

  return String(fallback || 'LV').toUpperCase() === 'HV' ? 'HV' : 'LV';
}

function resolveTpPlanFibLevels(source, volMode) {
  const mode = volMode === 'HV' ? 'HV' : 'LV';
  const slFib = readFiniteNumber(
    source?.slFibLevel,
    source?.slFib,
    source?.sl_fib,
    source?.stopLossFib,
    source?.gtrSlFib,
    source?.phaseASlFib,
  );
  const tp1Fib = readFiniteNumber(
    source?.tp1FibLevel,
    source?.tp1Fib,
    source?.tp1_fib,
    source?.gtrTp1Fib,
    source?.phaseATp1Fib,
  );
  return {
    slFibLevel: Number.isFinite(slFib) ? slFib : mode === 'HV' ? 1.2 : 1.13,
    tp1FibLevel: Number.isFinite(tp1Fib) ? tp1Fib : mode === 'HV' ? 0.294 : 0.364,
  };
}

function normalizePercentValue(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  if (n >= 1) return n / 100;
  return n;
}

function normalizePrice(ex, symbol, px) {
  const n = Number(px);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  try {
    return Number(ex.priceToPrecision(symbol, n));
  } catch {
    return n;
  }
}

function resolveTpObPlan({
  side,
  fillEntryPrice,
  fillQty,
  tpOffsetPct,
  slOffsetPct,
  orderMeta,
  ex,
  symbol,
}) {
  const m = orderMeta || {};
  const sideL = String(side || '').toLowerCase() === 'sell' ? 'sell' : 'buy';
  const entryRefRaw = readFiniteNumber(
    m.entryRef,
    m.entryPriceRef,
    m.entryPrice,
    m.obEntry,
    fillEntryPrice,
  );
  const obTop = readFiniteNumber(m.obTop, m.ob_top);
  const obBot = readFiniteNumber(m.obBot, m.ob_bot);
  const atr = readFiniteNumber(m.atr, m.atrValue, m.atr_val);
  const slBuffer = readFiniteNumber(m.slBuffer, m.sl_buffer, 0.5);
  const rrMin = readFiniteNumber(m.rr, m.i_rr, 1.0);
  const fallbackTpOffset = normalizePercentValue(
    readFiniteNumber(m.tpOffsetPct, m.tp_offset_pct, tpOffsetPct, 0.002),
    0.002,
  );
  const fallbackSlOffset = normalizePercentValue(
    readFiniteNumber(m.slOffsetPct, m.sl_offset_pct, slOffsetPct, 0.002),
    0.002,
  );
  let entryRef = Number(entryRefRaw);
  if (!(entryRef > 0)) entryRef = Number(fillEntryPrice);

  let slRaw = NaN;
  if (sideL === 'buy' && Number.isFinite(obBot) && Number.isFinite(atr)) {
    slRaw = obBot - atr * slBuffer;
  } else if (sideL === 'sell' && Number.isFinite(obTop) && Number.isFinite(atr)) {
    slRaw = obTop + atr * slBuffer;
  }
  if (!(slRaw > 0)) {
    slRaw =
      sideL === 'buy'
        ? entryRef * (1 - fallbackSlOffset)
        : entryRef * (1 + fallbackSlOffset);
  }

  let risk = sideL === 'buy' ? entryRef - slRaw : slRaw - entryRef;
  if (!(risk > 0)) {
    risk = entryRef * fallbackSlOffset;
    slRaw = sideL === 'buy' ? entryRef - risk : entryRef + risk;
  }

  let structTp = readFiniteNumber(
    m.structureTp,
    m.structureTP,
    sideL === 'buy' ? m.lastHigh : m.lastLow,
  );
  if (sideL === 'buy' && !(structTp > entryRef)) structTp = NaN;
  if (sideL === 'sell' && !(structTp < entryRef)) structTp = NaN;

  const structRr =
    Number.isFinite(structTp) && risk > 0
      ? sideL === 'buy'
        ? (structTp - entryRef) / risk
        : (entryRef - structTp) / risk
      : 0;

  const finalTpRaw =
    Number.isFinite(structTp) && structRr >= rrMin
      ? structTp
      : sideL === 'buy'
        ? entryRef + risk * rrMin
        : entryRef - risk * rrMin;

  const usePartialRaw = m.usePartial ?? m.partialTp ?? true;
  const usePartial =
    usePartialRaw === false ||
    String(usePartialRaw).toLowerCase() === 'false' ||
    Number(usePartialRaw) === 0
      ? false
      : true;
  const partialPctRaw = readFiniteNumber(m.partialPct, m.partial_pct, 50);
  const partialPct =
    partialPctRaw > 0 && partialPctRaw <= 1 ? partialPctRaw * 100 : partialPctRaw;
  const normalizedPartialPct = Math.max(1, Math.min(99, partialPct || 50));

  const totalQty = Number(fillQty);
  const tpLegs = [];
  if (usePartial) {
    const qty1 = Number((totalQty * normalizedPartialPct) / 100);
    const qty2 = totalQty - qty1;
    if (qty1 > 0) {
      const tp1Raw = sideL === 'buy' ? entryRef + risk : entryRef - risk;
      tpLegs.push({
        qty: qty1,
        price: normalizePrice(ex, symbol, tp1Raw),
        phase: 1,
        phaseCount: 2,
      });
    }
    if (qty2 > 0) {
      tpLegs.push({
        qty: qty2,
        price: normalizePrice(ex, symbol, finalTpRaw),
        phase: 2,
        phaseCount: 2,
      });
    }
  } else {
    tpLegs.push({
      qty: totalQty,
      price: normalizePrice(ex, symbol, finalTpRaw),
      phase: 1,
      phaseCount: 1,
    });
  }

  const finalSl = normalizePrice(ex, symbol, slRaw);
  const slOffsetDerived =
    Number(fillEntryPrice) > 0
      ? Math.abs(Number(fillEntryPrice) - Number(finalSl)) / Number(fillEntryPrice)
      : fallbackSlOffset;

  return {
    tpLegs: tpLegs.filter((x) => x.qty > 0 && Number.isFinite(x.price)),
    slPrice: finalSl,
    slOffsetPct: slOffsetDerived,
    entryRef,
    risk,
    fallbackTpOffset,
    rrMin,
    usePartial,
  };
}

/** Cancel all non-reduceOnly open orders of `side` for all followers of a strategy */
async function cancelSideForStrategyFollowers(strategy, side) {
  const sideL = String(side).toLowerCase();

  const followers = await Follower.find({
    strategy: strategy._id,
    enabled: true,
    live: true,
  }).populate('exchangeAccount').lean();

  for (const f of followers) {
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;
    const venue = (exAcc.venue || '').toLowerCase();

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
      const oo = await ex.fetchOpenOrders(symbol);

for (const o of oo || []) {
    const s = String(o.side || '').toLowerCase();
    if (s !== sideL) continue;

    const reduceOnly =
      o.reduceOnly === true ||
      o.info?.reduceOnly === true ||
      String(o.info?.reduceOnly).toLowerCase() === 'true' ||
      o.info?.tradeSide === 'close';

    // [NEW] Extra protection: Check if this is a known TP order in DB
    // This handles cases where exchange info is ambiguous (e.g. OKX sometimes hides reduceOnly)
    let isKnownTp = false;
    if (!reduceOnly) {
       const known = await Order.findOne({ venueOrderId: String(o.id) }).select('tag meta').lean();
       if (known && (known.tag === 'tp' || known.meta?.tpOffsetPct)) {
          isKnownTp = true;
       }
    }

    if (reduceOnly || isKnownTp) {
        // console.log(`${C.dim}[TV/cancel_${sideL}] skipping TP/reduceOnly order ${o.id}${C.reset}`);
        continue;
    }

    const st = String(o.status || 'open').toLowerCase();
    if (/(closed|canceled|cancelled|rejected|expired)/i.test(st)) continue;

        try {
          await ex.cancelOrder(o.id, symbol);
          console.log(
            `${C.yellow}[TV/cancel_${sideL}] follower=${f._id} venue=${venue} symbol=${symbol} order=${o.id} canceled${C.reset}`,
          );
        } catch (e) {
          console.log(
            `${C.red}[TV/cancel_${sideL}] follower=${f._id} venue=${venue} symbol=${symbol} cancel failed: ${e.message}${C.reset}`,
          );
        }
      }
    } catch (e) {
      console.log(
        `${C.red}[TV/cancel_${sideL}] follower=${f._id} venue=${venue} error: ${e.message}${C.reset}`,
      );
    }
  }
}

/**
 * Force close positions and cancel orders for a strategy (Side-Specific)
 * @param {Object} strategy 
 * @param {string} targetSide 'long' or 'short'
 */
async function cutLossForStrategySide(strategy, targetSide) {
  const followers = await Follower.find({
    strategy: strategy._id,
    enabled: true,
    live: true,
  }).populate('exchangeAccount').lean();

  const tvSymbol = strategy.config?.symbol || strategy.config?.tvSymbol || 'BTCUSDT';
  let closedCount = 0;
  let canceledCount = 0;
  const targetSideL = String(targetSide).toLowerCase(); // 'long' or 'short'

  for (const f of followers) {
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;
    const venue = (exAcc.venue || '').toLowerCase();
    const logPfx = `[CutLoss${targetSideL === 'long' ? 'L' : 'S'}][${venue}] follower=${f._id} `;
    const normSym = (s) => String(s || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();

    try {
      const ex = getClient(venue, {
        apiKey: exAcc.apiKey,
        apiSecret: exAcc.apiSecret,
        apiPass: exAcc.apiPass,
      });
      await loadMarkets(ex);

      const baseSym = f.symbolOverride || tvSymbol;
      const symbol = resolveMarketSymbol(ex, venue, baseSym);
      const isHedge = true;

      // 1. Cancel Orders (Side-Specific)
      try {
        const oo = await ex.fetchOpenOrders(symbol);
        if (oo && oo.length > 0) {
            for (const o of oo) {
                let shouldCancel = false;

                if (isHedge) {
                    // --- HEDGE MODE ---
                    if (venue.includes('binance')) {
                        const pSide = String(o.info?.positionSide || '').toUpperCase();
                        if (targetSideL === 'long' && pSide === 'LONG') shouldCancel = true;
                        if (targetSideL === 'short' && pSide === 'SHORT') shouldCancel = true;
                    } 
                    else if (venue.includes('bybit')) {
                        const idx = Number(o.info?.positionIdx);
                        // 1 = Buy Side (Long), 2 = Sell Side (Short)
                        if (targetSideL === 'long' && idx === 1) shouldCancel = true;
                        if (targetSideL === 'short' && idx === 2) shouldCancel = true;
                    }
                    else if (venue === 'okx') {
                         const posSide = String(o.info?.posSide || '').toLowerCase();
                         if (targetSideL === 'long' && posSide === 'long') shouldCancel = true;
                         if (targetSideL === 'short' && posSide === 'short') shouldCancel = true;
                    }
                    else if (venue === 'bitget') {
                         // Bitget hedge mode usually uses implicit sides, but if we can detect it:
                         const posSide = String(o.info?.posSide || o.info?.positionSide || '').toLowerCase();
                         if (posSide) {
                             if (targetSideL === 'long' && posSide === 'long') shouldCancel = true;
                             if (targetSideL === 'short' && posSide === 'short') shouldCancel = true;
                         } else {
                             // Fallback: cancel all if ambiguous
                             shouldCancel = true;
                         }
                    }
                    else {
                        // Fallback for other hedge exchanges (cancel all to be safe?)
                         shouldCancel = true; 
                    }
                } else {
                    // --- ONE-WAY MODE ---
                    // In One-Way, Buys and Sells are shared. 
                    // To "Cut Loss", we must stop Entries and Exits for that symbol.
                    // effectively canceling all is the safest bet to ensure neutrality.
                    shouldCancel = true;
                }

                if (shouldCancel) {
                    try {
                        await ex.cancelOrder(o.id, symbol);
                        canceledCount++;
                    } catch(e) {
                        console.error(`${logPfx}Failed to cancel order ${o.id}: ${e.message}`);
                    }
                }
            }
        }
      } catch (e) {
         console.error(`${logPfx}fetchOpenOrders failed: ${e.message}`);
      }

      try {
        try {
          await setTradingMode(ex, venue, symbol, {
            leverage: Number(f.leverage || 1),
            marginMode: f.marginMode || 'isolated',
            hedgeMode: true,
          });
        } catch (e) {
          console.log(`${logPfx}setTradingMode skipped: ${e.message}`);
        }
        const params =
          venue === 'bitget'
            ? { productType: 'USDT-FUTURES', marginCoin: 'USDT' }
            : undefined;
        let positions = [];
        try {
          positions = await ex.fetchPositions([symbol], params);
        } catch (e) {
          try {
            positions = await ex.fetchPositions(undefined, params);
          } catch (e2) {
            positions = [];
          }
        }

        const targetKey = normSym(symbol);
        const matchSym = (p) => {
          const s1 = normSym(p.symbol);
          const s2 = normSym(p.info?.symbol || p.info?.instId || '');
          return s1.includes(targetKey) || s2.includes(targetKey) || targetKey.includes(s1) || targetKey.includes(s2);
        };

        const getSide = (p, rawContracts) => {
          const raw = String(p.side || p.info?.holdSide || p.info?.posSide || p.info?.positionSide || p.info?.side || '').toLowerCase();
          if (raw === 'long' || raw === 'short') return raw;
          if (raw === 'buy') return 'long';
          if (raw === 'sell') return 'short';
          if (rawContracts > 0) return 'long';
          if (rawContracts < 0) return 'short';
          return '';
        };

        const candidates = positions.filter(matchSym);
        const pool = candidates.length ? candidates : positions;
        let pos;
        for (const p of pool) {
          const rawContracts = Number(p.contracts || p.positionAmt || p.info?.size || p.info?.total || p.info?.available || 0);
          const pSide = getSide(p, rawContracts);
          if (pSide === targetSideL && Math.abs(rawContracts) > 0) {
            pos = p;
            break;
          }
        }
        if (!pos) {
          console.log(`${logPfx}No matching ${targetSideL} position found, skip close`);
        }
        
        if (pos) {
            const rawContracts = Number(pos.contracts || pos.positionAmt || pos.info?.size || pos.info?.total || pos.info?.available || 0);
            let pSide = getSide(pos, rawContracts);
            const contracts = Math.abs(rawContracts);
            const entryPrice = Number(
              pos.entryPrice ||
                pos.info?.avgEntryPrice ||
                pos.info?.averagePrice ||
                pos.info?.avgPx ||
                pos.info?.avgPrice ||
                pos.info?.entryPrice ||
                pos.info?.openPrice ||
                0,
            );

            const closeSide = pSide === 'long' ? 'sell' : 'buy';
            const markPriceFallback = Number(
              pos.markPrice ||
                pos.info?.markPrice ||
                pos.info?.markPx ||
                pos.info?.mark_price ||
                0,
            );

            const fetchCloseFill = async (orderId, fallbackQty) => {
              let filledPrice = 0;
              let filledQty = 0;
              try {
                const ord = await ex.fetchOrder(orderId, symbol);
                filledPrice = Number(ord?.average || ord?.price || 0);
                filledQty = Number(ord?.filled || ord?.amount || 0);
              } catch (_) {}
              if (!(filledQty > 0)) filledQty = fallbackQty;
              if (!(filledPrice > 0) && markPriceFallback > 0) {
                filledPrice = markPriceFallback;
              }
              if (venue === 'okx' && filledQty > 0) {
                try {
                  const m = ex.market(symbol);
                  const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
                  if (ctVal > 0) {
                    const looksContract = Number.isInteger(filledQty) || filledQty >= 1;
                    if (looksContract) filledQty = filledQty * ctVal;
                  }
                } catch (_) {}
              }
              return { filledPrice, filledQty };
            };

            const buildCutLossOrder = async (orderId, reduceOnlyFlag) => {
              const { filledPrice, filledQty } = await fetchCloseFill(orderId, contracts);
              const pnl =
                entryPrice > 0 && filledPrice > 0 && filledQty > 0
                  ? pSide === 'long'
                    ? (filledPrice - entryPrice) * filledQty
                    : (entryPrice - filledPrice) * filledQty
                  : null;
              return {
                follower: f._id,
                signal: `cutloss-${targetSideL}-${Date.now()}`,
                symbol: symbol,
                side: closeSide,
                type: 'market',
                qty: contracts,
                price: 0,
                reduceOnly: reduceOnlyFlag,
                leverage: f.leverage || 1,
                venueOrderId: orderId,
                status: 'closed',
                tag: 'cut_loss',
                ...(filledPrice > 0 ? { filledPrice } : {}),
                ...(filledQty > 0 ? { filledQty } : {}),
                ...(pnl != null ? { realizedPnl: pnl } : {}),
                ...(entryPrice > 0
                  ? { meta: { entryPrice, exitPrice: filledPrice || markPriceFallback || 0 } }
                  : {}),
              };
            };
            
            // Only close if position side matches target side
            // Note: CCXT 'side' is usually 'long' or 'short' for positions
            if (pSide === targetSideL && contracts > 0) {
                
                const params = {};
                
                if (venue.includes('binance')) {
                   params.positionSide = pSide === 'long' ? 'LONG' : 'SHORT';
                   params.reduceOnly = true;
                }
                if (venue.includes('bybit')) {
                   params.reduceOnly = true;
                   if (isHedge) {
                      params.positionIdx = pSide === 'long' ? '1' : '2';
                   } else {
                      params.positionIdx = '0';
                   }
                }
                if (venue === 'okx') {
                    const tdMode = (f.marginMode || 'cross').toLowerCase() === 'isolated' ? 'isolated' : 'cross';
                    const symbolToSend = ex.markets?.[symbol]?.id ? ex.markets[symbol].id : symbol;
                    const attempts = [];
                    if (isHedge) {
                        attempts.push({ tdMode, posSide: pSide });
                        attempts.push({ tdMode, posSide: pSide, reduceOnly: true });
                    } else {
                        attempts.push({ tdMode, reduceOnly: true });
                        attempts.push({ tdMode, posSide: 'net', reduceOnly: true });
                    }
                    attempts.push({ tdMode });
                    let closeOrd;
                    let lastErr;
                    for (const pTry of attempts) {
                        try {
                            closeOrd = await ex.createOrder(symbolToSend, 'market', closeSide, contracts, undefined, pTry);
                            lastErr = null;
                            break;
                        } catch (e) {
                            lastErr = e;
                        }
                    }
                    if (lastErr) {
                        throw lastErr;
                    }
                    const venueOrderId = String(closeOrd.id || closeOrd.orderId || '');

                    try {
                        const payload = await buildCutLossOrder(venueOrderId, false);
                        await Order.create(payload);

                        await logTradeEvent({
                            strategyId: strategy._id,
                            followerId: f._id,
                            venue,
                            symbol: symbol,
                            event: 'cut_loss_submitted',
                            side: closeSide,
                            qty: contracts,
                            price: 0,
                            orderId: venueOrderId,
                            logPfx,
                        });
                    } catch (err) {
                        console.error(`${logPfx}Failed to log cut-loss order: ${err.message}`);
                    }

                    console.log(`${C.green}${logPfx}Position closed${C.reset}`);
                    closedCount++;
                    continue;
                }
                if (venue === 'bitget') {
                    const tdMode = (f.marginMode || 'cross').toLowerCase() === 'isolated' ? 'isolated' : 'cross';
                    const baseParams = { tdMode, productType: 'USDT-FUTURES', marginCoin: 'USDT' };
                    const rawPosMode = String(
                        pos?.info?.posMode ||
                        pos?.info?.positionMode ||
                        pos?.info?.posMode ||
                        pos?.info?.posSide ||
                        ''
                      ).toLowerCase();
                    const isHedgeMode =
                      rawPosMode.includes('hedge') ||
                      rawPosMode.includes('dual');
                    const useHedgeParams = isHedgeMode && isHedge;
                    const bitgetAttempts = [];
                    let closeOrd;
                    let flashClosed = false;
                    try {
                        if (typeof ex.privateMixPostV2MixOrderClosePositions === 'function') {
                            const mkt = ex.market(symbol);
                            const rawId = String(mkt?.info?.symbol || mkt?.id || symbol);
                            const flashSymbol = rawId.includes('_') ? rawId.split('_')[0] : rawId;
                            const flashResp = await ex.privateMixPostV2MixOrderClosePositions({
                                symbol: flashSymbol,
                                productType: 'USDT-FUTURES',
                                holdSide: pSide,
                            });
                            if (flashResp?.code === '00000' || flashResp?.data != null) {
                                closeOrd = { id: flashResp?.data?.orderId || '', info: flashResp };
                                console.log(`${logPfx}Bitget close success (flash close)`);
                                flashClosed = true;
                            }
                        }
                    } catch (e) {}
                    if (flashClosed) {
                        const venueOrderId = String(closeOrd?.id || closeOrd?.orderId || '');
                        try {
                            const payload = await buildCutLossOrder(venueOrderId, !!params.reduceOnly);
                            await Order.create(payload);

                            await logTradeEvent({
                                strategyId: strategy._id,
                                followerId: f._id,
                                venue,
                                symbol: symbol,
                                event: 'cut_loss_submitted',
                                side: closeSide,
                                qty: contracts,
                                price: 0,
                                orderId: venueOrderId,
                                logPfx,
                            });
                        } catch (_) {}
                        console.log(`${C.green}${logPfx}Position closed${C.reset}`);
                        closedCount++;
                        continue;
                    }
                    bitgetAttempts.push({ ...baseParams, tradeSide: 'close' });
                    bitgetAttempts.push({ ...baseParams, reduceOnly: true });
                    bitgetAttempts.push({ ...baseParams, tradeSide: 'close', posSide: 'net' });
                    bitgetAttempts.push({ ...baseParams, reduceOnly: true, posSide: 'net' });
                    bitgetAttempts.push({ ...baseParams, oneWayMode: true, reduceOnly: true });
                    if (useHedgeParams) {
                        bitgetAttempts.push({ ...baseParams, reduceOnly: true, posSide: pSide });
                        bitgetAttempts.push({ ...baseParams, tradeSide: 'close', posSide: pSide });
                    }
                    let lastErr;
                    console.log(`${logPfx}Closing position: ${pSide} ${contracts} -> ${closeSide} Market`);
                    for (const [i, p] of bitgetAttempts.entries()) {
                        try {
                            closeOrd = await ex.createOrder(symbol, 'market', closeSide, contracts, undefined, p);
                            console.log(`${logPfx}Bitget close success (attempt ${i + 1})`);
                            params._bitgetUsed = true;
                            break;
                        } catch (e) {
                            lastErr = e;
                            console.error(`${logPfx}Bitget close failed (attempt ${i + 1}): ${e.message}`);
                            const msg = String(e?.message || '');
                            if (msg.includes('40774')) {
                                try {
                                    const mkt = ex.market(symbol);
                                    const symbolId = mkt?.id || symbol;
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
                                        closeOrd = { id: v1Resp.data.orderId, info: v1Resp };
                                        console.log(`${logPfx}Bitget close success (v1 fallback)`);
                                        break;
                                    }
                                } catch (e2) {
                                    lastErr = e2;
                                }
                            }
                        }
                    }
                    if (!closeOrd) {
                        throw lastErr || new Error('Bitget close failed');
                    }
                    const venueOrderId = String(closeOrd.id || closeOrd.orderId || '');
                    
                    // Create Order record for tracking
                    try {
                        const payload = await buildCutLossOrder(venueOrderId, true);
                        await Order.create(payload);

                        await logTradeEvent({
                            strategyId: strategy._id,
                            followerId: f._id,
                            venue,
                            symbol: symbol,
                            event: 'cut_loss_submitted',
                            side: closeSide,
                            qty: contracts,
                            price: 0,
                            orderId: venueOrderId,
                            logPfx,
                        });
                    } catch (err) {
                        console.error(`${logPfx}Failed to log cut-loss order: ${err.message}`);
                    }

                    console.log(`${C.green}${logPfx}Position closed${C.reset}`);
                    closedCount++;
                    continue;
                }
                
                console.log(`${logPfx}Closing position: ${pSide} ${contracts} -> ${closeSide} Market`);
                
                let closeOrd;
                try {
                  closeOrd = await ex.createOrder(symbol, 'market', closeSide, contracts, undefined, params);
                } catch (e) {
                  const msg = String(e?.message || '');
                  if (venue.includes('binance') && msg.includes('reduceonly')) {
                    const retryParams = { ...params };
                    delete retryParams.reduceOnly;
                    closeOrd = await ex.createOrder(symbol, 'market', closeSide, contracts, undefined, retryParams);
                  } else {
                    throw e;
                  }
                }
                const venueOrderId = String(closeOrd.id || closeOrd.orderId || '');

                // Create Order record for tracking
                try {
                    const payload = await buildCutLossOrder(venueOrderId, !!params.reduceOnly);
                    await Order.create(payload);

                    await logTradeEvent({
                        strategyId: strategy._id,
                        followerId: f._id,
                        venue,
                        symbol: symbol,
                        event: 'cut_loss_submitted',
                        side: closeSide,
                        qty: contracts,
                        price: 0,
                        orderId: venueOrderId,
                        logPfx,
                    });
                } catch (err) {
                    console.error(`${logPfx}Failed to log cut-loss order: ${err.message}`);
                }

                console.log(`${C.green}${logPfx}Position closed${C.reset}`);
                closedCount++;
            }
        }
      } catch (e) {
        console.error(`${logPfx}Close position failed: ${e.message}`);
      }

    } catch (e) {
      console.error(`${logPfx}Error: ${e.message}`);
    }
  }
  return { closedCount, canceledCount };
}


// =====================================================
// TP aggregation helper: after N filled entries -> single TP for full position
// =====================================================

async function maybeAggregateTpAfterX({
  ex,
  venue,
  followerId,
  symbol,
  side,
  hedgeMode,
  marginMode,
  tpOffsetPct,
  threshold = 5,
  logPfx,
}) {
  try {
    // Count filled ENTRY orders for this follower/symbol/side
    const fills = await Order.find({
      follower: followerId,
      symbol,
      side,
      tag: 'entry',
      status: 'filled',
    }).lean();

    if (!fills || fills.length < threshold) return;

    let totalQty = 0;
    let notional = 0;
    for (const o of fills) {
      const q = Number(o.filledQty || o.qty || 0);
      const p = Number(o.price || 0);
      if (q > 0 && p > 0) {
        totalQty += q;
        notional += q * p;
      }
    }
    if (!(totalQty > 0 && notional > 0)) return;

    let avgEntry = notional / totalQty;

    // Try to use real position size if available
    if (ex.fetchPositions) {
      try {
        const poss = await ex.fetchPositions([symbol]);
        if (Array.isArray(poss) && poss.length) {
          const targetSide = side === 'buy' ? 'long' : 'short';
          const pos = poss.find((p) => {
            const sym = (p.symbol || p.info?.symbol || '').toUpperCase();
            if (sym !== symbol.toUpperCase()) return false;
            const s = (p.side || '').toLowerCase();
            if (s) return s === targetSide;
            const contracts = Number(p.contracts || p.positionAmt || 0);
            return targetSide === 'long' ? contracts > 0 : contracts < 0;
          });

          if (pos) {
            const size = Math.abs(Number(pos.contracts || pos.positionAmt || 0));
            if (size > 0) {
              totalQty = size;
              if (Number(pos.entryPrice || pos.avgPrice || 0) > 0) {
                avgEntry = Number(pos.entryPrice || pos.avgPrice);
              }
            }
          }
        }
      } catch (_) {}
    }

    if (!(totalQty > 0 && avgEntry > 0)) return;

    // Cancel existing reduce-only opposite-side TPs
    const oo = await ex.fetchOpenOrders(symbol).catch(() => []);
    const oppSide = side === 'buy' ? 'sell' : 'buy';
    for (const o of oo || []) {
      const s = String(o.side || '').toLowerCase();
      const reduceOnly = (o.info?.reduceOnly ?? o.reduceOnly) === true;
      if (s === oppSide && reduceOnly) {
        try {
          await ex.cancelOrder(o.id, symbol);
        } catch (_) {}
      }
    }

    console.log(
      `${C.cyan}${logPfx}AGG TP candidate: totalQty=${totalQty} avgEntry=${avgEntry.toFixed(
        4,
      )} tpOffsetPct=${(tpOffsetPct * 100).toFixed(3)}%${C.reset}`,
    );

    const tpOrd = await placeImmediateReduceOnlyTpUnified(
      ex,
      venue,
      symbol,
      side,
      avgEntry,
      totalQty,
      tpOffsetPct,
      { hedgeMode, marginMode },
    );

    if (tpOrd) {
      console.log(
        `${C.green}${logPfx}Aggregate TP set for FULL position qty=${totalQty} avg=${avgEntry.toFixed(
          4,
        )}${C.reset}`,
      );
      // Optional: create an Order doc for the aggregate TP too
      try {
        await Order.create({
          follower: followerId,
          signal: `tp-agg-${Date.now()}`,
          symbol,
          side: side === 'buy' ? 'sell' : 'buy',
          type: 'limit',
          qty: totalQty,
          price: side === 'buy' ? avgEntry * (1 + tpOffsetPct) : avgEntry * (1 - tpOffsetPct),
                    reduceOnly: !!params.reduceOnly,
          venueOrderId: String(tpOrd.id || tpOrd.orderId || ''),
          status: 'submitted',
          tag: 'tp',
          meta: { aggregate: true, threshold, avgEntry, tpOffsetPct },
        });
      } catch (_) {}
    } else {
      console.log(`${C.dim}${logPfx}Aggregate TP placement skipped/failed${C.reset}`);
    }
  } catch (e) {
    if (process.env.CUAN_DEBUG === 'true') {
      console.log(`${C.dim}${logPfx}maybeAggregateTpAfterX error: ${e.message}${C.reset}`);
    }
  }
}



// =====================================================
// Fill-watcher: per-entry TP, then maybe aggregate to full position
// Now: polls every 1 minute, up to 1 hour per order
// =====================================================

const POLL_MS = 1500;
const TIMEOUT_MS = 48 * 60 * 60 * 1000; // 48 hours
const AGGREGATE_THRESHOLD = 5;

export async function watchFillAndPlaceTp({
  venue,
  credentials,
  symbol,
  side,                 // entry side
  orderId,
  entryPrice,
  qty,
  hedgeMode,
  marginMode,
  logPfx,
  followerId,
  strategyId,
  tpRules,              // 'per_entry' | 'aggregated'
  tpOffsetPct,
  slOffsetPct = null,
}) {
  
  const ex = getClient(venue, credentials);
  await loadMarkets(ex);
  const normalizedTpRules = normalizeTpRule(tpRules || 'per_entry');
  const effectiveTpRules =
    normalizedTpRules === 'aggregated' ? 'per_entry' : normalizedTpRules;

  // -------------------------------
  // 1️⃣ WAIT UNTIL ENTRY IS FILLED
  // -------------------------------
// -------------------------------
// 1️⃣ WAIT UNTIL ENTRY IS FILLED (ROBUST)
// -------------------------------
let filled;

try {
  filled = await awaitFilled(ex, symbol, orderId, {
      timeoutMs: 48 * 60 * 60 * 1000,
    pollMs: 1500,
  });
} catch (e) {
  console.log(`${logPfx}TP watcher exit: ${e.message}`);
  return;
}

const filledQty = Number(
  filled.filled ??
  filled.amount ??
  filled.info?.cumExecQty ??
  qty
);

const filledType = String(filled.type || filled.info?.orderType || '').toLowerCase();
const isLimit = filledType.includes('limit');
let avgPrice = 0;
if (isLimit) {
  avgPrice = Number(filled.price ?? 0);
  if (!(avgPrice > 0)) avgPrice = Number(entryPrice);
  if (!(avgPrice > 0)) avgPrice = Number(filled.average ?? 0);
} else {
  avgPrice = Number(filled.average ?? 0);
  if (!(avgPrice > 0)) avgPrice = Number(filled.price ?? 0);
  if (!(avgPrice > 0)) avgPrice = Number(entryPrice);
}


  // -----------------------------------------
  // 2️⃣ VERIFY POSITION EXISTS (CRITICAL)
  // -----------------------------------------
  let positionQty = 0;
  let positionEntry = avgPrice;
  let entryMeta = {};

  try {
    const ordDoc = await Order.findOne({ venueOrderId: String(orderId) })
      .select('filledPrice price meta')
      .lean();
    const dbPx = Number(ordDoc?.filledPrice || ordDoc?.price || 0);
    if (dbPx > 0) positionEntry = dbPx;
    entryMeta = ordDoc?.meta || {};
  } catch (_) {}
  // const wantSide = side === 'buy' ? 'long' : 'short'; // Redundant

  // NEW: Wait for position using robust helper
  const verifiedPos = await waitForPosition(ex, symbol, side, filledQty, 30000);
  if (verifiedPos) {
      positionQty = verifiedPos.contracts;
      positionEntry = verifiedPos.entryPrice;
      console.log(`${logPfx}Position verified: size=${verifiedPos.contracts} entry=${verifiedPos.entryPrice} amount=${verifiedPos.amount} mode=${verifiedPos.marginMode} posSide=${verifiedPos.posSide}`);
  } else {
      console.log(`${logPfx}TP skipped: position still not visible (timeout)`);
      return;
  }

  if (normalizedTpRules === '5level_tp' || normalizedTpRules === '3level_tp') {
    const engineRule =
      normalizedTpRules === '3level_tp' ? '3level_tp' : '5level_tp';
    let volMode = String(
      entryMeta?.tp3VolMode || entryMeta?.tp3_vol_mode || 'LV',
    ).toUpperCase();
    if (volMode !== 'HV' && volMode !== 'LV') {
      volMode = resolveTp3VolModeAuto(entryMeta, 'LV');
    }
    const isHvMode = volMode === 'HV';
    const fibLevels =
      engineRule === '3level_tp'
        ? [isHvMode ? 0.294 : 0.364, 0, -0.15]
        : [0, 0.364, -0.15, -0.53, -0.747];
    const sizePercents =
      engineRule === '3level_tp'
        ? [0.5, 0.25, 0.25]
        : [0.25, 0.25, 0.2, 0.15, 0.15];
    const direction = side === 'buy' ? 1 : -1;
    const tpSide = side === 'buy' ? 'sell' : 'buy';
    let remainingQty = Number(filledQty);
    let placedCount = 0;

    for (let i = 0; i < fibLevels.length; i += 1) {
      const pct = sizePercents[i] || 0;
      const tpQty =
        i === fibLevels.length - 1
          ? remainingQty
          : Number(filledQty) * pct;
      remainingQty -= tpQty;
      if (!(tpQty > 0)) continue;

      const rawPx =
        Number(positionEntry) * (1 + direction * tpOffsetPct * fibLevels[i]);
      const tpPx = (() => {
        try {
          return Number(ex.priceToPrecision(symbol, rawPx));
        } catch {
          return Number(rawPx);
        }
      })();

      try {
        const tpOrd = await placeLimitUnified(ex, venue, symbol, tpSide, tpQty, tpPx, {
          postOnly: false,
          reduceOnly: true,
          marginMode: verifiedPos?.marginMode || marginMode,
          hedgeMode,
        });
        const venueOrderId = String(tpOrd?.id || tpOrd?.orderId || tpOrd?.order_id || '');
        if (venueOrderId) {
          placedCount += 1;
          try {
            await Order.create({
              follower: followerId,
              signal: `tp-${Date.now()}`,
              symbol,
              side: tpSide,
              type: 'limit',
              qty: tpQty,
              price: tpPx,
              reduceOnly: true,
              venueOrderId,
              status: 'submitted',
              tag: 'tp',
              meta: {
                entryPrice: positionEntry,
                tpOffsetPct,
                fibLevel: fibLevels[i],
                sizePct: pct,
                phase: i + 1,
                phaseCount: fibLevels.length,
                tpRules: engineRule,
                tp3VolMode: volMode,
              },
            });
            await logTradeEvent({
              strategyId,
              followerId,
              venue,
              symbol,
              event: 'tp_submitted',
              side: tpSide,
              qty: tpQty,
              price: tpPx,
              orderId: venueOrderId,
              logPfx,
            });
            try {
              watchTpFillAndFinalize({
                ex,
                venue,
                symbol,
                tpOrderId: venueOrderId,
                followerId,
                strategyId,
                side,
                entryPrice: positionEntry,
                qty: tpQty,
                logPfx,
              });
            } catch (_) {}
          } catch (_) {}
        }
      } catch (e) {
        console.log(`${logPfx}TP ${engineRule} failed: ${e.message}`);
      }
    }

    if (engineRule === '3level_tp' && placedCount > 0) {
      const slFib = isHvMode ? 1.2 : 1.13;
      const baseSlPx =
        Number(positionEntry) * (1 + direction * tpOffsetPct * (-slFib));
      const safetySlPx =
        side === 'buy' ? baseSlPx * (1 - 0.001) : baseSlPx * (1 + 0.001);
      const normalDistPct =
        Math.abs(Number(positionEntry) - baseSlPx) / Number(positionEntry);
      const maxCapDistPct = normalDistPct * 1.5;
      const capSlPx =
        side === 'buy'
          ? Number(positionEntry) * (1 - maxCapDistPct)
          : Number(positionEntry) * (1 + maxCapDistPct);
      const finalSlPx =
        side === 'buy'
          ? Math.max(safetySlPx, capSlPx)
          : Math.min(safetySlPx, capSlPx);
      const slOffsetPctComputed =
        Math.abs(Number(positionEntry) - Number(finalSlPx)) /
        Number(positionEntry);

      if (Number.isFinite(slOffsetPctComputed) && slOffsetPctComputed > 0) {
        try {
          const slOrd = await placeImmediateReduceOnlySlUnified(
            ex,
            venue,
            symbol,
            side,
            positionEntry,
            filledQty,
            slOffsetPctComputed,
            {
              hedgeMode,
              marginMode: verifiedPos?.marginMode || marginMode,
              posSide: verifiedPos?.posSide,
            },
          );
          const slOrderId = String(
            slOrd?.id || slOrd?.orderId || slOrd?.order_id || '',
          );
          if (slOrderId) {
            await Order.create({
              follower: followerId,
              signal: `sl-${Date.now()}`,
              symbol,
              side: side === 'buy' ? 'sell' : 'buy',
              type: 'stop_market',
              qty: filledQty,
              price: finalSlPx,
              reduceOnly: true,
              venueOrderId: slOrderId,
              status: 'submitted',
              tag: 'sl',
              meta: {
                entryPrice: positionEntry,
                slOffsetPct: slOffsetPctComputed,
                slFibLevel: -slFib,
                tpRules: engineRule,
                tp3VolMode: volMode,
                entryOrderId: String(orderId),
              },
            });
            await logTradeEvent({
              strategyId,
              followerId,
              venue,
              symbol,
              event: 'sl_submitted',
              side: side === 'buy' ? 'sell' : 'buy',
              qty: filledQty,
              price: finalSlPx,
              orderId: slOrderId,
              logPfx,
            });
            await Order.updateOne(
              { venueOrderId: String(orderId) },
              { $set: { 'meta.slOrderId': slOrderId } },
            );
          }
        } catch (e) {
          console.error(`${logPfx}SL ${engineRule} failed: ${e.message}`);
        }
      }
    }

    console.log(
      `${logPfx}TP placed ${engineRule} qty=${filledQty} entry=${positionEntry}`,
    );
    return;
  }

  if (normalizedTpRules === 'tp_ob') {
    const lock = await Order.findOneAndUpdate(
      { venueOrderId: String(orderId), 'meta.tpLock': { $ne: true } },
      { $set: { 'meta.tpLock': true } },
    );
    if (!lock) {
      console.log(`${logPfx}TP already locked, skipping tp_ob`);
      return;
    }

    const plan = resolveTpObPlan({
      side,
      fillEntryPrice: positionEntry,
      fillQty: positionQty > 0 ? positionQty : filledQty,
      tpOffsetPct,
      slOffsetPct,
      orderMeta: entryMeta,
      ex,
      symbol,
    });

    const tpSide = side === 'buy' ? 'sell' : 'buy';
    let placedCount = 0;

    for (const leg of plan.tpLegs) {
      try {
        const tpOrd = await placeLimitUnified(
          ex,
          venue,
          symbol,
          tpSide,
          leg.qty,
          leg.price,
          {
            postOnly: false,
            reduceOnly: true,
            marginMode: verifiedPos?.marginMode || marginMode,
            hedgeMode,
          },
        );
        const venueOrderId = String(
          tpOrd?.id || tpOrd?.orderId || tpOrd?.order_id || '',
        );
        if (!venueOrderId) continue;
        placedCount += 1;
        try {
          await Order.create({
            follower: followerId,
            signal: `tp-${Date.now()}`,
            symbol,
            side: tpSide,
            type: 'limit',
            qty: leg.qty,
            price: leg.price,
            reduceOnly: true,
            venueOrderId,
            status: 'submitted',
            tag: 'tp',
            meta: {
              tpRules: 'tp_ob',
              entryPrice: plan.entryRef,
              risk: plan.risk,
              rrMin: plan.rrMin,
              usePartial: plan.usePartial,
              phase: leg.phase,
              phaseCount: leg.phaseCount,
            },
          });
          await logTradeEvent({
            strategyId,
            followerId,
            venue,
            symbol,
            event: 'tp_submitted',
            side: tpSide,
            qty: leg.qty,
            price: leg.price,
            orderId: venueOrderId,
            logPfx,
          });
          watchTpFillAndFinalize({
            ex,
            venue,
            symbol,
            tpOrderId: venueOrderId,
            followerId,
            strategyId,
            side,
            entryPrice: plan.entryRef,
            qty: leg.qty,
            logPfx,
          });
        } catch (_) {}
      } catch (e) {
        console.log(`${logPfx}TP tp_ob failed: ${e.message}`);
      }
    }

    if (Number.isFinite(plan.slOffsetPct) && plan.slOffsetPct > 0) {
      try {
        const slOrd = await placeImmediateReduceOnlySlUnified(
          ex,
          venue,
          symbol,
          side,
          positionEntry,
          positionQty > 0 ? positionQty : filledQty,
          plan.slOffsetPct,
          {
            hedgeMode,
            marginMode: verifiedPos?.marginMode || marginMode,
            posSide: verifiedPos?.posSide,
          },
        );
        const slOrderId = String(
          slOrd?.id || slOrd?.orderId || slOrd?.order_id || '',
        );
        if (slOrderId) {
          await Order.create({
            follower: followerId,
            signal: `sl-${Date.now()}`,
            symbol,
            side: side === 'buy' ? 'sell' : 'buy',
            type: 'stop_market',
            qty: positionQty > 0 ? positionQty : filledQty,
            price: plan.slPrice,
            reduceOnly: true,
            venueOrderId: slOrderId,
            status: 'submitted',
            tag: 'sl',
            meta: {
              tpRules: 'tp_ob',
              entryPrice: plan.entryRef,
              slOffsetPct: plan.slOffsetPct,
              entryOrderId: String(orderId),
            },
          });
          await logTradeEvent({
            strategyId,
            followerId,
            venue,
            symbol,
            event: 'sl_submitted',
            side: side === 'buy' ? 'sell' : 'buy',
            qty: positionQty > 0 ? positionQty : filledQty,
            price: plan.slPrice,
            orderId: slOrderId,
            logPfx,
          });
          await Order.updateOne(
            { venueOrderId: String(orderId) },
            { $set: { 'meta.slOrderId': slOrderId } },
          );
        }
      } catch (e) {
        console.error(`${logPfx}SL tp_ob failed: ${e.message}`);
      }
    }

    console.log(`${logPfx}TP placed tp_ob legs=${placedCount} qty=${filledQty}`);
    return;
  }


  // -----------------------------------------
  // 3️⃣ PLACE TP (PER-ENTRY)
  // -----------------------------------------
  if (effectiveTpRules === 'per_entry') {
    const existingEntry = await Order.findOne({ venueOrderId: String(orderId) });
    let tpAlreadyExists = false;
    if (existingEntry?.linkedTp) {
      const prevTp = await Order.findById(existingEntry.linkedTp);
      if (prevTp && !['canceled', 'failed', 'rejected', 'filled'].includes(prevTp.status)) {
        console.log(`${logPfx}TP already exists (idempotency): ${prevTp.venueOrderId}. Skipping.`);
        tpAlreadyExists = true;
      }
    }

    if (!tpAlreadyExists) {
      const tpOrd = await placeImmediateReduceOnlyTpUnified(
        ex,
        venue,
        symbol,
        side,
        avgPrice,
        filledQty,
        tpOffsetPct,
        {
          hedgeMode,
          marginMode: verifiedPos?.marginMode || marginMode,
          posSide: verifiedPos?.posSide,
        },
      );

      if (tpOrd) {
        console.log(
          `${logPfx}TP placed per-entry qty=${filledQty} price=${avgPrice}`,
        );
        const tpTargetPx =
          side === 'buy'
            ? avgPrice * (1 + tpOffsetPct)
            : avgPrice * (1 - tpOffsetPct);
        try {
          const savedTp = await Order.create({
            follower: followerId,
            signal: `tp-${Date.now()}`,
            symbol,
            side: side === 'buy' ? 'sell' : 'buy',
            type: 'limit',
            qty: filledQty,
            price: tpTargetPx,
            reduceOnly: true,
            venueOrderId: String(tpOrd.id || tpOrd.orderId || tpOrd.order_id || ''),
            status: 'submitted',
            tag: 'tp',
            meta: { entryPrice: avgPrice, tpOffsetPct },
          });
          if (savedTp) {
            await Order.updateOne(
              { venueOrderId: String(orderId) },
              { linkedTp: savedTp._id },
            );
          }
        } catch (_) {}
        try {
          watchTpFillAndFinalize({
            ex,
            venue,
            symbol,
            tpOrderId: tpOrd.id || tpOrd.orderId,
            followerId,
            strategyId,
            side,
            entryPrice: avgPrice,
            qty: filledQty,
            logPfx,
          });
        } catch (_) {}
      } else {
        console.log(
          `${C.red}${logPfx}TP placement FAILED per-entry qty=${filledQty} price=${avgPrice}${C.reset}`,
        );
      }
    }

    const slOffset = Number(slOffsetPct);
    if (Number.isFinite(slOffset) && slOffset > 0) {
      const slTargetPx =
        side === 'buy'
          ? avgPrice * (1 - slOffset)
          : avgPrice * (1 + slOffset);
      const slLock = await Order.findOneAndUpdate(
        { venueOrderId: String(orderId), 'meta.slLock': { $ne: true } },
        { $set: { 'meta.slLock': true } },
      );
      if (slLock) {
        try {
          const slOrd = await placeImmediateReduceOnlySlUnified(
            ex,
            venue,
            symbol,
            side,
            avgPrice,
            filledQty,
            slOffset,
            {
              hedgeMode,
              marginMode: verifiedPos?.marginMode || marginMode,
              posSide: verifiedPos?.posSide,
            },
          );
          if (slOrd?.id || slOrd?.orderId || slOrd?.order_id) {
            const slOrderId = String(slOrd.id || slOrd.orderId || slOrd.order_id || '');
            await Order.create({
              follower: followerId,
              signal: `sl-${Date.now()}`,
              symbol,
              side: side === 'buy' ? 'sell' : 'buy',
              type: 'stop_market',
              qty: filledQty,
              price: slTargetPx,
              reduceOnly: true,
              venueOrderId: slOrderId,
              status: 'submitted',
              tag: 'sl',
              meta: { entryPrice: avgPrice, slOffsetPct: slOffset, entryOrderId: String(orderId) },
            });
            await logTradeEvent({
              strategyId,
              followerId,
              venue,
              symbol,
              event: 'sl_submitted',
              side: side === 'buy' ? 'sell' : 'buy',
              qty: filledQty,
              price: slTargetPx,
              orderId: slOrderId,
              logPfx,
            });
            await Order.updateOne(
              { venueOrderId: String(orderId) },
              { $set: { 'meta.slOrderId': slOrderId }, $unset: { 'meta.slLock': 1 } },
            );
          } else {
            await Order.updateOne(
              { venueOrderId: String(orderId) },
              { $unset: { 'meta.slLock': 1 } },
            );
          }
        } catch (e) {
          await Order.updateOne(
            { venueOrderId: String(orderId) },
            { $unset: { 'meta.slLock': 1 } },
          );
          console.error(`${logPfx}SL placement failed: ${e.message}`);
        }
      }
    }
  }

  // -----------------------------------------
  // 4️⃣ AGGREGATED TP (AVG POSITION ENTRY)
  // -----------------------------------------
  if (effectiveTpRules === 'aggregated') {
    // Atomic upsert
    const ff = await FollowerFill.findOneAndUpdate(
      { follower: followerId, symbol },
      { 
        $setOnInsert: { 
          buyLegs: [], 
          sellLegs: [],
          lastSingleTPIds: [],
          lastMassTPId: '' 
        } 
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    const leg = {
      orderId,
      price: avgPrice,
      qty: filledQty,
      filledAt: new Date(),
    };

    if (side === 'buy') ff.buyLegs.push(leg);
    else ff.sellLegs.push(leg);

    await ff.save();

  const legs = side === 'buy' ? ff.buyLegs : ff.sellLegs;

  if (legs.length < AGGREGATE_THRESHOLD) {
    console.log(`${logPfx}waiting for aggregation (${legs.length}/${AGGREGATE_THRESHOLD})`);
    return;
  }

  const totalQty = legs.reduce((s, l) => s + l.qty, 0);

  // IMPORTANT: use POSITION entry, not last fill
  let avgEntry = avgPrice;

  // NEW: Wait for position using robust helper (aggregated)
  const verPosAgg = await waitForPosition(ex, symbol, side, totalQty, 10000);
  if (verPosAgg) {
      avgEntry = verPosAgg.entryPrice;
  }

  await placeImmediateReduceOnlyTpUnified(
    ex,
    venue,
    symbol,
    side,
    avgEntry,
    totalQty,
    tpOffsetPct,
    { hedgeMode, marginMode },
  );

  // cleanup
  ff.buyLegs = [];
  ff.sellLegs = [];
  await ff.save();

  console.log(`${logPfx}AGG TP placed qty=${totalQty} avgEntry=${avgEntry}`);
}
}
// =====================================================
// /cutlosslong & /cutlossshort
// =====================================================

router.post('/cutlosslong', async (req, res) => {
  try {
    const { secret, strategyId, strategyName } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({ secret, strategyId, strategyName });
    console.log(`${C.cyan}[execWebhook/cutlosslong] strategy="${strategy.name}" TRIGGERED${C.reset}`);
    const result = await cutLossForStrategySide(strategy, 'long');
    return res.json({ ok: true, message: 'Cutloss LONG executed', details: result });
  } catch (e) {
    console.error('[execWebhook/cutlosslong] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

router.post('/cutlossshort', async (req, res) => {
  try {
    const { secret, strategyId, strategyName } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({ secret, strategyId, strategyName });
    console.log(`${C.cyan}[execWebhook/cutlossshort] strategy="${strategy.name}" TRIGGERED${C.reset}`);
    const result = await cutLossForStrategySide(strategy, 'short');
    return res.json({ ok: true, message: 'Cutloss SHORT executed', details: result });
  } catch (e) {
    console.error('[execWebhook/cutlossshort] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

router.post('/cutlosshort', async (req, res) => {
  try {
    const { secret, strategyId, strategyName } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({ secret, strategyId, strategyName });
    console.log(`${C.cyan}[execWebhook/cutlosshort] strategy="${strategy.name}" TRIGGERED${C.reset}`);
    const result = await cutLossForStrategySide(strategy, 'short');
    return res.json({ ok: true, message: 'Cutloss SHORT executed', details: result });
  } catch (e) {
    console.error('[execWebhook/cutlosshort] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

// =====================================================
// /trade (generic batch/manual triggers)
// =====================================================

router.post('/trade', async (req, res) => {
  try {
    const {
      secret,
      strategyId,
      strategyName,
      side,
      price,
      symbol,
      cancelOpposite = true,
      tpPct,
      slPct,
      ts,
      batch,
    } = req.body || {};

    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    let triggers = [];
    if (Array.isArray(batch) && batch.length) {
      triggers = batch.map((t) => ({
        side: String(t.side || '').toLowerCase() === 'sell' ? 'sell' : 'buy',
        limitPrice: t.price != null ? Number(t.price) : undefined,
        cancelOpposite: t.cancelOpposite !== false,
        tpHintPct: t.tpPct != null ? Number(t.tpPct) : undefined,
        slHintPct: t.slPct != null ? Number(t.slPct) : undefined,
        ts: t.ts ? Number(t.ts) : Date.now(),
        symbolOverride: t.symbol,
      }));
    } else {
      if (!side) return res.status(400).json({ error: 'Missing side' });
      triggers.push({
        side: String(side).toLowerCase() === 'sell' ? 'sell' : 'buy',
        limitPrice: price != null ? Number(price) : undefined,
        cancelOpposite: cancelOpposite !== false,
        tpHintPct: tpPct != null ? Number(tpPct) : undefined,
        slHintPct: slPct != null ? Number(slPct) : undefined,
        ts: ts ? Number(ts) : Date.now(),
        symbolOverride: symbol,
      });
    }

    const tvSymbol = symbol || strategy?.config?.symbol || 'BTCUSDT';
    const lastPrice = price != null ? Number(price) : undefined;

    const summary = triggers
      .map((t) => `${t.side}${t.limitPrice ? '@' + t.limitPrice : ''}`)
      .join(', ');
    console.log(
      `${C.cyan}[execWebhook/trade] strategy="${strategy.name}" tvSymbol=${tvSymbol} → ${summary}${C.reset}`,
    );

    await routeTriggersToFollowers(strategy, tvSymbol, lastPrice, triggers);
    return res.json({ ok: true, routed: triggers.length });
  } catch (e) {
    console.error('[execWebhook/trade] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

// =====================================================
// /strategy (one-shot CUANTERUS helper)
// =====================================================

router.post('/strategy', async (req, res) => {
  try {
    const { secret, strategyId, side } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({ secret, strategyId });

    const run = await cuanterusRunner(strategy, { oneShot: true });

    const tvSymbol = String(
      run?.tvSymbol || strategy?.config?.symbol || 'BTCUSDT',
    );
    let lastPrice = Number.isFinite(run?.lastPrice)
      ? Number(run.lastPrice)
      : undefined;
    if (!Number.isFinite(lastPrice)) {
      const st = await StrategyState.findOne({
        strategyId: strategy._id,
      }).lean();
      if (Number.isFinite(st?.json?.lastPrice))
        lastPrice = Number(st.json.lastPrice);
    }

    const mkTrig = (sd, px, atrPct) => ({
      side: sd,
      limitPrice: px,
      cancelOpposite: true,
      tpHintPct: atrPct,
      slHintPct: atrPct,
      ts: Date.now(),
      symbolOverride: tvSymbol,
    });

    const atrPct =
      Number(run?.debug?.atr4hPctDiv6) ||
      Number(run?.debug?.atr4hPct) ||
      Number(strategy?.config?.atr4hDivisorPct) ||
      0;

    let triggers = [];

    if (Array.isArray(run?.triggers) && run.triggers.length) {
      triggers = run.triggers.map((t) => ({
        side: String(t.side).toLowerCase() === 'sell' ? 'sell' : 'buy',
        limitPrice: Number(t.limitPrice ?? lastPrice),
        cancelOpposite: t.cancelOpposite !== false,
        tpHintPct: Number.isFinite(t.tpHintPct)
          ? Number(t.tpHintPct)
          : atrPct || undefined,
        slHintPct: Number.isFinite(t.slPct)
          ? Number(t.slPct)
          : atrPct || undefined,
        ts: t.ts ? Number(t.ts) : Date.now(),
        symbolOverride: t.symbol || tvSymbol,
      }));
    }

    if (!triggers.length) {
      if (!Number.isFinite(lastPrice)) {
        return res
          .status(503)
          .json({ error: 'No last price available to synthesize orders' });
      }
      const useAtrPct = atrPct && atrPct > 0 ? atrPct : 0.2;
      const limBuy = lastPrice * (1 - useAtrPct / 100);
      const limSell = lastPrice * (1 + useAtrPct / 100);
      const wantSide = String(side || '').toLowerCase();
      if (!wantSide || wantSide === 'buy')
        triggers.push(mkTrig('buy', limBuy, useAtrPct));
      if (!wantSide || wantSide === 'sell')
        triggers.push(mkTrig('sell', limSell, useAtrPct));
    } else if (side) {
      const wantSide = String(side).toLowerCase();
      triggers = triggers.filter(
        (t) => t.side === (wantSide === 'sell' ? 'sell' : 'buy'),
      );
      if (!triggers.length) {
        return res.status(409).json({
          error: `Runner produced no "${wantSide}" trigger`,
        });
      }
    }

    const summary = triggers
      .map(
        (t) =>
          `${t.side}@${Number(t.limitPrice).toFixed(6)} (tp/sl≈${
            t.tpHintPct || 'n/a'
          }%)`,
      )
      .join(', ');

    console.log(
      `${C.cyan}[execWebhook/strategy] "${strategy.name}" ${tvSymbol} → ${summary}${C.reset}`,
    );

    await routeTriggersToFollowers(strategy, tvSymbol, lastPrice, triggers);

    return res.json({
      ok: true,
      symbol: tvSymbol,
      routed: triggers.length,
      lastPrice,
      usedAtrPct: atrPct || null,
    });
  } catch (e) {
    console.error('[execWebhook/strategy] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

// =====================================================
// /buy  — TV OPEN_ORDER_BUY (per-entry TP + aggregate-on-5x)
// =====================================================

router.post('/buy', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const { limit_entry_buy } = await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = limit_entry_buy;
    }

    const tpOffsetPct = Number(strategy.config?.tpOffsetPct || 0.002); // Default 0.2%
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/buy][${venue}] follower=${f._id} `;

      // --- SPOT HANDLER ---
      if (f.accountType === 'spot') {
        try {
          await executeSpotBuy({
            follower: f,
            strategy,
            price: limitPx,
            symbol,
            tvSymbol,
            logPfx
          });
          okCount += 1;
        } catch (e) {
          console.error(`${C.red}${logPfx}Spot buy error: ${e.message}${C.reset}`);
        }
        continue;
      }

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(
          `${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`,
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol ||
          'BTCUSDT';

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        // Increase buffer for Bybit to prevent 110007 errors
        const isBybit = venue.includes('bybit');
        const buffer = isBybit ? 0.90 : 0.95;
        const safeAvailUSD = availUSD * buffer;

        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, safeAvailUSD);
        
        console.log(`${logPfx} BUDGET CHECK: avail=${f2(availUSD)} safe=${f2(safeAvailUSD)} cap=${capitalUSD} lev=${leverage} walletCap=${f2(walletCap)}`);

        if (!(walletCap > 0)) {
          console.log(
            `${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD}, safe=${f2(safeAvailUSD)})${C.reset}`,
          );
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        
        // 🚨 STRICT COST CHECK & REDUCTION LOOP
        // Ensure final cost fits in safeAvailUSD
        let finalQty = pre.qtyRounded;
        let finalCost = (finalQty * limitPx) / leverage;
        
        // Get step size from market or fallback
        let stepSize = 0;
        if (mkt.precision?.amount) {
           stepSize = Number(mkt.precision.amount);
           if (ex.precisionMode === 0) stepSize = Math.pow(10, -stepSize);
        }
        if (!stepSize || stepSize <= 0) stepSize = 0.001;

        // Efficient reduction if cost > safeAvailUSD
        if (finalCost > safeAvailUSD && finalQty > 0) {
             console.log(`${logPfx} Reducing qty ${finalQty} (cost ${f2(finalCost)}) > safe ${f2(safeAvailUSD)}`);
             // Direct ratio reduction
             const ratio = safeAvailUSD / finalCost;
             finalQty = finalQty * ratio * 0.99; // 1% extra safety
             
             // Round to step size
             finalQty = Math.floor(finalQty / stepSize) * stepSize;
             try { finalQty = Number(ex.amountToPrecision(symbolResolved, finalQty)); } catch {}
             
             finalCost = (finalQty * limitPx) / leverage;
        }

        if (finalQty <= 0) {
           throw new Error(`Qty reduced to 0 (budget ${f2(safeAvailUSD)} too low for min qty)`);
        }
        
        // Update pre object for downstream usage
        pre.qtyRounded = finalQty;
        pre.needWalletUSD = finalCost;

        if (!pre.ok) {
          throw new Error(
            `Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          let errDetail = `Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)} (lev=${leverage})`;
          if (pre.isMinQtyForced) {
             errDetail += ` [Exchange Minimum Qty Requirement]`;
          }
          throw new Error(errDetail);
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        // Entry limit BUY (attempt inline TP where supported; watcher is always backup)
        const tpPxBuy = Number(pre.pxRounded) * 1.002; // +0.2%
        
        let ord;
        let retryLimit = 3;

        while (retryLimit > 0) {
          try {
            ord = await placeLimitUnified(
              ex,
              venue,
              symbolResolved,
              'buy',
              pre.qtyRounded,
              pre.pxRounded,
              {
                postOnly: true,
                reduceOnly: false,
                marginMode: f.marginMode,
                hedgeMode: !!f.hedgeMode,
                // takeProfitPrice: tpPxBuy,
              },
            );
            break; // Success
          } catch (err) {
            const msg = (err.message || '').toLowerCase();
            const isFundsError =
              msg.includes('insufficient') ||
              msg.includes('balance') ||
              msg.includes('account') ||
              msg.includes('funds') ||
              msg.includes('ab not enough') || 
              msg.includes('code 110007') || // Bybit
              msg.includes('code 51008');    // OKX

            if (isFundsError && retryLimit > 1) {
              console.log(
                `${C.yellow}${logPfx}Insufficient funds (err: ${err.message}). Reducing qty...${C.reset}`,
              );

              // Reduce quantity by ~5% (default) or 10% for Bybit/Funds errors to be safe
              // Bybit error 110007 "ab not enough" is stubborn, so we use 0.90 factor.
              const isBybit = venue.includes('bybit');
              const reductionFactor = isBybit ? 0.90 : 0.95;

              const currentCost = (pre.qtyRounded * pre.pxRounded) / leverage;
              // Direct ratio reduction
              let newQty = pre.qtyRounded * reductionFactor;
              
              // Round to step size
              if (stepSize && stepSize > 0) {
                 newQty = Math.floor(newQty / stepSize) * stepSize;
              }
              try { newQty = Number(ex.amountToPrecision(symbolResolved, newQty)); } catch {}
              
              let newCost = (newQty * pre.pxRounded) / leverage;

              // Check min constraints
              if (newQty < pre.minQty || newQty <= 0) {
                const minErr = `Cannot reduce further (newQty=${f6(newQty)} < minQty=${f6(pre.minQty)}). Insufficient funds for minimum order size.`;
                console.log(`${C.red}${logPfx}${minErr}${C.reset}`);
                throw new Error(`${minErr} Original error: ${msg}`);
              }
              
              // Ensure we didn't drop below minCost (if enforced)
              if (pre.isMinQtyForced && pre.minCost && (newQty * pre.pxRounded < pre.minCost)) {
                 const costErr = `Cannot reduce further (cost < minCost). Insufficient funds for minimum order value.`;
                 console.log(`${C.red}${logPfx}${costErr}${C.reset}`);
                 throw new Error(`${costErr} Original error: ${msg}`);
              }

              pre.qtyRounded = newQty;
              pre.needWalletUSD = newCost;
              console.log(
                `${logPfx}Retrying with qty=${pre.qtyRounded} (cost=${f2(newCost)})`,
              );
              retryLimit--;
              await sleep(500);
            } else {
              throw err; // Not a funds error or no retries left
            }
          }
        }

const venueOrderId = String(
  ord?.id ||
  ord?.orderId ||
  ord?.info?.orderId ||
  ord?.info?.order_id ||
  ''
);

        await Order.create({
          follower: f._id,
          signal: `tv-buy-${Date.now()}`,
          symbol: symbolResolved,
          side: 'buy',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          leverage,
          initialMargin: pre.needWalletUSD,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
        });
        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'buy',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });

        console.log(
          `${C.green}${logPfx}BUY ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(
            pre.pxRounded,
          )} TP rule: per-entry, agg>=5 (watcher)${C.reset}`,
        );
        okCount += 1;

        // Watch for fill and place TP (all exchanges)
        if (venueOrderId) {
          console.log(`${logPfx}Invoking TP watcher for order ${venueOrderId}`);
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'buy',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: strategy.tp_rules || 'per_entry',

                tpOffsetPct,
              });
            } catch (err) {
              console.log(
                `${C.dim}${logPfx}TP watcher error: ${err.message}${C.reset}`,
              );
            }
          })();
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'buy',
      limitPrice: limitPx,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/buy] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

// =====================================================
// /sell — TV OPEN_ORDER_SELL (per-entry TP + aggregate-on-5x)
// =====================================================

router.post('/sell', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const { limit_entry_sell } = await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = limit_entry_sell;
    }

    const tpOffsetPct = Number(strategy.config?.tpOffsetPct || 0.002); // Default 0.2%
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/sell][${venue}] follower=${f._id} `;

      // --- SPOT HANDLER ---
      if (f.accountType === 'spot') {
        try {
          await executeSpotSell({
            follower: f,
            strategy,
            price: limitPx,
            symbol,
            tvSymbol,
            logPfx
          });
          okCount += 1;
        } catch (e) {
          console.error(`${C.red}${logPfx}Spot sell error: ${e.message}${C.reset}`);
        }
        continue;
      }

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(
          `${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`,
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol ||
          'BTCUSDT';

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        // Increase buffer for Bybit to prevent 110007 errors
        const isBybit = venue.includes('bybit');
        const buffer = isBybit ? 0.90 : 0.95; 
        const safeAvailUSD = availUSD * buffer;
        
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, safeAvailUSD);

        console.log(`${logPfx} BUDGET CHECK: avail=${f2(availUSD)} safe=${f2(safeAvailUSD)} cap=${capitalUSD} lev=${leverage} walletCap=${f2(walletCap)}`);

        if (!(walletCap > 0)) {
          console.log(
            `${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD}, safe=${f2(safeAvailUSD)})${C.reset}`,
          );
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);

        // 🚨 STRICT COST CHECK & REDUCTION LOOP
        // Ensure final cost fits in safeAvailUSD
        let finalQty = pre.qtyRounded;
        let finalCost = (finalQty * limitPx) / leverage;
        
        // Get step size from market or fallback
        let stepSize = 0;
        if (mkt.precision?.amount) {
           stepSize = Number(mkt.precision.amount);
           if (ex.precisionMode === 0) stepSize = Math.pow(10, -stepSize); 
        }
        if (!stepSize || stepSize <= 0) stepSize = 0.001; 

        // Efficient reduction if cost > safeAvailUSD
        if (finalCost > safeAvailUSD && finalQty > 0) {
             console.log(`${logPfx} Reducing qty ${finalQty} (cost ${f2(finalCost)}) > safe ${f2(safeAvailUSD)}`);
             // Direct ratio reduction
             const ratio = safeAvailUSD / finalCost;
             finalQty = finalQty * ratio * 0.99; // 1% extra safety
             
             // Round to step size
             finalQty = Math.floor(finalQty / stepSize) * stepSize;
             try { finalQty = Number(ex.amountToPrecision(symbolResolved, finalQty)); } catch {}
             
             finalCost = (finalQty * limitPx) / leverage;
        }

        if (finalQty <= 0) {
           throw new Error(`Qty reduced to 0 (budget ${f2(safeAvailUSD)} too low for min qty)`);
        }
        
        // Update pre object for downstream usage
        pre.qtyRounded = finalQty;
        pre.needWalletUSD = finalCost;

        if (!pre.ok) {
          throw new Error(
            `Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          let errDetail = `Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)} (lev=${leverage})`;
          if (pre.isMinQtyForced) {
             errDetail += ` [Exchange Minimum Qty Requirement]`;
          }
          throw new Error(errDetail);
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        
        // Entry limit SELL
        const tpPxSell = Number(pre.pxRounded) * 0.998; // -0.2%
        
        let ord;
        let retryLimit = 3;

        while (retryLimit > 0) {
          try {
            ord = await placeLimitUnified(
              ex,
              venue,
              symbolResolved,
              'sell',
              pre.qtyRounded,
              pre.pxRounded,
              {
                postOnly: true,
                reduceOnly: false,
                marginMode: f.marginMode,
                hedgeMode: !!f.hedgeMode,
                //takeProfitPrice: tpPxSell,
              },
            );
            break; // Success
          } catch (err) {
            const msg = (err.message || '').toLowerCase();
            const isFundsError =
              msg.includes('insufficient') ||
              msg.includes('balance') ||
              msg.includes('account') ||
              msg.includes('funds') ||
              msg.includes('ab not enough') ||
              msg.includes('code 110007') || // Bybit
              msg.includes('code 51008');    // OKX

            if (isFundsError && retryLimit > 1) {
              console.log(
                `${C.yellow}${logPfx}Insufficient funds (err: ${err.message}). Reducing qty...${C.reset}`,
              );

              // Reduce quantity by ~5% (default) or 10% for Bybit/Funds errors to be safe
              // Bybit error 110007 "ab not enough" is stubborn, so we use 0.90 factor.
              const isBybit = venue.includes('bybit');
              const reductionFactor = isBybit ? 0.90 : 0.95;

              const currentCost = (pre.qtyRounded * pre.pxRounded) / leverage;
              // Direct ratio reduction
              let newQty = pre.qtyRounded * reductionFactor;
              
              // Round to step size
              if (stepSize && stepSize > 0) {
                 newQty = Math.floor(newQty / stepSize) * stepSize;
              }
              try { newQty = Number(ex.amountToPrecision(symbolResolved, newQty)); } catch {}
              
              let newCost = (newQty * pre.pxRounded) / leverage;

              // Check min constraints
              if (newQty < pre.minQty || newQty <= 0) {
                console.log(
                  `${C.red}${logPfx}Cannot reduce further (newQty=${newQty} < minQty=${pre.minQty}). Throwing original error.${C.reset}`,
                );
                throw err;
              }

              // Ensure we didn't drop below minCost (if enforced)
              if (pre.isMinQtyForced && pre.minCost && (newQty * pre.pxRounded < pre.minCost)) {
                 console.log(
                  `${C.red}${logPfx}Cannot reduce further (cost < minCost). Throwing original error.${C.reset}`,
                );
                throw err;
              }

              pre.qtyRounded = newQty;
              pre.needWalletUSD = newCost;
              console.log(
                `${logPfx}Retrying with qty=${pre.qtyRounded} (cost=${f2(newCost)})`,
              );
              retryLimit--;
              await sleep(500);
            } else {
              throw err; // Not a funds error or no retries left
            }
          }
        }

const venueOrderId = String(
  ord?.id ||
  ord?.orderId ||
  ord?.info?.orderId ||
  ord?.info?.order_id ||
  ''
);

        await Order.create({
          follower: f._id,
          signal: `tv-sell-${Date.now()}`,
          symbol: symbolResolved,
          side: 'sell',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          leverage,
          initialMargin: pre.needWalletUSD,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
        });
        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'sell',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });

        console.log(
          `${C.green}${logPfx}SELL ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(
            pre.pxRounded,
          )} TP rule: per-entry, agg>=5 (watcher)${C.reset}`,
        );
        okCount += 1;

        if (venueOrderId) {
          console.log(`${logPfx}Invoking TP watcher for order ${venueOrderId}`);
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'sell',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: strategy.tp_rules || 'per_entry',

                tpOffsetPct,
              });
            } catch (err) {
              console.log(
                `${C.dim}${logPfx}TP watcher error: ${err.message}${C.reset}`,
              );
            }
          })();
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'sell',
      limitPrice: limitPx,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/sell] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

//============================================================================
///buy sell per_entry
//============================================================================


router.post('/buy_per_entry', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
const strategy = await loadStrategyAndCheckSecret({
  secret,
  strategyId,
  strategyName,
});

console.log('[WEBHOOK] resolved strategy:', {
  id: strategy?._id?.toString(),
  name: strategy?.name,
});

if (!strategy) {
  throw new Error('Strategy not found or secret mismatch');
}


    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const { limit_entry_buy } = await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = limit_entry_buy;
    }

    const tpOffsetPct = 0.002; // +0.2%
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/buy][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(
          `${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`,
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol ||
          'BTCUSDT';

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);
        if (!(walletCap > 0)) {
          console.log(
            `${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD})${C.reset}`,
          );
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(
            `Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          throw new Error(
            `Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)}`,
          );
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });
// 🔑 TP for LONG = entry + 0.2%
const tpPxBuy = calcTpPrice({
  side: 'buy',
  entryPrice: pre.pxRounded,
  tpOffsetPct: 0.002,
  ex,
  symbol: symbolResolved,
});

        // Entry limit BUY (attempt inline TP where supported; watcher is always backup)
let ord;

// ================= BINANCE =================
if (venue.includes('binance')) {
  // Entry
  ord = await placeLimitUnified(
    ex,
    venue,
    symbolResolved,
    'buy',
    pre.qtyRounded,
    pre.pxRounded,
    {
      postOnly: true,
      reduceOnly: false,
      marginMode: f.marginMode,
      hedgeMode: !!f.hedgeMode,
    },
  );


}

// ================= BYBIT / OKX / BITGET =================
else {
  ord = await placeLimitUnified(
    ex,
    venue,
    symbolResolved,
    'buy',
    pre.qtyRounded,
    pre.pxRounded,
    {
      postOnly: true,
      reduceOnly: false,
      marginMode: f.marginMode,
      hedgeMode: !!f.hedgeMode,
      //takeProfitPrice: tpPxBuy, // 🔑 inline TP
    },
  );
}

const venueOrderId = String(
  ord?.id ||
  ord?.orderId ||
  ord?.info?.orderId ||
  ord?.info?.order_id ||
  ''
);

        await Order.create({
          follower: f._id,
          signal: `tv-buy-${Date.now()}`,
          symbol: symbolResolved,
          side: 'buy',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: { tpRules: 'per_entry' },
        });
        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'buy',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });
        console.log(
          `${C.green}${logPfx}BUY ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(
            pre.pxRounded,
          )} TP rule: per-entry (watcher)${C.reset}`,
        );
        okCount += 1;

        // Watch for fill and place TP (all exchanges)
        if (venueOrderId) {
          console.log(`${logPfx}Invoking TP watcher for order ${venueOrderId}`);
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'buy',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: 'per_entry',

                tpOffsetPct,
              });
            } catch (err) {
              console.log(
                `${C.dim}${logPfx}TP watcher error: ${err.message}${C.reset}`,
              );
            }
          })();
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'buy',
      limitPrice: limitPx,
      followersOk: okCount,
    });
    
  } catch (e) {
    console.error('[execWebhook/buy] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

router.post('/5_level_long', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let basePx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(basePx) || basePx <= 0) {
      const { prev1mClose } = await getPineEntryLevelsFromBinance(tvSymbol);
      basePx = prev1mClose;
    }

    const fibLevel = 0.747;
    const routeTpRuleRaw = normalizeTpRule(
      req.body?.tpRules || strategy.tp_rules || '5level_tp',
      '5level_tp',
    );
    const routeTpRules = routeTpRuleRaw === '3level_tp' ? '3level_tp' : '5level_tp';
    const tp3VolMode = resolveTp3VolModeAuto(
      { ...(strategy.config || {}), ...(req.body || {}) },
      strategy.config?.tp3DefaultMode ?? strategy.config?.tp3_default_mode ?? 'LV',
    );
    const tpPlanFib = resolveTpPlanFibLevels(
      { ...(strategy.config || {}), ...(req.body || {}) },
      tp3VolMode,
    );
    const tpOffsetPct =
      Number(
        strategy.config?.tpOffsetPct ??
          strategy.config?.tp_offset_pct ??
          strategy.config?.tpOffsetpct,
      ) || 0.002;
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/5_level_long][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(
          `${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`,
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol ||
          'BTCUSDT';

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const limitPxRaw = basePx * (1 - fibLevel * tpOffsetPct);
        const limitPx = (() => {
          try {
            return Number(ex.priceToPrecision(symbolResolved, limitPxRaw));
          } catch {
            return Number(limitPxRaw);
          }
        })();

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);
        if (!(walletCap > 0)) {
          console.log(
            `${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD})${C.reset}`,
          );
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(
            `Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          throw new Error(
            `Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)}`,
          );
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        const ord = await placeLimitUnified(
          ex,
          venue,
          symbolResolved,
          'buy',
          pre.qtyRounded,
          pre.pxRounded,
          {
            postOnly: true,
            reduceOnly: false,
            marginMode: f.marginMode,
            hedgeMode: !!f.hedgeMode,
          },
        );

        const venueOrderId = String(
          ord?.id ||
            ord?.orderId ||
            ord?.info?.orderId ||
            ord?.info?.order_id ||
            '',
        );

        await Order.create({
          follower: f._id,
          signal: `tv-5level-long-${Date.now()}`,
          symbol: symbolResolved,
          side: 'buy',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: { tpRules: routeTpRules, tp3VolMode, ...tpPlanFib },
        });
        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'buy',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });

        console.log(
          `${C.green}${logPfx}BUY ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(pre.pxRounded)} TP rule: ${routeTpRules}${C.reset}`,
        );
        okCount += 1;

        if (venueOrderId) {
          console.log(`${logPfx}Invoking TP watcher for order ${venueOrderId}`);
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'buy',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: routeTpRules,
                tpOffsetPct,
              });
            } catch (err) {
              console.log(
                `${C.dim}${logPfx}TP watcher error: ${err.message}${C.reset}`,
              );
            }
          })();
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'buy',
      limitPrice: basePx * (1 - fibLevel * tpOffsetPct),
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/5_level_long] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

router.post('/5_level_short', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let basePx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(basePx) || basePx <= 0) {
      const { prev1mClose } = await getPineEntryLevelsFromBinance(tvSymbol);
      basePx = prev1mClose;
    }

    const fibLevel = 0.747;
    const routeTpRuleRaw = normalizeTpRule(
      req.body?.tpRules || strategy.tp_rules || '5level_tp',
      '5level_tp',
    );
    const routeTpRules = routeTpRuleRaw === '3level_tp' ? '3level_tp' : '5level_tp';
    const tp3VolMode = resolveTp3VolModeAuto(
      { ...(strategy.config || {}), ...(req.body || {}) },
      strategy.config?.tp3DefaultMode ?? strategy.config?.tp3_default_mode ?? 'LV',
    );
    const tpPlanFib = resolveTpPlanFibLevels(
      { ...(strategy.config || {}), ...(req.body || {}) },
      tp3VolMode,
    );
    const tpOffsetPct =
      Number(
        strategy.config?.tpOffsetPct ??
          strategy.config?.tp_offset_pct ??
          strategy.config?.tpOffsetpct,
      ) || 0.002;
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/5_level_short][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(
          `${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`,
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol ||
          'BTCUSDT';

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const limitPxRaw = basePx * (1 + fibLevel * tpOffsetPct);
        const limitPx = (() => {
          try {
            return Number(ex.priceToPrecision(symbolResolved, limitPxRaw));
          } catch {
            return Number(limitPxRaw);
          }
        })();

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);
        if (!(walletCap > 0)) {
          console.log(
            `${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD})${C.reset}`,
          );
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(
            `Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          throw new Error(
            `Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)}`,
          );
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        const ord = await placeLimitUnified(
          ex,
          venue,
          symbolResolved,
          'sell',
          pre.qtyRounded,
          pre.pxRounded,
          {
            postOnly: true,
            reduceOnly: false,
            marginMode: f.marginMode,
            hedgeMode: !!f.hedgeMode,
          },
        );

        const venueOrderId = String(
          ord?.id ||
            ord?.orderId ||
            ord?.info?.orderId ||
            ord?.info?.order_id ||
            '',
        );

        await Order.create({
          follower: f._id,
          signal: `tv-5level-short-${Date.now()}`,
          symbol: symbolResolved,
          side: 'sell',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: { tpRules: routeTpRules, tp3VolMode, ...tpPlanFib },
        });
        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'sell',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });

        console.log(
          `${C.green}${logPfx}SELL ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(pre.pxRounded)} TP rule: ${routeTpRules}${C.reset}`,
        );
        okCount += 1;

        if (venueOrderId) {
          console.log(`${logPfx}Invoking TP watcher for order ${venueOrderId}`);
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'sell',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: routeTpRules,
                tpOffsetPct,
              });
            } catch (err) {
              console.log(
                `${C.dim}${logPfx}TP watcher error: ${err.message}${C.reset}`,
              );
            }
          })();
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'sell',
      limitPrice: basePx * (1 + fibLevel * tpOffsetPct),
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/5_level_short] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

router.post('/long_per_entry_tpsl2', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    console.log('[WEBHOOK] resolved strategy:', {
      id: strategy?._id?.toString(),
      name: strategy?.name,
    });

    if (!strategy) {
      throw new Error('Strategy not found or secret mismatch');
    }

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const { limit_entry_buy } = await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = limit_entry_buy;
    }

    const tpOffsetPct = 0.004;
    const slOffsetPct = 0.002;
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/long_tpsl][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(
          `${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`,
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol ||
          'BTCUSDT';

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);
        if (!(walletCap > 0)) {
          console.log(
            `${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD})${C.reset}`,
          );
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(
            `Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          throw new Error(
            `Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)}`,
          );
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        let ord;

        if (venue.includes('binance')) {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'buy',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        } else {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'buy',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        }

        const venueOrderId = String(
          ord?.id ||
          ord?.orderId ||
          ord?.info?.orderId ||
          ord?.info?.order_id ||
          ''
        );

        await Order.create({
          follower: f._id,
          signal: `tv-long-${Date.now()}`,
          symbol: symbolResolved,
          side: 'buy',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: { tpRules: 'per_entry', slOffsetPct },
        });
        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'buy',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });
        console.log(
          `${C.green}${logPfx}BUY ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(
            pre.pxRounded,
          )} TP/SL per-entry${C.reset}`,
        );
        okCount += 1;

        if (venueOrderId) {
          console.log(`${logPfx}Invoking TP/SL watcher for order ${venueOrderId}`);
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'buy',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: 'per_entry',
                tpOffsetPct,
                slOffsetPct,
              });
            } catch (err) {
              console.log(
                `${C.dim}${logPfx}TP/SL watcher error: ${err.message}${C.reset}`,
              );
            }
          })();
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'buy',
      limitPrice: limitPx,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/long_per_entry_tpsl] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

router.post('/long_per_entry_tpsl', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    console.log('[WEBHOOK] resolved strategy:', {
      id: strategy?._id?.toString(),
      name: strategy?.name,
    });

    if (!strategy) {
      throw new Error('Strategy not found or secret mismatch');
    }

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const { limit_entry_buy } = await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = limit_entry_buy;
    }

    const tpOffsetPct = 0.002;
    const slOffsetPct = 0.002;
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/long_tpsl][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(
          `${C.yellow}${logPfx}skip (no credits: ${creditBal})${C.reset}`,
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol ||
          'BTCUSDT';

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);
        if (!(walletCap > 0)) {
          console.log(
            `${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD})${C.reset}`,
          );
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(
            `Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          throw new Error(
            `Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)}`,
          );
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        let ord;

        if (venue.includes('binance')) {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'buy',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        } else {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'buy',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        }

        const venueOrderId = String(
          ord?.id ||
          ord?.orderId ||
          ord?.info?.orderId ||
          ord?.info?.order_id ||
          ''
        );

        await Order.create({
          follower: f._id,
          signal: `tv-long-${Date.now()}`,
          symbol: symbolResolved,
          side: 'buy',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: { tpRules: 'per_entry', slOffsetPct },
        });
        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'buy',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });
        console.log(
          `${C.green}${logPfx}BUY ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(
            pre.pxRounded,
          )} TP/SL per-entry${C.reset}`,
        );
        okCount += 1;

        if (venueOrderId) {
          console.log(`${logPfx}Invoking TP/SL watcher for order ${venueOrderId}`);
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'buy',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: 'per_entry',
                tpOffsetPct,
                slOffsetPct,
              });
            } catch (err) {
              console.log(
                `${C.dim}${logPfx}TP/SL watcher error: ${err.message}${C.reset}`,
              );
            }
          })();
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'buy',
      limitPrice: limitPx,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/long_per_entry_tpsl] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

async function handleObEntryRoute(req, res, side) {
  try {
    const {
      secret,
      strategyId,
      strategyName,
      symbol,
      price,
      obTop,
      obBot,
      atr,
      slBuffer,
      rr,
      structureTp,
      usePartial,
      partialPct,
      tpOffsetPct: tpOffsetPctInput,
      slOffsetPct: slOffsetPctInput,
    } = req.body || {};

    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const levels = await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = side === 'buy' ? levels.limit_entry_buy : levels.limit_entry_sell;
    }

    const tpOffsetPct = normalizePercentValue(
      readFiniteNumber(
        tpOffsetPctInput,
        strategy?.config?.tpOffsetPct,
        strategy?.config?.tp_offset_pct,
        0.002,
      ),
      0.002,
    );
    const slOffsetPct = normalizePercentValue(
      readFiniteNumber(
        slOffsetPctInput,
        strategy?.config?.slOffsetPct,
        strategy?.config?.sl_offset_pct,
        0.002,
      ),
      0.002,
    );

    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/${side}_ob][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(`${C.yellow}${logPfx}skip (no credits)${C.reset}`);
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol ||
          'BTCUSDT';

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);
        if (!(walletCap > 0)) {
          console.log(
            `${C.yellow}${logPfx}skip (no capital: cap=${capitalUSD}, avail=${availUSD})${C.reset}`,
          );
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;
        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(
            `Qty invalid (needWallet=${f2(pre.needWalletUSD)}, minQty=${pre.minQty}, minCost=${pre.minCost})`,
          );
        }
        if (pre.needWalletUSD > walletCap + 1e-9) {
          throw new Error(
            `Capital too small; need ${f2(pre.needWalletUSD)}, have ${f2(walletCap)}`,
          );
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        const ord = await placeLimitUnified(
          ex,
          venue,
          symbolResolved,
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

        const venueOrderId = String(
          ord?.id || ord?.orderId || ord?.info?.orderId || ord?.info?.order_id || '',
        );

        await Order.create({
          follower: f._id,
          signal: `tv-${side}-ob-${Date.now()}`,
          symbol: symbolResolved,
          side,
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: {
            tpRules: 'tp_ob',
            tpOffsetPct,
            slOffsetPct,
            obTop: Number.isFinite(Number(obTop)) ? Number(obTop) : undefined,
            obBot: Number.isFinite(Number(obBot)) ? Number(obBot) : undefined,
            atr: Number.isFinite(Number(atr)) ? Number(atr) : undefined,
            slBuffer: Number.isFinite(Number(slBuffer)) ? Number(slBuffer) : undefined,
            rr: Number.isFinite(Number(rr)) ? Number(rr) : undefined,
            structureTp: Number.isFinite(Number(structureTp))
              ? Number(structureTp)
              : undefined,
            usePartial:
              usePartial === false ||
              String(usePartial).toLowerCase() === 'false' ||
              Number(usePartial) === 0
                ? false
                : true,
            partialPct: Number.isFinite(Number(partialPct))
              ? Number(partialPct)
              : undefined,
            entryRef: Number(pre.pxRounded),
          },
        });

        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side,
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });

        okCount += 1;

        if (venueOrderId) {
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side,
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: 'tp_ob',
                tpOffsetPct,
                slOffsetPct,
              });
            } catch (err) {
              console.log(`${C.dim}${logPfx}TP/SL watcher error: ${err.message}${C.reset}`);
            }
          })();
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side,
      limitPrice: limitPx,
      followersOk: okCount,
      tpRules: 'tp_ob',
    });
  } catch (e) {
    const routeName = side === 'buy' ? 'long_ob' : 'short_ob';
    console.error(`[execWebhook/${routeName}] error:`, e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
}

router.post('/long_ob', async (req, res) => handleObEntryRoute(req, res, 'buy'));
router.post('/short_ob', async (req, res) => handleObEntryRoute(req, res, 'sell'));


// =====================================================
// /sell_per_entry 
// =====================================================

router.post('/sell_per_entry', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
const strategy = await loadStrategyAndCheckSecret({
  secret,
  strategyId,
  strategyName,
});
console.log('[WEBHOOK] resolved strategy:', {
  id: strategy?._id?.toString(),
  name: strategy?.name,
});

if (!strategy) {
  throw new Error('Strategy not found or secret mismatch');
}



    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const { limit_entry_sell } =
        await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = limit_entry_sell;
    }

    const tpOffsetPct = 0.002; // 0.2%
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/sell][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(`${logPfx}skip (no credits)`);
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol;

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);

        if (!(walletCap > 0)) {
          console.log(`${logPfx}skip (no capital)`);
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(`Qty invalid`);
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        // 🔑 TP for SHORT = entry - 0.2%
        const tpPxSell = calcTpPrice({
          side: 'sell',
          entryPrice: pre.pxRounded,
          tpOffsetPct,
          ex,
          symbol: symbolResolved,
        });

        let ord;

        // ================= BINANCE =================
        if (venue.includes('binance')) {
          // Entry
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'sell',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );

        }

        // ================= BYBIT / OKX / BITGET =================
        else {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'sell',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
             // takeProfitPrice: tpPxSell, // 🔑 inline TP
            },
          );
        }

        const venueOrderId = String(ord?.id || '');

        await Order.create({
          follower: f._id,
          signal: `tv-sell-${Date.now()}`,
          symbol: symbolResolved,
          side: 'sell',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: { tpRules: 'per_entry' },
        });

        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'sell',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });

        console.log(
          `${logPfx}SELL ${symbolResolved} qty=${pre.qtyRounded} @ ${pre.pxRounded} TP=${tpPxSell}`,
        );

        okCount += 1;

        // Watcher fallback
        if (venueOrderId) {
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'sell',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: 'per_entry',
                tpOffsetPct,
              });
            } catch (err) {
              console.log(`${logPfx}TP watcher error: ${err.message}`);
            }
          })();
        }
      } catch (e) {
        console.error(`${logPfx}error: ${e.message}`);
      }
    }

    return res.json({
      ok: true,
      side: 'sell',
      limitPrice: limitPx,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/sell] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

router.post('/short_per_entry_tpsl', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });
    console.log('[WEBHOOK] resolved strategy:', {
      id: strategy?._id?.toString(),
      name: strategy?.name,
    });

    if (!strategy) {
      throw new Error('Strategy not found or secret mismatch');
    }

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const { limit_entry_sell } =
        await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = limit_entry_sell;
    }

    const tpOffsetPct = 0.002;
    const slOffsetPct = 0.002;
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/short_tpsl][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(`${logPfx}skip (no credits)`);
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol;

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);

        if (!(walletCap > 0)) {
          console.log(`${logPfx}skip (no capital)`);
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(`Qty invalid`);
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        let ord;

        if (venue.includes('binance')) {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'sell',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        } else {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'sell',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        }

        const venueOrderId = String(ord?.id || '');

        await Order.create({
          follower: f._id,
          signal: `tv-short-${Date.now()}`,
          symbol: symbolResolved,
          side: 'sell',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: { tpRules: 'per_entry', slOffsetPct },
        });

        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'sell',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });

        console.log(
          `${logPfx}SELL ${symbolResolved} qty=${pre.qtyRounded} @ ${pre.pxRounded} TP/SL per-entry`,
        );

        okCount += 1;

        if (venueOrderId) {
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'sell',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: 'per_entry',
                tpOffsetPct,
                slOffsetPct,
              });
            } catch (err) {
              console.log(`${logPfx}TP/SL watcher error: ${err.message}`);
            }
          })();
        }
      } catch (e) {
        console.error(`${logPfx}error: ${e.message}`);
      }
    }

    return res.json({
      ok: true,
      side: 'sell',
      limitPrice: limitPx,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/short_per_entry_tpsl] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

router.post('/short_per_entry_tpsl2', async (req, res) => {
  try {
    const { secret, strategyId, strategyName, symbol, price } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });
    console.log('[WEBHOOK] resolved strategy:', {
      id: strategy?._id?.toString(),
      name: strategy?.name,
    });

    if (!strategy) {
      throw new Error('Strategy not found or secret mismatch');
    }

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol ||
      strategy?.config?.symbol ||
      strategy?.config?.tvSymbol ||
      'BTCUSDT';

    let limitPx = price != null ? Number(price) : NaN;
    if (!Number.isFinite(limitPx) || limitPx <= 0) {
      const { limit_entry_sell } =
        await getPineEntryLevelsFromBinance(tvSymbol);
      limitPx = limit_entry_sell;
    }

    const tpOffsetPct = 0.004;
    const slOffsetPct = 0.002;
    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/short_tpsl][${venue}] follower=${f._id} `;

      const wallet = await UserCredit.findOne({ user: f.user }).lean();
      const creditBal = Number(wallet?.balance || 0);
      if (creditBal <= 0) {
        console.log(`${logPfx}skip (no credits)`);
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
          strategy.config?.symbol ||
          strategy.config?.tvSymbol ||
          tvSymbol;

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);
        const mkt = ex.market(symbolResolved);

        const availUSD = await fetchAvailableUSD(ex, venue);
        const capitalUSD = Number(f.capitalUSD || 0);
        const leverage = Math.max(1, Math.min(125, Number(f.leverage || 1)));
        const walletCap = Math.min(capitalUSD, availUSD);

        if (!(walletCap > 0)) {
          console.log(`${logPfx}skip (no capital)`);
          continue;
        }

        const notional = walletCap * leverage;
        const qtyRaw = notional / limitPx;

        const pre = preCheckAndRound(mkt, limitPx, qtyRaw, leverage, ex);
        if (!pre.ok) {
          throw new Error(`Qty invalid`);
        }

        await setTradingMode(ex, venue, symbolResolved, {
          leverage,
          marginMode: f.marginMode || 'cross',
          hedgeMode: !!f.hedgeMode,
        });

        let ord;

        if (venue.includes('binance')) {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'sell',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        } else {
          ord = await placeLimitUnified(
            ex,
            venue,
            symbolResolved,
            'sell',
            pre.qtyRounded,
            pre.pxRounded,
            {
              postOnly: true,
              reduceOnly: false,
              marginMode: f.marginMode,
              hedgeMode: !!f.hedgeMode,
            },
          );
        }

        const venueOrderId = String(ord?.id || '');

        await Order.create({
          follower: f._id,
          signal: `tv-short-${Date.now()}`,
          symbol: symbolResolved,
          side: 'sell',
          type: 'limit',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          reduceOnly: false,
          venueOrderId,
          status: 'submitted',
          tag: 'entry',
          meta: { tpRules: 'per_entry', slOffsetPct },
        });

        await logTradeEvent({
          strategyId: strategy._id,
          followerId: f._id,
          venue,
          symbol: symbolResolved,
          event: 'entry_submitted',
          side: 'sell',
          qty: pre.qtyRounded,
          price: pre.pxRounded,
          orderId: venueOrderId,
          logPfx,
        });

        console.log(
          `${logPfx}SELL ${symbolResolved} qty=${pre.qtyRounded} @ ${pre.pxRounded} TP/SL per-entry`,
        );

        okCount += 1;

        if (venueOrderId) {
          (async () => {
            try {
              await watchFillAndPlaceTp({
                venue,
                credentials: {
                  apiKey: exAcc.apiKey,
                  apiSecret: exAcc.apiSecret,
                  apiPass: exAcc.apiPass,
                },
                symbol: symbolResolved,
                side: 'sell',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules: 'per_entry',
                tpOffsetPct,
                slOffsetPct,
              });
            } catch (err) {
              console.log(`${logPfx}TP/SL watcher error: ${err.message}`);
            }
          })();
        }
      } catch (e) {
        console.error(`${logPfx}error: ${e.message}`);
      }
    }

    return res.json({
      ok: true,
      side: 'sell',
      limitPrice: limitPx,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/short_per_entry_tpsl] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

// =====================================================
// /buy_filled — explicit TP placement after BUY fill (optional backup)
// Body: { secret, strategyId|strategyName, symbol?, entryPrice, qty?, tpPct? }
// =====================================================

router.post('/buy_filled', async (req, res) => {
  try {
    const {
      secret,
      strategyId,
      strategyName,
      symbol,        // optional TV symbol override
      entryPrice,    // required
      qty,           // optional (per-entry). If absent, uses current long position size.
      tpPct,         // optional e.g. 0.002
    } = req.body || {};

    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    if (!Number.isFinite(Number(entryPrice)) || Number(entryPrice) <= 0) {
      return res.status(400).json({
        error: 'entryPrice is required and must be > 0',
      });
    }

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol || strategy?.config?.symbol || strategy?.config?.tvSymbol || 'BTCUSDT';
    const tpOffsetPct = Number.isFinite(tpPct) ? Number(tpPct) : 0.002;

    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/buy_filled][${venue}] follower=${f._id} `;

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
          tvSymbol;

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);

        // Determine quantity: prefer request qty; else use position size (long)
        let tpQty = Number(qty || 0);
        if (!(tpQty > 0) && ex.fetchPositions) {
          try {
            const poss = await ex.fetchPositions([symbolResolved]);
            if (Array.isArray(poss) && poss.length) {
              const pos = poss.find((p) => {
                const s = (p.side || '').toLowerCase();
                const sym = (p.symbol || p.info?.symbol || '').toUpperCase();
                if (sym !== symbolResolved.toUpperCase()) return false;
                if (s) return s === 'long';
                const contracts = Number(p.contracts || p.positionAmt || 0);
                return contracts > 0;
              });
              if (pos) {
                tpQty = Math.abs(Number(pos.contracts || pos.positionAmt || 0)) || 0;
              }
            }
          } catch (_) {}
        }

        if (!(tpQty > 0)) {
          console.log(
            `${C.dim}${logPfx}skip — qty not provided and no long position found${C.reset}`,
          );
          continue;
        }

        console.log(
          `${C.cyan}${logPfx}manual TP request LONG entryPx=${entryPrice} qty=${tpQty} offset=${(
            tpOffsetPct * 100
          ).toFixed(3)}%${C.reset}`,
        );

        const tpOrder = await placeImmediateReduceOnlyTpUnified(
          ex,
          venue,
          symbolResolved,
          'buy', // long entry
          Number(entryPrice),
          tpQty,
          tpOffsetPct,
          {
            hedgeMode: !!f.hedgeMode,
            marginMode: f.marginMode || 'cross',
          },
        );

        if (tpOrder) {
          okCount += 1;
          const tpPx = Number(entryPrice) * (1 + tpOffsetPct);
          console.log(
            `${C.green}${logPfx}TP placed SELL qty=${tpQty} @ ~${f2(tpPx)} (+${(
              tpOffsetPct * 100
            ).toFixed(3)}%)${C.reset}`,
          );
          try {
            await Order.create({
              follower: f._id,
              signal: `tv-buyfilled-tp-${Date.now()}`,
              symbol: symbolResolved,
              side: 'sell',
              type: 'limit',
              qty: tpQty,
              price: tpPx,
              reduceOnly: true,
              venueOrderId: String(tpOrder.id || tpOrder.orderId || ''),
              status: 'submitted',
              tag: 'tp',
              meta: { entryPrice: Number(entryPrice), tpOffsetPct },
            });
            await logTradeEvent({
              strategyId: strategy._id,
              followerId: f._id,
              venue,
              symbol: symbolResolved,
              event: 'tp_submitted',
              side: 'sell',
              qty: tpQty,
              price: tpPx,
              orderId: String(tpOrder.id || tpOrder.orderId || ''),
              logPfx,
            });
          } catch (_) {}
        } else {
          console.log(
            `${C.red}${logPfx}TP placement failed/skipped (manual buy_filled)${C.reset}`,
          );
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'buy',
      tpPct: tpOffsetPct,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/buy_filled] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

// =====================================================
// /sell_filled — explicit TP placement after SELL fill (optional backup)
// Body: { secret, strategyId|strategyName, symbol?, entryPrice, qty?, tpPct? }
// =====================================================

router.post('/sell_filled', async (req, res) => {
  try {
    const {
      secret,
      strategyId,
      strategyName,
      symbol,        // optional TV symbol override
      entryPrice,    // required
      qty,           // optional (per-entry). If absent, uses current short position size.
      tpPct,         // optional e.g. 0.002
    } = req.body || {};

    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    if (!Number.isFinite(Number(entryPrice)) || Number(entryPrice) <= 0) {
      return res.status(400).json({
        error: 'entryPrice is required and must be > 0',
      });
    }

    const followers = await Follower.find({
      strategy: strategy._id,
      enabled: true,
      live: true,
    }).populate('exchangeAccount').lean();

    if (!followers.length) {
      return res.json({ ok: true, routed: 0, msg: 'No live followers' });
    }

    const tvSymbol =
      symbol || strategy?.config?.symbol || strategy?.config?.tvSymbol || 'BTCUSDT';
    const tpOffsetPct = Number.isFinite(tpPct) ? Number(tpPct) : 0.002;

    let okCount = 0;

    for (const f of followers) {
      const exAcc = f.exchangeAccount;
      if (!exAcc || exAcc.enabled === false) continue;

      const venue = (exAcc.venue || '').toLowerCase();
      const logPfx = `[TV/sell_filled][${venue}] follower=${f._id} `;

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
          tvSymbol;

        const symbolResolved = resolveMarketSymbol(ex, venue, baseSym);

        // Determine quantity: prefer request qty; else use position size (short)
        let tpQty = Number(qty || 0);
        if (!(tpQty > 0) && ex.fetchPositions) {
          try {
            const poss = await ex.fetchPositions([symbolResolved]);
            if (Array.isArray(poss) && poss.length) {
              const pos = poss.find((p) => {
                const s = (p.side || '').toLowerCase();
                const sym = (p.symbol || p.info?.symbol || '').toUpperCase();
                if (sym !== symbolResolved.toUpperCase()) return false;
                if (s) return s === 'short';
                const contracts = Number(p.contracts || p.positionAmt || 0);
                return contracts < 0;
              });
              if (pos) {
                tpQty = Math.abs(Number(pos.contracts || pos.positionAmt || 0)) || 0;
              }
            }
          } catch (_) {}
        }

        if (!(tpQty > 0)) {
          console.log(
            `${C.dim}${logPfx}skip — qty not provided and no short position found${C.reset}`,
          );
          continue;
        }

        console.log(
          `${C.cyan}${logPfx}manual TP request SHORT entryPx=${entryPrice} qty=${tpQty} offset=${(
            tpOffsetPct * 100
          ).toFixed(3)}%${C.reset}`,
        );

        const tpOrder = await placeImmediateReduceOnlyTpUnified(
          ex,
          venue,
          symbolResolved,
          'sell', // short entry
          Number(entryPrice),
          tpQty,
          tpOffsetPct,
          {
            hedgeMode: !!f.hedgeMode,
            marginMode: f.marginMode || 'cross',
          },
        );

        if (tpOrder) {
          okCount += 1;
          const tpPx = Number(entryPrice) * (1 - tpOffsetPct);
          console.log(
            `${C.green}${logPfx}TP placed BUY qty=${tpQty} @ ~${f2(tpPx)} (-${(
              tpOffsetPct * 100
            ).toFixed(3)}%)${C.reset}`,
          );
          try {
            await Order.create({
              follower: f._id,
              signal: `tv-sellfilled-tp-${Date.now()}`,
              symbol: symbolResolved,
              side: 'buy',
              type: 'limit',
              qty: tpQty,
              price: tpPx,
              reduceOnly: true,
              venueOrderId: String(tpOrder.id || tpOrder.orderId || ''),
              status: 'submitted',
              tag: 'tp',
              meta: { entryPrice: Number(entryPrice), tpOffsetPct },
            });
            await logTradeEvent({
              strategyId: strategy._id,
              followerId: f._id,
              venue,
              symbol: symbolResolved,
              event: 'tp_submitted',
              side: 'buy',
              qty: tpQty,
              price: tpPx,
              orderId: String(tpOrder.id || tpOrder.orderId || ''),
              logPfx,
            });
          } catch (_) {}
        } else {
          console.log(
            `${C.red}${logPfx}TP placement failed/skipped (manual sell_filled)${C.reset}`,
          );
        }
      } catch (e) {
        console.error(`${C.red}${logPfx}error: ${e.message}${C.reset}`);
      }
    }

    return res.json({
      ok: true,
      side: 'sell',
      tpPct: tpOffsetPct,
      followersOk: okCount,
    });
  } catch (e) {
    console.error('[execWebhook/sell_filled] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

// =====================================================
// /cancel_buy  — TV BUY_CANCELED
// =====================================================

router.post('/cancel_buy', async (req, res) => {
  try {
    const { secret, strategyId, strategyName } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    console.log(
      `${C.yellow}[execWebhook/cancel_buy] ${getStrategyLogContext(strategy, req.body)} cancel BUY side${C.reset}`,
    );
    await cancelSideForStrategyFollowers(strategy, 'buy');

    return res.json({ ok: true, canceledSide: 'buy' });
  } catch (e) {
    console.error('[execWebhook/cancel_buy] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

// =====================================================
// /cancel_sell — TV SELL_CANCELED
// =====================================================

router.post('/cancel_sell', async (req, res) => {
  try {
    const { secret, strategyId, strategyName } = req.body || {};
    const strategy = await loadStrategyAndCheckSecret({
      secret,
      strategyId,
      strategyName,
    });

    console.log(
      `${C.yellow}[execWebhook/cancel_sell] ${getStrategyLogContext(strategy, req.body)} cancel SELL side${C.reset}`,
    );
    await cancelSideForStrategyFollowers(strategy, 'sell');

    return res.json({ ok: true, canceledSide: 'sell' });
  } catch (e) {
    console.error('[execWebhook/cancel_sell] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

export default router;
