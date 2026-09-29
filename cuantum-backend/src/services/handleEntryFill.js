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
  // ---- injected dependencies ----
  _awaitFilled,
  _cancelPendingEntriesOfSide,
  _handlePerEntryTP,
  _placeImmediateReduceOnlyTpUnified,
  _watchFillAndPlaceTp,
  _logTradeEvent,
  _noteFill,
  _maybeAdjustTpAfterN,
  _Order,
}) {
  try {
    const filled = await _awaitFilled(ex, symbol, orderId, {
      timeoutMs: 90_000,
      pollMs: 1500,
    });

    const opposite = side === 'buy' ? 'sell' : 'buy';
    await _cancelPendingEntriesOfSide(ex, symbol, opposite);

    const avgFilledPx = Number(filled?.average ?? filled?.price ?? pre.pxRounded);
    const filledQty = Number(filled?.amount ?? filled?.filled ?? pre.qtyRounded);

    if (Number.isFinite(avgFilledPx) && filledQty > 0) {
      const effectiveTpRules = tp_rules === 'aggregated' ? 'per_entry' : tp_rules;
      const engineRule = resolveTpEngineRule(tp_rules);

      if (engineRule) {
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
