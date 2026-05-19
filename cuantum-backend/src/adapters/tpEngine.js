// src/adapters/tpEngine.js
import { getLivePositionSize, buildReduceOnlyParams } from './positionUtils.js';

export async function placePerEntryTpSafe({
  ex,
  venue,
  symbol,
  entrySide,
  entryQty,
  entryPrice,
  tpOffsetPct,
  hedgeMode,
  marginMode,
}) {
  const liveQty = await getLivePositionSize({
    ex,
    symbol,
    entrySide,
  });

  if (liveQty <= 0) return null;

  const tpQty = Math.min(entryQty, liveQty);
  if (tpQty <= 0) return null;

  const tpPrice =
    entrySide === 'buy'
      ? entryPrice * (1 + tpOffsetPct)
      : entryPrice * (1 - tpOffsetPct);

  const side = entrySide === 'buy' ? 'sell' : 'buy';

  const params = buildReduceOnlyParams({
    venue,
    entrySide,
    hedgeMode,
    marginMode,
  });

  const symbolToSend = (venue === 'okx' && ex.markets?.[symbol]?.id) 
    ? ex.markets[symbol].id 
    : symbol;

  return await ex.createOrder(
    symbolToSend,
    'limit',
    side,
    tpQty,
    tpPrice,
    params
  );
}

export async function placeAggregateTpSafe({
  ex,
  venue,
  symbol,
  entrySide,
  tpOffsetPct,
  hedgeMode,
  marginMode,
}) {
  const liveQty = await getLivePositionSize({
    ex,
    symbol,
    entrySide,
  });

  if (liveQty <= 0) return null;

  const positions = await ex.fetchPositions([symbol]).catch(() => []);
  const pos = positions.find(p => p.symbol === symbol);
  if (!pos || !pos.entryPrice) return null;

  const tpPrice =
    entrySide === 'buy'
      ? pos.entryPrice * (1 + tpOffsetPct)
      : pos.entryPrice * (1 - tpOffsetPct);

  const side = entrySide === 'buy' ? 'sell' : 'buy';

  const params = buildReduceOnlyParams({
    venue,
    entrySide,
    hedgeMode,
    marginMode,
  });

  const symbolToSend = (venue === 'okx' && ex.markets?.[symbol]?.id) 
    ? ex.markets[symbol].id 
    : symbol;

  return await ex.createOrder(
    symbolToSend,
    'limit',
    side,
    liveQty,
    tpPrice,
    params
  );
}

export async function placeFiveLevelTpSafe({
  ex,
  venue,
  symbol,
  entrySide,
  entryQty,
  entryPrice,
  tpOffsetPct,
  hedgeMode,
  marginMode,
}) {
  const liveQty = await getLivePositionSize({
    ex,
    symbol,
    entrySide,
  });

  if (liveQty <= 0) return [];

  const baseQty = Math.min(entryQty, liveQty);
  if (!(baseQty > 0)) return [];

  const fibLevels = [0, 0.364, -0.15, -0.53, -0.747];
  const sizePercents = [0.25, 0.25, 0.2, 0.15, 0.15];
  return await placeFibTpOrders({
    ex,
    venue,
    symbol,
    entrySide,
    entryPrice,
    tpOffsetPct,
    baseQty,
    fibLevels,
    sizePercents,
    hedgeMode,
    marginMode,
  });
}

export async function placeThreeLevelTpSafe({
  ex,
  venue,
  symbol,
  entrySide,
  entryQty,
  entryPrice,
  tpOffsetPct,
  hedgeMode,
  marginMode,
  volMode = 'LV',
}) {
  const liveQty = await getLivePositionSize({
    ex,
    symbol,
    entrySide,
  });

  if (liveQty <= 0) return [];

  const baseQty = Math.min(entryQty, liveQty);
  if (!(baseQty > 0)) return [];

  const mode = String(volMode || 'LV').toUpperCase();
  const isHv = mode === 'HV';
  const fibLevels = [isHv ? 0.294 : 0.364, 0, -0.15];
  const sizePercents = [0.5, 0.25, 0.25];
  return await placeFibTpOrders({
    ex,
    venue,
    symbol,
    entrySide,
    entryPrice,
    tpOffsetPct,
    baseQty,
    fibLevels,
    sizePercents,
    hedgeMode,
    marginMode,
  });
}

async function placeFibTpOrders({
  ex,
  venue,
  symbol,
  entrySide,
  entryPrice,
  tpOffsetPct,
  baseQty,
  fibLevels,
  sizePercents,
  hedgeMode,
  marginMode,
}) {
  const direction = entrySide === 'buy' ? 1 : -1;
  const side = entrySide === 'buy' ? 'sell' : 'buy';
  let remainingQty = Number(baseQty);
  const created = [];

  const params = buildReduceOnlyParams({
    venue,
    entrySide,
    hedgeMode,
    marginMode,
  });

  const symbolToSend = (venue === 'okx' && ex.markets?.[symbol]?.id) 
    ? ex.markets[symbol].id 
    : symbol;

  for (let i = 0; i < fibLevels.length; i += 1) {
    const pct = sizePercents[i] || 0;
    const tpQty =
      i === fibLevels.length - 1
        ? remainingQty
        : Number(baseQty) * pct;
    remainingQty -= tpQty;
    if (!(tpQty > 0)) continue;

    const tpPrice =
      Number(entryPrice) * (1 + direction * tpOffsetPct * fibLevels[i]);

    try {
      const ord = await ex.createOrder(
        symbolToSend,
        'limit',
        side,
        tpQty,
        tpPrice,
        params,
      );
      created.push({
        order: ord,
        qty: tpQty,
        price: tpPrice,
        fibLevel: fibLevels[i],
        sizePct: pct,
        phase: i + 1,
        phaseCount: fibLevels.length,
      });
    } catch (_) {}
  }

  return created;
}
