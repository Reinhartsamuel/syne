// src/adapters/tpMaintenance.js

import { Order } from '../models.js';
import {
  placePerEntryTpSafe,
  placeAggregateTpSafe,
  placeFiveLevelTpSafe,
  placeThreeLevelTpSafe,
} from './tpEngine.js';
import { getLivePositionSize } from './positionUtils.js';

const AGGREGATE_THRESHOLD = 5;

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
 * Remove orphan TP orders:
 * - TP exists but position size == 0
 */
export async function cleanOrphanTpOrders({
  ex,
  venue,
  followerId,
  symbol,
}) {
  const tps = await Order.find({
    follower: followerId,
    symbol,
    tag: 'tp',
    status: 'open',
  });

  for (const tp of tps) {
    const liveQty = await getLivePositionSize({
      ex,
      symbol,
      entrySide: tp.side === 'sell' ? 'buy' : 'sell',
    });

    if (liveQty <= 0) {
      try {
        await ex.cancelOrder(tp.venueOrderId, symbol);
      } catch {}

      await Order.updateOne(
        { _id: tp._id },
        { status: 'canceled', note: 'orphan-cleaned' }
      );
    }
  }
}

/**
 * Rebuild TP after restart / crash
 */
export async function rebuildTpAfterRestart({
  ex,
  venue,
  follower,
  strategy,
  symbol,
}) {
  const entryOrders = await Order.find({
    follower: follower._id,
    symbol,
    tag: 'entry',
    status: 'filled',
  }).sort({ createdAt: 1 });

  if (!entryOrders.length) return;

  const entrySide = entryOrders[0].side;
  const liveQty = await getLivePositionSize({
    ex,
    symbol,
    entrySide,
  });

  if (liveQty <= 0) return;

  // Remove stale TP orders
  const existingTps = await Order.find({
    follower: follower._id,
    symbol,
    tag: 'tp',
    status: 'open',
  });

  for (const tp of existingTps) {
    try {
      await ex.cancelOrder(tp.venueOrderId, symbol);
    } catch {}

    await Order.updateOne(
      { _id: tp._id },
      { status: 'canceled', note: 'rebuild-clean' }
    );
  }

  const effectiveTpRules = normalizeTpRule(
    entryOrders[0]?.meta?.tpRules ||
      strategy.tp_rules ||
      strategy.config?.tp_rules ||
      'per_entry',
  );

  if (
    effectiveTpRules === 'aggregated' &&
    entryOrders.length >= AGGREGATE_THRESHOLD
  ) {
    await placeAggregateTpSafe({
      ex,
      venue,
      symbol,
      entrySide,
      tpOffsetPct: strategy.config?.tpOffsetPct ?? 0.002,
      hedgeMode: follower.hedgeMode,
      marginMode: follower.marginMode,
    });
    return;
  }

  if (effectiveTpRules === '5level_tp' || effectiveTpRules === '3level_tp') {
    const tpOffsetPct = Number(
      strategy.config?.tpOffsetPct ??
        strategy.config?.tp_offset_pct ??
        strategy.config?.tpOffsetpct,
    ) || 0.002;
    let volMode = String(
      entryOrders[0]?.meta?.tp3VolMode ??
        entryOrders[0]?.meta?.tp3_vol_mode ??
        'AUTO',
    ).toUpperCase();
    if (volMode !== 'HV' && volMode !== 'LV') {
      volMode = resolveTp3VolModeAuto(
        { ...(strategy.config || {}), ...(entryOrders[0]?.meta || {}) },
        strategy.config?.tp3DefaultMode ?? strategy.config?.tp3_default_mode ?? 'LV',
      );
    }

    for (const o of entryOrders) {
      const created =
        effectiveTpRules === '3level_tp'
          ? await placeThreeLevelTpSafe({
              ex,
              venue,
              symbol,
              entrySide,
              entryQty: o.qty,
              entryPrice: o.price,
              tpOffsetPct,
              hedgeMode: follower.hedgeMode,
              marginMode: follower.marginMode,
              volMode,
            })
          : await placeFiveLevelTpSafe({
              ex,
              venue,
              symbol,
              entrySide,
              entryQty: o.qty,
              entryPrice: o.price,
              tpOffsetPct,
              hedgeMode: follower.hedgeMode,
              marginMode: follower.marginMode,
            });
      for (const item of created || []) {
        const venueOrderId = String(
          item?.order?.id ||
            item?.order?.orderId ||
            item?.order?.order_id ||
            '',
        );
        if (!venueOrderId) continue;
        try {
          await Order.create({
            follower: follower._id,
            signal: `tp-${Date.now()}`,
            symbol,
            side: entrySide === 'buy' ? 'sell' : 'buy',
            type: 'limit',
            qty: item.qty,
            price: item.price,
            reduceOnly: true,
            venueOrderId,
            status: 'submitted',
            tag: 'tp',
            meta: {
              entryPrice: o.price,
              tpOffsetPct,
              fibLevel: item.fibLevel,
              sizePct: item.sizePct,
              phase: item.phase,
              phaseCount: item.phaseCount,
              tpRules: effectiveTpRules,
              tp3VolMode: volMode,
            },
          });
        } catch (_) {}
      }
    }
    return;
  }

  // PER-ENTRY REBUILD
  for (const o of entryOrders) {
    await placePerEntryTpSafe({
      ex,
      venue,
      symbol,
      entrySide,
      entryQty: o.qty,
      entryPrice: o.price,
      tpOffsetPct: Number(strategy.config?.tpOffsetPct ?? strategy.config?.tp_offset_pct ?? strategy.config?.tpOffsetpct) || 0.002,
      hedgeMode: follower.hedgeMode,
      marginMode: follower.marginMode,
    });
  }
}
