// src/services/tpManager.perEntry.js
import { Order } from '../models.js';
import { placeImmediateReduceOnlyTpUnified } from '../adapters/ccxtUnified.js';
import { watchTpFillAndFinalize } from './watchTpFillAndFinalize.js';
import { logTradeEvent } from './tradeLogger.js';

/**
 * Place a per-entry reduce-only TP for a single filled entry.
 *
 * Called with an object:
 * {
 *   entry: <Order doc or minimal object> (expects .symbol, .side, .avgFillPrice or .price, .filledQty or .qty, .venueOrderId),
 *   follower: <Follower doc or lean> (expects ._id, .hedgeMode, .marginMode),
 *   strategy: <Strategy doc or lean> (expects ._id, .config?.tpOffsetPct),
 *   venue: string (ccxt/ex.id like 'bybit', 'binanceusdm', etc.),
 *   ex: optional ccxt client instance (if not provided the adapter will need to be called with a client created elsewhere)
 * }
 *
 * Returns: the created Order doc for TP (when persisted), or null on failure.
 */
export async function handlePerEntryTP({
  entry,
  follower,
  strategy,
  venue,
  ex = null,
  tpOffsetPct: forcedTpOffsetPct = null,
}) {
  try {
    if (!entry) {
      throw new Error('missing entry');
    }
    if (!follower) {
      throw new Error('missing follower');
    }
    if (!strategy) {
      throw new Error('missing strategy');
    }

    const symbol = entry.symbol || entry.symbolOverride;
    if (!symbol) throw new Error('entry.symbol missing');

    const entrySide = String(entry.side || 'buy').toLowerCase();
    const avgFillPrice = Number(entry.avgFillPrice ?? entry.price ?? 0);
    const filledQty = Number(entry.filledQty ?? entry.filled ?? entry.qty ?? 0);

    if (!avgFillPrice || !filledQty) {
      throw new Error(`invalid fill values: price=${avgFillPrice} qty=${filledQty}`);
    }

    // tp offset pct: prefer forced (arg), then strategy config, then fallback 0.002 (0.2%)
    let tpOffsetPct = 0.002;
    if (forcedTpOffsetPct !== null && Number.isFinite(Number(forcedTpOffsetPct))) {
      tpOffsetPct = Number(forcedTpOffsetPct);
    } else {
      tpOffsetPct =
        Number(strategy?.config?.tpOffsetPct ?? strategy?.config?.tpOffsetpct ?? strategy?.tpOffsetPct) ||
        0.002;
    }

    // Use follower metadata for hedge/margin mode
    const hedgeMode = !!follower.hedgeMode;
    const marginMode = follower.marginMode || 'cross';

    // Place the reduce-only TP using adapter helper (this respects exchange-specific params)
    // The adapter function signature:
    // placeImmediateReduceOnlyTpUnified(ex, venue, symbol, entrySide, entryPx, qty, tpOffsetPct, { hedgeMode, marginMode })
    let tpResult = null;
    try {
      tpResult = await placeImmediateReduceOnlyTpUnified(
        ex,
        venue,
        symbol,
        entrySide,
        avgFillPrice,
        filledQty,
        tpOffsetPct,
        {
          hedgeMode,
          marginMode,
        },
      );
    } catch (e) {
      // adapter returned an error — log and continue to attempt DB record with failed status
      console.error(`[TP/per_entry][${venue}] placeImmediateReduceOnlyTpUnified error: ${e.message || e}`);
    }

    // Persist TP Order record in DB (best-effort)
    let saved = null;
    try {
      const targetSide = entrySide === 'buy' ? 'sell' : 'buy';
      const doc = {
        follower: follower._id,
        signal: entry.signal || `per-entry-tp-${Date.now()}`,
        symbol,
        side: targetSide,
        type: 'limit',
        qty: filledQty,
        price:
          tpResult?.price ??
          (entrySide === 'buy'
            ? avgFillPrice * (1 + tpOffsetPct)
            : avgFillPrice * (1 - tpOffsetPct)),
        reduceOnly: true,
        venueOrderId: String(tpResult?.id || tpResult?.orderId || tpResult?.order_id || '') || '',
        status: tpResult ? 'submitted' : 'error',
        tag: 'tp_single',
        error: tpResult ? undefined : (tpResult === null ? undefined : String(tpResult?.message || tpResult)),
        meta: {
          entryPrice: avgFillPrice,
        },
      };

      saved = await Order.create(doc);
      if (saved) {
        console.log(
          `[TP/per_entry] follower=${follower._id} entrySide=${entrySide} placed TP ${doc.side} ${doc.qty} @ ${Number(
            doc.price,
          ).toFixed(2)} symbol=${symbol} venue=${venue} orderId=${doc.venueOrderId}`,
        );
      }
      if (saved) {
        await logTradeEvent({
          strategyId: strategy._id,
          followerId: follower._id,
          venue,
          symbol,
          event: saved.status === 'submitted' ? 'tp_submitted' : 'tp_failed',
          side: doc.side,
          qty: doc.qty,
          price: doc.price,
          orderId: doc.venueOrderId,
          meta: saved.status === 'submitted' ? {} : { error: doc.error },
          logPfx: '[TP/per_entry] ',
        });
      }
      if (saved) {
        if (entry._id) {
          await Order.updateOne(
            { _id: entry._id },
            { $set: { linkedTp: saved._id } }
          );
        } else if (entry.venueOrderId) {
          await Order.updateOne(
            { venueOrderId: String(entry.venueOrderId) },
            { $set: { linkedTp: saved._id } }
          );
        }
      }
    } catch (e) {
      console.error(`[TP/per_entry] failed to save TP Order doc: ${e.message || e}`);
    }

    if (saved && tpResult && (tpResult.id || tpResult.orderId) && ex) {
      try {
        watchTpFillAndFinalize({
          ex,
          venue,
          symbol,
          tpOrderId: tpResult.id || tpResult.orderId,
          followerId: follower._id,
          strategyId: strategy._id,
          side: entrySide,
          entryPrice: avgFillPrice,
          qty: filledQty,
          logPfx: `[TP/per_entry][${venue}] `,
        });
      } catch {}
    }

    return saved;
  } catch (fatal) {
    console.error(`[TP/per_entry][error] ${String(fatal?.message || fatal)}`);
    return null;
  }
}
