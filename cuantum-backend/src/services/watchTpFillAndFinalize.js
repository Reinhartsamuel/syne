import { awaitFilled } from './awaitFill.js';
import {
  Order,
  Follower,
  FollowerFill,
  StrategyAnalytics,
} from '../models.js';
import { calcStrategyAnalytics } from '../analytics/calcStrategyAnalytics.js';
import { logTradeEvent } from './tradeLogger.js';
import { chargeProfit } from '../pnlAuto.js';
import { placeImmediateReduceOnlySlUnified } from '../adapters/ccxtUnified.js';
import { getLivePositionSize } from '../adapters/positionUtils.js';

export async function watchTpFillAndFinalize({
  ex,
  venue,
  symbol,
  tpOrderId,
  followerId,
  strategyId,
  side,          // entry side: 'buy' | 'sell'
  entryPrice,
  qty,
  logPfx,
}) {
  let filled;

  try {
    filled = await awaitFilled(ex, symbol, tpOrderId, {
      timeoutMs: 48 * 60 * 60 * 1000,
      pollMs: 10_000, // Poll every 10s
    });
  } catch (e) {
    console.log(`${logPfx}TP finalize exit: ${e.message}`);
    return;
  }

  const exitPrice =
    Number(filled.average ?? filled.price ?? 0);

  if (!(exitPrice > 0)) {
    console.log(`${logPfx}TP finalize skipped (no exit price)`);
    return;
  }

  // ----------------------------
  // REALIZED PNL
  // ----------------------------
  const pnl =
    side === 'buy'
      ? (exitPrice - entryPrice) * qty
      : (entryPrice - exitPrice) * qty;

  console.log(
    `${logPfx}TP FILLED @ ${exitPrice} pnl=${pnl.toFixed(4)}`
  );

  // ----------------------------
  // MARK ORDER CLOSED & CHARGE PROFIT
  // ----------------------------
  const orderDoc = await Order.findOne({ venueOrderId: String(tpOrderId) });
  
  if (orderDoc) {
      orderDoc.status = 'closed';
      orderDoc.filledQty = qty;
      orderDoc.filledPrice = exitPrice;
      orderDoc.realizedPnl = pnl;
      orderDoc.strategyId = strategyId;
      orderDoc.follower = followerId;

      // DEPRECATED: Immediate chargeProfit call.
      // We defer PnL settlement to pnlAuto.js which reads actual Exchange PnL.
      // This prevents charging fees on "theoretical profit" when the actual exchange PnL is negative (e.g. due to DCA/AvgEntry).
      // The order is marked closed, but pnlSettled remains false until pnlAuto runs.
      
      // We still save the estimated PnL for immediate UI feedback, but it will be overwritten by pnlAuto.
      await orderDoc.save();

      // [NEW] Close parent Entry order if linked
      if (orderDoc._id) {
          const entryOrder = await Order.findOne({ linkedTp: orderDoc._id });
          if (entryOrder) {
              entryOrder.status = 'closed';
              entryOrder.realizedPnl = pnl;
              entryOrder.pnlSettled = false; 
              await entryOrder.save();
              console.log(`${logPfx}Marked Entry Order ${entryOrder.venueOrderId} as closed`);
              const entryVenueOrderId = String(entryOrder.venueOrderId || '');
              const slOrderId = entryOrder?.meta?.slOrderId ? String(entryOrder.meta.slOrderId) : '';
              const slOr = [];
              if (slOrderId) slOr.push({ venueOrderId: slOrderId });
              if (entryVenueOrderId) slOr.push({ 'meta.entryOrderId': entryVenueOrderId });
              if (slOr.length) {
                const slOrders = await Order.find({
                  follower: followerId,
                  symbol,
                  tag: 'sl',
                  status: { $in: ['submitted', 'open', 'new'] },
                  $or: slOr,
                });
                for (const sl of slOrders) {
                  try {
                    await ex.cancelOrder(sl.venueOrderId, symbol);
                  } catch (_) {}
                  await Order.updateOne(
                    { _id: sl._id },
                    { status: 'canceled', note: 'tp-closed' },
                  );
                }
              }
          }
      }
  } else {
      // Fallback update if doc not found (shouldn't happen)
      // FIX: Set to 'closed' instead of 'filled' so it appears correctly in UI
      await Order.updateOne(
        { venueOrderId: String(tpOrderId) },
        {
          status: 'closed',
          filledQty: qty,
          filledPrice: exitPrice,
          realizedPnl: pnl,
          strategyId,
          follower: followerId,
        },
      );
      
      // Try to find entry order by venueOrderId if linkedTp search failed (fallback)
      try {
          // Entry orders usually have venueOrderId that we might be able to find
          // But here we only have tpOrderId. 
          // However, we can look for any 'filled' entry order for this follower/symbol that doesn't have a linkedTp _id match yet
          // but might be the parent. This is fuzzy, so let's skip for now and rely on pnlAuto harvester.
      } catch(e) {}
  }

  const tpMeta = orderDoc?.meta || {};
  const fibLevel = Number(tpMeta.fibLevel);
  const phase = Number(tpMeta.phase || 0);
  const phaseCount = Number(tpMeta.phaseCount || 0);
  const tpRules = String(tpMeta.tpRules || '').trim().toLowerCase();
  const isThreeLevel = tpRules === '3level_tp' || phaseCount === 3;
  const isFiveLevel = tpRules === '5level_tp' || phaseCount === 5;
  const shouldMoveToBreakeven =
    (isThreeLevel && phase === 1) ||
    (isFiveLevel && (fibLevel === 0 || fibLevel === 0.364));

  if (shouldMoveToBreakeven) {
    const entryPx = Number(tpMeta.entryPrice || entryPrice || 0);
    const tpOffsetPct = Number(tpMeta.tpOffsetPct || 0);
    const direction = side === 'buy' ? 1 : -1;
    const targetFib = 0;
    const targetPrice = entryPx * (1 + direction * tpOffsetPct * targetFib);

    if (entryPx > 0 && targetPrice > 0) {
      const follower = await Follower.findById(followerId).lean();
      const hedgeMode = !!follower?.hedgeMode;
      const marginMode = follower?.marginMode || 'cross';
      const liveQty = await getLivePositionSize({
        ex,
        symbol,
        entrySide: side,
      });

      if (liveQty > 0) {
        const existingSls = await Order.find({
          follower: followerId,
          symbol,
          tag: 'sl',
          status: { $in: ['submitted', 'open', 'new'] },
        });

        for (const sl of existingSls) {
          try {
            await ex.cancelOrder(sl.venueOrderId, symbol);
          } catch (_) {}
          await Order.updateOne(
            { _id: sl._id },
            { status: 'canceled', note: 'moved-sl' },
          );
        }

        const slOffsetPct =
          side === 'buy'
            ? (entryPx - targetPrice) / entryPx
            : (targetPrice - entryPx) / entryPx;
        const safeSlOffsetPct = Math.max(slOffsetPct, 0.0001);

        const slOrd = await placeImmediateReduceOnlySlUnified(
          ex,
          venue,
          symbol,
          side,
          entryPx,
          liveQty,
          safeSlOffsetPct,
          { hedgeMode, marginMode },
        );

        if (slOrd?.id || slOrd?.orderId || slOrd?.order_id) {
          const slOrderId = String(
            slOrd.id || slOrd.orderId || slOrd.order_id || '',
          );
          await Order.create({
            follower: followerId,
            signal: `sl-${Date.now()}`,
            symbol,
            side: side === 'buy' ? 'sell' : 'buy',
            type: 'stop_market',
            qty: liveQty,
            price: targetPrice,
            reduceOnly: true,
            venueOrderId: slOrderId,
            status: 'submitted',
            tag: 'sl',
            meta: {
              entryPrice: entryPx,
              slOffsetPct: safeSlOffsetPct,
              tpRules: isThreeLevel ? '3level_tp' : '5level_tp',
              movedFromTpFib: fibLevel,
              movedFromPhase: phase,
              targetPrice,
            },
          });
          await logTradeEvent({
            strategyId,
            followerId,
            venue: ex.id,
            symbol,
            event: 'sl_submitted',
            side: side === 'buy' ? 'sell' : 'buy',
            qty: liveQty,
            price: targetPrice,
            orderId: slOrderId,
            logPfx,
          });
        }
      }
    }
  }

  await logTradeEvent({
  strategyId,
  followerId,
  venue: ex.id,
  symbol,
  event: 'tp_filled',
  side,
  qty,
  price: exitPrice,
  orderId: String(tpOrderId),
  pnl,
  logPfx,
});

  // ----------------------------
  // CLOSE FOLLOWER FILL
  // ----------------------------
  await FollowerFill.updateMany(
    { follower: followerId, symbol, closed: false },
    {
      $set: {
        closed: true,
        realizedPnlUsd: pnl,
        closedAt: new Date(),
        buyLegs: [],
        sellLegs: [],
        lastSingleTPIds: [],
        lastMassTPId: '',
      },
    },
  );

  // ----------------------------
  // UPDATE STRATEGY ANALYTICS
  // ----------------------------
  await StrategyAnalytics.updateOne(
    { strategy: strategyId },
    {
      ...(await calcStrategyAnalytics(strategyId)),
      updatedAt: new Date(),
    },
    { upsert: true },
  );
}
