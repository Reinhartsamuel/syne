// src/adapters/ccxtAdapter.js (ESM)
import ccxt from 'ccxt';

const VENUE_ID = {
  binance: 'binance',
  binanceusdm: 'binanceusdm',
  bybit: 'bybit',
  bitget: 'bitget',
  okx: 'okx',
};

function buildOptions(venue, accountType) {
  const f = accountType === 'futures';
  if (venue === 'binanceusdm') return { defaultType: 'future' };
  if (venue === 'binance')    return { defaultType: f ? 'future' : 'spot' };
  if (venue === 'bybit')      return { defaultType: f ? 'linear' : 'spot' };
  if (venue === 'okx')        return { defaultType: f ? 'swap'   : 'spot' };
  if (venue === 'bitget')     return { defaultType: f ? 'swap'   : 'spot' };
  return {};
}

export function getCcxt(venue, { apiKey, apiSecret, apiPass, accountType = 'futures' }) {
  const id = VENUE_ID[(venue || '').toLowerCase()];
  if (!id || !ccxt[id]) throw new Error(`Unsupported venue: ${venue}`);
  return new ccxt[id]({
    apiKey,
    secret: apiSecret,
    password: apiPass || undefined,
    enableRateLimit: true,
    options: buildOptions((venue || '').toLowerCase(), accountType),
  });
}

export async function loadMarkets(ex) { try { await ex.loadMarkets(); } catch {} }

export function normalizeSymbolInput(raw, quote = 'USDT') {
  if (!raw) return null;
  let s = String(raw).toUpperCase().trim();
  s = s.replace(/\.P$/,'').replace(/PERP$/,'').replace(/-PERP$/,'');
  s = s.replace(/:USDT$/,'').replace(/:USD$/,'');
  if (!s.includes('/')) s = s.replace(quote, `/${quote}`);
  return s;
}

export async function resolveMarketSymbol(ex, venue, tvSymbol, accountType='futures') {
  await loadMarkets(ex);
  const sym = normalizeSymbolInput(tvSymbol);
  if (ex.markets?.[sym]) return ex.markets[sym].symbol;
  const base = sym.split('/')[0];
  for (const q of ['USDT','USD','USDC']) {
    const s2 = `${base}/${q}`;
    if (ex.markets?.[s2]) return s2;
  }
  throw new Error(`No market found for ${tvSymbol} on ${venue} (${accountType})`);
}

export async function fetchAvailableUSDT(ex, venue, accountType='futures') {
  const params = {};
  if (venue === 'binanceusdm' || (venue === 'binance' && accountType === 'futures')) params.type = 'future';
  const b = await ex.fetchBalance(params);
  const free =
    Number(b?.free?.USDT) ??
    Number(b?.total?.USDT) ??
    Number(b?.USDT?.free) ??
    Number(b?.USDT?.total) ?? 0;
  return Number.isFinite(free) ? free : 0;
}

export function quantizeOrderSize(ex, symbol, qty) {
  try {
    const m = ex.market(symbol);
    let q = Number(qty);
    const prec = m?.precision?.amount;
    if (Number.isInteger(prec)) {
      const factor = Math.pow(10, prec);
      q = Math.floor(q * factor) / factor;
    }
    const min = Number(m?.limits?.amount?.min) || 0;
    if (min && q < min) q = 0;
    return q;
  } catch { return qty; }
}

export async function ensureTradingMode(ex, venue, symbol, {
  accountType='futures', marginMode='cross', leverage=3, hedgeMode=true
} = {}) {
  if (accountType !== 'futures') return;
  const v = (venue||'').toLowerCase();
  try {
    if (v === 'binance' || v === 'binanceusdm') {
      if (ex.setLeverage) await ex.setLeverage(leverage, symbol);
    } else if (v === 'okx') {
      if (ex.setLeverage) await ex.setLeverage(leverage, symbol, { marginMode: marginMode.toUpperCase() });
    } else if (v === 'bybit' || v === 'bitget') {
      if (ex.setLeverage) await ex.setLeverage(leverage, symbol);
    }
  } catch (e) {
    console.log(`\x1b[2m[EX][warn] setTradingMode(${v}): ${e.message}\x1b[0m`);
  }
}

export async function placeLimitCcxt(ex, venue, symbol, side, qty, price, {
  reduceOnly=false, accountType='futures', marginMode='cross', hedgeMode=true
} = {}) {
  const v = (venue||'').toLowerCase();
  const params = {};
  if (accountType === 'futures') {
    if (v.startsWith('binance')) params.reduceOnly = !!reduceOnly;
    else if (v === 'okx') {
      params.tdMode = marginMode === 'isolated' ? 'isolated' : 'cross';
      params.reduceOnly = !!reduceOnly;
      if (hedgeMode) params.posSide = (side === 'buy') ? 'long' : 'short';
      params.postOnly = true;
    } else if (v === 'bybit' || v === 'bitget') {
      params.reduceOnly = !!reduceOnly;
      params.postOnly = true;
    }
  }
  return ex.createOrder(symbol, 'limit', side, qty, price, params);
}
