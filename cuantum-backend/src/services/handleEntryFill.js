// src/services/handleEntryFill.js
// Detached fill handler — runs as a fire-and-forget promise so the main
// runner loop never blocks waiting for an order to fill.
//
// All external dependencies are injected via the parameter object.
// This keeps the function trivially testable with zero module mocking.

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  red: '\x1b[31m',
};

const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';

/**
 * Strict resolver for the TP rules that have a real engine implementation
 * (services/watchFillAndPlaceTp.js). Returns null for everything else — notably
 * `per_entry`, `aggregated` and unknown/garbage values — so the pre-existing code
 * paths keep handling those exactly as they did before.
 */
function resolveTpEngineRule(value) {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (raw === '3_level_tp' || raw === '3level_tp') return '3level_tp';
  if (raw === '5_level_tp' || raw === '5level_tp') return '5level_tp';
  if (raw === 'tp_ob') return 'tp_ob';
  return null;
}

export async function handleEntryFill({
  ex, venue, symbol, side, orderId,
  pre, f, strategy, tp_rules,
  marginMode, hedgeMode,
  logPfx,
  credentials,
  tpOffsetPct,
  slOffsetPct,
  // ---- grid ATR extras (undefined for non-grid entries — behavior unchanged) ----
  gridMeta,        // entry Order meta.grid ({base, leg, side, mode, venue, ...})
  gridTpOffsetPct, // ATR-based per-leg TP offset as a fraction (e.g. 0.0048)
  gridSlOffsetPct, // ATR-based per-leg SL offset as a fraction (0/undefined = off)
  // ---- injected dependencies ----
  _awaitFilled,
  _cancelPendingEntriesOfSide,
  _handlePerEntryTP,
  _placeImmediateReduceOnlyTpUnified,
  _placeImmediateReduceOnlySlUnified,
  _watchFillAndPlaceTp,
  _logTradeEvent,
  _noteFill,
  _maybeAdjustTpAfterN,
  _Order,
}) {
  try {
    const fillResult = await _awaitFilled(ex, symbol, orderId, {
      timeoutMs: 90_000,
      pollMs: 1500,
    });

    // Handle timeout case: order not filled within 90s
    // Return early but register the order for later reconciliation
    if (fillResult && fillResult.filled === false) {
      console.log(
        `${C.yellow}[FillTimeout]${logPfx}order ${orderId} not filled within 90s — will be picked up by reconcileGridLegs${C.reset}`,
      );
      // Update order doc to track timeout for grid reconciliation
      if (gridMeta) {
        try {
          await _Order.updateOne(
            { venueOrderId: String(orderId) },
            { $set: { 'meta.grid.timeoutAt': Date.now(), status: 'pending' } },
          );
        } catch (_) {}
      }
      return;
    }

    const filled = fillResult;

    const opposite = side === 'buy' ? 'sell' : 'buy';
    // Grid legs coexist by design (a neutral ladder holds buy AND sell legs),
    // so the V2/V3 "opposite side won, cancel it" rule does not apply to grids.
    if (!gridMeta) {
      await _cancelPendingEntriesOfSide(ex, symbol, opposite);
    }

    const avgFilledPx = Number(filled?.average ?? filled?.price ?? pre.pxRounded);
    const filledQty = Number(filled?.amount ?? filled?.filled ?? pre.qtyRounded);

    if (Number.isFinite(avgFilledPx) && filledQty > 0) {
      const effectiveTpRules = tp_rules === 'aggregated' ? 'per_entry' : tp_rules;
      const engineRule = resolveTpEngineRule(tp_rules);

      // ---- Grid ATR legs (gridMeta set by the grid section in runner.js) ----
      // A grid leg has exactly ONE exit: a single reduce-only TP at the leg's
      // ATR-based offset (gridTpOffsetPct), plus an optional reduce-only SL
      // (gridSlOffsetPct, 0 = off). Multi-level TP engines do not apply to
      // grids — each leg carries its own TP/SL.
      if (gridMeta) {
        const gTp = Number(gridTpOffsetPct) > 0 ? Number(gridTpOffsetPct) : 0;
        const gSl = Number(gridSlOffsetPct) > 0 ? Number(gridSlOffsetPct) : 0;
        const exitSide = side === 'buy' ? 'sell' : 'buy';

        if (gTp > 0) {
          const tpOk = await _placeImmediateReduceOnlyTpUnified(
            ex, venue, symbol, side, avgFilledPx, filledQty, gTp,
            { hedgeMode: !!f.hedgeMode, marginMode: marginMode || 'cross' },
          );
          if (tpOk) {
            const tpPrice =
              tpOk.price ||
              tpOk.stopPrice ||
              (side === 'buy' ? avgFilledPx * (1 + gTp) : avgFilledPx * (1 - gTp));
            const tpDoc = await _Order.create({
              follower: f._id,
              strategy: strategy?._id,
              signal: `tp-${Date.now()}-${side}`,
              symbol,
              side: exitSide,
              type: 'limit',
              qty: filledQty,
              price: tpPrice,
              reduceOnly: true,
              venueOrderId: String(tpOk.id || tpOk.orderId || ''),
              status: 'open',
              tag: 'tp',
              meta: { linkedEntryId: String(orderId), tpOffsetPct: gTp, grid: gridMeta },
            });
            await _Order.updateOne(
              { venueOrderId: String(orderId) },
              { $set: { linkedTp: tpDoc._id } },
            );
            await _logTradeEvent({
              strategyId: strategy._id,
              followerId: f._id,
              venue,
              symbol,
              event: 'tp_submitted',
              side: exitSide,
              qty: filledQty,
              price: tpPrice,
              orderId: String(tpOk.id || tpOk.orderId || ''),
              meta: { grid: gridMeta },
              logPfx,
            });
            console.log(
              `${C.green}[Grid][${venue}]${logPfx}leg ${gridMeta.leg} TP @ ${Number(tpPrice).toFixed(6)} (offset ${(gTp * 100).toFixed(3)}%)${C.reset}`,
            );
          } else {
            console.log(
              `${C.yellow}[Grid][${venue}]${logPfx}leg ${gridMeta.leg} TP placement failed${C.reset}`,
            );
          }
        }

        if (gSl > 0 && typeof _placeImmediateReduceOnlySlUnified === 'function') {
          const slOk = await _placeImmediateReduceOnlySlUnified(
            ex, venue, symbol, side, avgFilledPx, filledQty, gSl,
            { hedgeMode: !!f.hedgeMode, marginMode: marginMode || 'cross' },
          );
          if (slOk) {
            const slPrice =
              slOk.price ||
              slOk.stopPrice ||
              (side === 'buy' ? avgFilledPx * (1 - gSl) : avgFilledPx * (1 + gSl));
            await _Order.create({
              follower: f._id,
              strategy: strategy?._id,
              signal: `sl-${Date.now()}-${side}`,
              symbol,
              side: exitSide,
              type: 'limit',
              qty: filledQty,
              price: slPrice,
              reduceOnly: true,
              venueOrderId: String(slOk.id || slOk.orderId || ''),
              status: 'open',
              tag: 'sl',
              meta: { linkedEntryId: String(orderId), slOffsetPct: gSl, grid: gridMeta },
            });
            await _logTradeEvent({
              strategyId: strategy._id,
              followerId: f._id,
              venue,
              symbol,
              event: 'sl_submitted',
              side: exitSide,
              qty: filledQty,
              price: slPrice,
              orderId: String(slOk.id || slOk.orderId || ''),
              meta: { grid: gridMeta },
              logPfx,
            });
          }
        }
      } else if (engineRule) {
        // tp_ob / 3level_tp / 5level_tp already have working implementations on the
        // webhook path (services/watchFillAndPlaceTp.js: fib TP ladders, structural
        // order-block plan, protective SL). Delegate instead of reimplementing —
        // before this change these rules silently fell through to a single flat
        // 0.2% TP, which is not what those strategies are designed to do.
        //
        // The entry order's `meta` carries the order-block context that
        // resolveTpObPlan() reads (obTop/obBot/atr, rr, usePartial, partialPct...).
        // The native V2 signal has no OB levels of its own, so when they are absent
        // the tp_ob plan degrades to a 1R structural TP split by `partialPct`.
        try {
          if (typeof _watchFillAndPlaceTp !== 'function') {
            throw new Error('_watchFillAndPlaceTp dependency was not injected');
          }
          const engineTpOffset = Number(tpOffsetPct);
          const engineSlOffset = Number(slOffsetPct);
          await _watchFillAndPlaceTp({
            venue,
            credentials,
            symbol,
            side,
            orderId: String(orderId),
            entryPrice: avgFilledPx,
            qty: filledQty,
            hedgeMode: !!hedgeMode,
            marginMode: marginMode || 'cross',
            logPfx,
            followerId: f?._id,
            strategyId: strategy?._id,
            tpRules: engineRule,
            tpOffsetPct:
              Number.isFinite(engineTpOffset) && engineTpOffset > 0
                ? engineTpOffset
                : 0.002,
            slOffsetPct:
              Number.isFinite(engineSlOffset) && engineSlOffset > 0
                ? engineSlOffset
                : null,
          });
        } catch (eEngine) {
          // Error isolation: a TP failure must not take down the fill handler or
          // prevent the entry order from being marked filled below.
          console.error(
            `${C.red}[TP/${engineRule}][follower=${f?._id}] ${eEngine.message}${C.reset}`,
          );
        }
      } else if (effectiveTpRules === 'per_entry') {
        let entryDoc = null;
        try {
          entryDoc = await _Order.findOne({ venueOrderId: String(orderId) }).lean();
        } catch {}

        if (entryDoc) {
          entryDoc.avgFillPrice = avgFilledPx;
          entryDoc.filledQty = filledQty;
          entryDoc.filled = filledQty;
          entryDoc.qty = filledQty;
          entryDoc.price = avgFilledPx;
        } else {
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
          await _handlePerEntryTP({
            entry: entryDoc,
            follower: f,
            strategy,
            venue: ex.id || venue,
            ex,
            tpOffsetPct: 0.002,
          });
        } catch (ePer) {
          console.error(`${C.red}[TP/per_entry][follower=${f._id}] ${ePer.message}${C.reset}`);
        }
      } else {
        const tpOffsetPct = f.takeProfitPct ? (f.takeProfitPct / 100) : 0.002;

        const tpOk = await _placeImmediateReduceOnlyTpUnified(
          ex, venue, symbol, side, avgFilledPx, filledQty, tpOffsetPct,
          { hedgeMode: !!f.hedgeMode, marginMode: f.marginMode || 'cross' },
        );

        if (tpOk) {
          try {
            const tpPrice = tpOk.price || tpOk.stopPrice || (side === 'buy' ? avgFilledPx * (1 + tpOffsetPct) : avgFilledPx * (1 - tpOffsetPct));

            const tpDoc = await _Order.create({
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
              meta: { linkedEntryId: orderId, tpOffsetPct },
            });

            await _Order.updateOne(
              { venueOrderId: String(orderId) },
              { $set: { linkedTp: tpDoc._id } },
            );

            if (DBG) console.log(`${C.green}${logPfx}TP Saved & Linked: ${tpDoc._id}${C.reset}`);

            await _logTradeEvent({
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
        }

        const posKey = f.hedgeMode ? (side === 'buy' ? 'LONG' : 'SHORT') : 'BOTH';
        _noteFill(symbol, side, ex.id || venue, posKey, filledQty);

        try {
          await _maybeAdjustTpAfterN(ex, symbol, side, {
            threshold: 5,
            ratio: 1,
            pct: 0.002,
            hedgeMode: !!f.hedgeMode,
          });
        } catch {}
      }
    }

    try {
      await _Order.updateOne(
        { venueOrderId: String(orderId) },
        {
          $set: {
            status: 'filled',
            filledAt: new Date(),
            filledQty: Number(filled?.filled ?? pre.qtyRounded),
          },
        },
      );
    } catch {}
  } catch (eFill) {
    if (DBG) console.log(`${C.dim}${logPfx}handleEntryFill: ${eFill.message}${C.reset}`);
  }
}
