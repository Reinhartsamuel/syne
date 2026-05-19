// src/execWebhook.js
import express from 'express';
import ccxt from 'ccxt';

import {
  Strategy,
  StrategyState,
  Follower,
  Order,
  UserCredit,
} from './models.js';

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
} from './adapters/ccxtUnified.js';
import { logTradeEvent } from './services/tradeLogger.js';
import { watchTpFillAndFinalize } from './services/watchTpFillAndFinalize.js';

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

  // previous closed 5m
  const o5 = await binanceRef.fetchOHLCV(binanceSymbol, '5m', undefined, 3);
  if (!o5 || o5.length < 2) throw new Error('not-enough-5m-candles (binance 5m)');
  const prev = o5[o5.length - 2];
  const prev5Close = prev[4];

  const limit_entry_buy = prev5Close * (1 - ATR4H_percent / 100);
  const limit_entry_sell = prev5Close * (1 + ATR4H_percent / 100);

  return {
    ATR4H_percent,
    last4hClose,
    prev5Close,
    limit_entry_buy,
    limit_entry_sell,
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
        const reduceOnly = (o.info?.reduceOnly ?? o.reduceOnly) === true;
        if (reduceOnly) continue;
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
          reduceOnly: true,
          venueOrderId: String(tpOrd.id || tpOrd.orderId || ''),
          status: 'submitted',
          tag: 'tp',
          meta: { aggregate: true, threshold, avgEntry, tpOffsetPct },
        });
        await logTradeEvent({
          strategyId: undefined,
          followerId,
          venue,
          symbol,
          event: 'tp_submitted',
          side: side === 'buy' ? 'sell' : 'buy',
          qty: totalQty,
          price: side === 'buy' ? avgEntry * (1 + tpOffsetPct) : avgEntry * (1 - tpOffsetPct),
          orderId: String(tpOrd.id || tpOrd.orderId || ''),
          logPfx,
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

async function watchFillAndPlaceTp({
  venue,
  credentials,
  symbol,
  side,          // 'buy' for long entry, 'sell' for short entry
  orderId,
  entryPrice,    // limit price we submitted
  qty,           // submitted qty
  hedgeMode,
  marginMode,
  logPfx,
  followerId,
  strategyId,
  tpRules,
  tpOffsetPct = 0.002,
}) {
  const id = (venue || '').toLowerCase();
  const POLL_INTERVAL_MS = 60_000;      // 1 minute
  const MAX_WATCH_MS = 48 * 60 * 60 * 1000;  // 48 hours

  console.log(
    `${C.cyan}${logPfx}TP watcher START venue=${id} symbol=${symbol} orderId=${orderId} side=${side} qty=${qty} tpOffset=${(tpOffsetPct * 100).toFixed(
      3,
    )}%${C.reset}`,
  );

  let ex;
  try {
    ex = getClient(venue, credentials);
    await loadMarkets(ex);
  } catch (e) {
    console.log(`${C.dim}${logPfx}TP watcher init failed: ${e.message}${C.reset}`);
    return;
  }

  const effectiveTpRules = tpRules === 'aggregated' ? 'aggregated' : 'per_entry';
  const deadline = Date.now() + MAX_WATCH_MS;

  while (Date.now() < deadline) {
    try {
      // Try to locate the order and its status
      let o = null;

      try {
        o = await ex.fetchOrder(orderId, symbol);
      } catch (_) {
        const open = await ex.fetchOpenOrders(symbol).catch(() => []);
        o = (open || []).find((x) => String(x.id) === String(orderId)) || null;
        if (!o) {
          const closed = await ex.fetchClosedOrders(symbol, undefined, 200).catch(() => []);
          o = (closed || []).find((x) => String(x.id) === String(orderId)) || null;
        }
      }

      if (!o) {
        console.log(
          `${C.dim}${logPfx}TP watcher poll: order not found yet, wait…${C.reset}`,
        );
        await sleep(POLL_INTERVAL_MS);
        continue;
      }

      const st = String(o.status || '').toLowerCase();
      const filled = Number(o.filled ?? 0);

      console.log(
        `${C.dim}${logPfx}TP watcher poll: status=${st} filled=${filled} / targetQty=${qty}${C.reset}`,
      );

      if (/(canceled|cancelled|rejected|expired)/i.test(st)) {
        console.log(
          `${C.dim}${logPfx}TP watcher: order ${orderId} ended (${st}), skip TP${C.reset}`,
        );
        return;
      }

      if (st === 'closed' || st === 'filled' || filled >= qty * 0.99) {
        // interpret the actual fill price
        const ordType = String(o.type || o.info?.orderType || '').toLowerCase();
        const isLimit = ordType.includes('limit');
        let fillPx = 0;
        if (isLimit) {
          fillPx = Number(o.price ?? 0);
          if (!(fillPx > 0)) fillPx = Number(entryPrice);
          if (!(fillPx > 0)) fillPx = Number(o.average ?? o.avgPrice ?? 0);
        } else {
          fillPx = Number(o.average ?? o.avgPrice ?? 0);
          if (!(fillPx > 0)) fillPx = Number(o.price ?? 0);
          if (!(fillPx > 0)) fillPx = Number(entryPrice);
        }

        const useQty = filled > 0 ? filled : qty;

        console.log(
          `${C.cyan}${logPfx}TP watcher: order FILLED orderId=${orderId} fillPx=${fillPx} qty=${useQty}${C.reset}`,
        );

        // Mark entry order as filled in DB
        try {
          await Order.updateOne(
            { follower: followerId, venueOrderId: String(orderId) },
            {
              $set: {
                status: 'filled',
                filledAt: new Date(),
                filledQty: useQty,
                filledPrice: fillPx,
              },
            },
          );
        } catch (_) {}

        await logTradeEvent({
          strategyId,
          followerId,
          venue,
          symbol,
          event: 'entry_filled',
          side,
          qty: useQty,
          price: fillPx,
          orderId,
          logPfx,
        });

        if (tpRules === '5level_tp') {
          const lockedEntry = await Order.findOneAndUpdate(
            { venueOrderId: String(orderId), 'meta.tpLock': { $ne: true } },
            { $set: { 'meta.tpLock': true } },
          );

          if (!lockedEntry) {
            console.log(`${logPfx}TP already locked, skipping 5level_tp`);
            return;
          }

          const fibLevels = [0, 0.364, -0.15, -0.53, -0.747];
          const sizePercents = [0.25, 0.25, 0.2, 0.15, 0.15];
          const direction = side === 'buy' ? 1 : -1;
          const tpSide = side === 'buy' ? 'sell' : 'buy';
          let remainingQty = Number(useQty);
          let placedCount = 0;
          const entryPxForTp =
            Number.isFinite(fillPx) && fillPx > 0 ? fillPx : entryPrice;

          for (let i = 0; i < fibLevels.length; i += 1) {
            const pct = sizePercents[i] || 0;
            const tpQty =
              i === fibLevels.length - 1
                ? remainingQty
                : Number(useQty) * pct;
            remainingQty -= tpQty;
            if (!(tpQty > 0)) continue;

            const rawPx =
              Number(entryPxForTp) * (1 + direction * tpOffsetPct * fibLevels[i]);
            const tpPx = (() => {
              try {
                return Number(ex.priceToPrecision(symbol, rawPx));
              } catch {
                return Number(rawPx);
              }
            })();

            try {
              const tpOrd = await placeLimitUnified(
                ex,
                venue,
                symbol,
                tpSide,
                tpQty,
                tpPx,
                {
                  postOnly: false,
                  reduceOnly: true,
                  marginMode,
                  hedgeMode,
                },
              );
              const venueOrderId = String(tpOrd?.id || tpOrd?.orderId || tpOrd?.order_id || '');
              if (venueOrderId) {
                placedCount += 1;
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
                  meta: { entryPrice: Number(entryPxForTp), tpOffsetPct, fibLevel: fibLevels[i], sizePct: pct },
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
                    entryPrice: entryPxForTp,
                    qty: tpQty,
                    logPfx,
                  });
                } catch (_) {}
              }
            } catch (e) {
              console.log(`${logPfx}TP 5level failed: ${e.message}`);
            }
          }

          if (placedCount === 0) {
            await Order.updateOne(
              { venueOrderId: String(orderId) },
              { $unset: { 'meta.tpLock': 1 } },
            );
          }

          console.log(`${logPfx}TP placed 5level_tp qty=${useQty} entry=${entryPxForTp}`);
          return;
        }

        // Compute target TP limit price for the filled entry (0.2% move by default)
        const tpTargetPx =
          side === 'buy'
            ? Number(fillPx) * (1 + tpOffsetPct)
            : Number(fillPx) * (1 - tpOffsetPct);

        console.log(
          `${C.cyan}${logPfx}TP watcher: placing per-entry TP targetPx=${tpTargetPx} side=${
            side === 'buy' ? 'sell' : 'buy'
          }${C.reset}`,
        );

        // Place per-entry TP (separate order)
        const entryPxForTp =
          Number.isFinite(fillPx) && fillPx > 0 ? fillPx : entryPrice;
        const tpOrd = await placeImmediateReduceOnlyTpUnified(
          ex,
          venue,
          symbol,
          side,
          entryPxForTp,
          useQty,
          tpOffsetPct,
          { hedgeMode, marginMode },
        );

        if (tpOrd) {
          console.log(
            `${C.green}${logPfx}TP watcher: per-entry TP placed qty=${useQty} id=${
              tpOrd.id || tpOrd.orderId
            }${C.reset}`,
          );
          // Persist the TP order so PNL charger can bill it later
          let savedTp;
          try {
            savedTp = await Order.create({
              follower: followerId,
              signal: `tp-${Date.now()}`,
              symbol,
              side: side === 'buy' ? 'sell' : 'buy', // TP side is opposite
              type: 'limit',
              qty: useQty,
              price: tpTargetPx,
              reduceOnly: true,
              venueOrderId: String(tpOrd.id || tpOrd.orderId || ''),
              status: 'submitted',
              tag: 'tp',
              meta: {
                entryPrice: Number(fillPx),
                tpOffsetPct,
              },
            });
            // Link TP to Entry Order
            if (savedTp) {
                await Order.updateOne({ venueOrderId: String(orderId) }, { linkedTp: savedTp._id });
            }
          } catch (_) {}

          await logTradeEvent({
            strategyId,
            followerId,
            venue,
            symbol,
            event: 'tp_submitted',
            side: side === 'buy' ? 'sell' : 'buy',
            qty: useQty,
            price: tpTargetPx,
            orderId: String(tpOrd.id || tpOrd.orderId || ''),
            logPfx,
          });
          try {
            watchTpFillAndFinalize({
              ex,
              venue,
              symbol,
              tpOrderId: tpOrd.id || tpOrd.orderId,
              followerId,
              strategyId,
              side,
              entryPrice: entryPxForTp,
              qty: useQty,
              logPfx,
            });
          } catch (_) {}
        } else {
          console.log(
            `${C.red}${logPfx}TP watcher: per-entry TP FAILED or skipped${C.reset}`,
          );
        }

        // If enough entries accumulated -> switch to single TP for full position
        if (effectiveTpRules === 'aggregated') {
          await maybeAggregateTpAfterX({
            ex,
            venue,
            followerId,
            symbol,
            side,
            hedgeMode,
            marginMode,
            tpOffsetPct,
            threshold: 5,
            logPfx,
          });
        }

        console.log(
          `${C.cyan}${logPfx}TP watcher DONE for order ${orderId}${C.reset}`,
        );
        return;
      }
    } catch (e) {
      if (process.env.CUAN_DEBUG === 'true') {
        console.log(
          `${C.dim}${logPfx}TP watcher poll error: ${e.message}${C.reset}`,
        );
      }
    }
    await sleep(POLL_INTERVAL_MS);
  }

  console.log(`${C.dim}${logPfx}TP watcher TIMEOUT for order ${orderId}${C.reset}`);
}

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

        // Entry limit BUY (attempt inline TP where supported; watcher is always backup)
        const tpPxBuy = Number(pre.pxRounded) * 1.002; // +0.2%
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
            marginMode: f.marginMode || 'cross',
            hedgeMode: !!f.hedgeMode,
          },
        );

        const venueOrderId = String(ord?.id || ord?.orderId || '');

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

        const tpRules =
          f.tp_rules ||
          strategy.tp_rules ||
          strategy.config?.tp_rules ||
          'per_entry';

        console.log(
          `${C.green}${logPfx}BUY ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(
            pre.pxRounded,
          )} TP rule: ${tpRules}${C.reset}`,
        );
        okCount += 1;

        // Watch for fill and place TP (all exchanges)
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
                side: 'buy',
                orderId: venueOrderId,
                entryPrice: pre.pxRounded,
                qty: pre.qtyRounded,
                hedgeMode: !!f.hedgeMode,
                marginMode: f.marginMode || 'cross',
                logPfx,
                followerId: f._id,
                strategyId: strategy._id,
                tpRules,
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

        // Entry limit SELL
        const tpPxSell = Number(pre.pxRounded) * 0.998; // -0.2%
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
            marginMode: f.marginMode || 'cross',
            hedgeMode: !!f.hedgeMode,
          },
        );

        const venueOrderId = String(ord?.id || ord?.orderId || '');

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

        const tpRules =
          f.tp_rules ||
          strategy.tp_rules ||
          strategy.config?.tp_rules ||
          'per_entry';

        console.log(
          `${C.green}${logPfx}SELL ${symbolResolved} qty=${f6(
            pre.qtyRounded,
          )} @ ${f2(
            pre.pxRounded,
          )} TP rule: ${tpRules}${C.reset}`,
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
                tpRules,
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
      `${C.yellow}[execWebhook/cancel_buy] "${strategy.name}" cancel BUY side${C.reset}`,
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
      `${C.yellow}[execWebhook/cancel_sell] "${strategy.name}" cancel SELL side${C.reset}`,
    );
    await cancelSideForStrategyFollowers(strategy, 'sell');

    return res.json({ ok: true, canceledSide: 'sell' });
  } catch (e) {
    console.error('[execWebhook/cancel_sell] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

export default router;
