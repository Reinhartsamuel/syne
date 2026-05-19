// src/adapters/positionUtils.js

export async function getLivePositionSize({ ex, symbol, entrySide }) {
  const positions = await ex.fetchPositions([symbol]).catch(() => []);
  if (!Array.isArray(positions)) return 0;

  const pos = positions.find((p) => {
    if (p.symbol !== symbol) return false;

    if (entrySide === 'buy') {
      return p.side === 'long' || p.positionSide === 'LONG';
    } else {
      return p.side === 'short' || p.positionSide === 'SHORT';
    }
  });

  if (!pos) return 0;

  const rawContracts = Math.abs(Number(pos.contracts ?? pos.size ?? 0));
  const rawAmount = Math.abs(Number(pos.amount ?? 0));
  if (rawAmount > 0) return rawAmount;
  if (ex.id === 'okx' && rawContracts > 0) {
    let mkt;
    try {
      mkt = ex.market(symbol);
    } catch (_) {}
    const ctVal = Number(mkt?.contractSize || mkt?.info?.ctVal || 0);
    if (ctVal > 0) return rawContracts * ctVal;
  }
  return rawContracts;
}

export function buildReduceOnlyParams({
  venue,
  entrySide,
  hedgeMode,
  marginMode,
}) {
  const v = venue.toLowerCase();

  if (v.includes('bybit')) {
    return {
      category: 'linear',
      reduceOnly: true,
      positionIdx: entrySide === 'buy' ? 1 : 2,
    };
  }

  if (v.includes('binance')) {
    return {
      reduceOnly: true,
      positionSide: entrySide === 'buy' ? 'LONG' : 'SHORT',
    };
  }

  if (v === 'okx') {
    return {
      reduceOnly: true,
      posSide: entrySide === 'buy' ? 'long' : 'short',
      tdMode: marginMode === 'isolated' ? 'isolated' : 'cross',
    };
  }

  if (v === 'bitget') {
    return {
      reduceOnly: true,
      tradeSide: 'close',
      productType: 'USDT-FUTURES',
      marginCoin: 'USDT',
    };
  }

  return { reduceOnly: true };
}
