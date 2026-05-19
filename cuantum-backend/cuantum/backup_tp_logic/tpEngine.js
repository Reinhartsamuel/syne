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

  return await ex.createOrder(
    symbol,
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

  return await ex.createOrder(
    symbol,
    'limit',
    side,
    liveQty,
    tpPrice,
    params
  );
}
