// src/lib/ccxtHelpers.js
import ccxt from 'ccxt';

export function createExchange(venue, { apiKey, apiSecret, apiPass }) {
  const id = (venue || '').toLowerCase();
  if (!ccxt[id]) throw new Error(`Unsupported venue: ${venue}`);
  const ex = new ccxt[id]({
    apiKey, secret: apiSecret, password: apiPass,
    enableRateLimit: true,
    options: { defaultType: 'future' }, // helps Bybit/Binance futures
  });
  return ex;
}

export async function loadMkts(ex) { try { await ex.loadMarkets(); } catch {} }

export function resolveSymbol(ex, venue, tvSymbol, accountType = 'futures') {
  // Accept: BTCUSDT, ETH/USDT, ETHUSDT.P, ETHUSDT:USDT
  let raw = (tvSymbol || '').toUpperCase();
  raw = raw.replace('.P','').replace('-PERP','').replace('PERP','');
  if (!raw.includes('/')) raw = raw.replace('USDT','/USDT').replace('USD','/USD');
  // For OKX/Bitget perpetual naming, ccxt maps symbols automatically after loadMarkets.
  return raw;
}

export function mktSteps(ex, symbol) {
  const m = ex.market(symbol);
  const minQty = Number(m.limits?.amount?.min ?? 0);
  const stepQty = Number(m.precision?.amount ?? 0) || Number(m.amountMin ?? 0) || 0;
  const tickSz = Number(m.precision?.price ?? 0) || 0;
  const minCost = Number(m.limits?.cost?.min ?? 0) || null;
  return { minQty, stepQty, tickSz, minCost, market: m };
}

// round helpers
export function roundTo(v, step) {
  if (!step || step <= 0) return v;
  return Math.floor(v / step) * step;
}
export function roundPrice(v, tick) {
  if (!tick || tick <= 0) return v;
  return Math.round(v / tick) * tick;
}

export async function ensureLeverageAndHedge(ex, venue, symbol, { marginMode='cross', leverage=3, hedgeMode=true }={}) {
  const id = (venue||'').toLowerCase();
  try {
    if (id.includes('binance')) {
      // Hedge: setPositionMode(true) if supported
      if (ex.setPositionMode && typeof ex.setPositionMode === 'function') {
        try { await ex.setPositionMode(hedgeMode); } catch {}
      }
      if (ex.setLeverage) {
        try { await ex.setLeverage(leverage, symbol); } catch {}
      }
    } else if (id === 'bybit') {
      // positionMode: 0=one-way, 3=hedge (ccxt unified)
      if (ex.setPositionMode) { try { await ex.setPositionMode(hedgeMode); } catch {} }
      if (ex.setLeverage) { try { await ex.setLeverage(leverage, symbol); } catch {} }
    } else if (id === 'okx') {
      if (ex.setLeverage) { try { await ex.setLeverage(leverage, symbol, { marginMode: marginMode === 'isolated' ? 'isolated' : 'cross' }); } catch {} }
      if (ex.setPositionMode) { try { await ex.setPositionMode(hedgeMode); } catch {} }
    } else if (id === 'bitget') {
      if (ex.setPositionMode) { try { await ex.setPositionMode(hedgeMode); } catch {} }
      if (ex.setLeverage) { try { await ex.setLeverage(leverage, symbol); } catch {} }
    }
  } catch (_) {}
}

export async function cancelOppositeEntries(ex, venue, symbol, enteringSide, { hedgeMode=false }={}) {
  try {
    const opposite = (enteringSide === 'buy' ? 'sell' : 'buy').toUpperCase();
    const orders = await ex.fetchOpenOrders(symbol);
    for (const o of orders) {
      const ro = String(o?.reduceOnly ?? '').toLowerCase() === 'true';
      const typ = (o.type||'').toUpperCase();
      const sd = (o.side||'').toUpperCase();
      if (sd === opposite && typ === 'LIMIT' && !ro) {
        try { await ex.cancelOrder(o.id, symbol); } catch {}
      }
    }
  } catch (_) {}
}

export async function fetchUSDTFree(ex) {
  try {
    const bal = await ex.fetchBalance();
    const usdt = bal?.USDT || bal?.free?.USDT ? bal.USDT : null;
    if (!usdt) return 0;
    // ccxt cans: { free, used, total }
    if (typeof usdt === 'number') return usdt;
    return Number(usdt.free ?? 0);
  } catch { return 0; }
}

// Reduce-only params per venue
export function roParams(venue, side, { hedgeMode=false, marginMode='cross' }={}) {
  const id = (venue||'').toLowerCase();
  const exitSide = side === 'buy' ? 'sell' : 'buy';
  if (id.includes('binance')) {
    return (extra={}) => ({
      reduceOnly: true,
      ...(hedgeMode ? { positionSide: exitSide === 'buy' ? 'LONG' : 'SHORT' } : {}),
      ...extra,
    });
  }
  if (id === 'bybit') {
    return (extra={}) => ({
      reduceOnly: true,
      ...(hedgeMode ? { positionIdx: exitSide === 'buy' ? 1 : 2 } : { positionIdx: 0 }),
      ...extra,
    });
  }
  if (id === 'okx') {
    return (extra={}) => ({
      tdMode: marginMode === 'isolated' ? 'isolated' : 'cross',
      reduceOnly: true,
      ...(hedgeMode ? { posSide: exitSide === 'buy' ? 'long' : 'short' } : { posSide: 'net' }),
      ...extra,
    });
  }
  if (id === 'bitget') {
    return (extra={}) => ({ reduceOnly: true, ...extra });
  }
  return (extra={}) => ({ ...extra });
}
