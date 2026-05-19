// src/adapters/exchanges.js
import ccxt from 'ccxt';
import { marketCache, CACHE_TTL } from './marketCache.js';

const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';
const C = { dim:'\x1b[2m', yellow:'\x1b[33m', red:'\x1b[31m', reset:'\x1b[0m' };

/** Create a ccxt client. Futures => swap by default. */
export function getClient(venue, creds = {}, accountType = 'futures') {
  const id = String(venue || '').toLowerCase();
  if (!ccxt[id]) throw new Error(`Unsupported venue: ${venue}`);
  const isFutures = String(accountType || 'futures').toLowerCase() === 'futures';
  return new ccxt[id]({
    apiKey: creds.apiKey,
    secret: creds.apiSecret,
    password: creds.apiPass,          // OKX/Bitget passphrase
    enableRateLimit: true,
    options: { defaultType: isFutures ? 'swap' : 'spot' },
  });
}

export async function loadMarkets(ex) {
  // Check global cache
  const now = Date.now();
  const cached = marketCache[ex.id];
  
  if (cached && (now - cached.timestamp < CACHE_TTL)) {
    if (DBG) console.log(`[MKTS][exchanges] Loading ${ex.id} markets from cache`);
    ex.setMarkets(cached.markets);
    return ex.markets;
  }

  // Load fresh
  if (!ex.markets || !Object.keys(ex.markets).length) await ex.loadMarkets(true);
  
  // Update cache
  marketCache[ex.id] = { timestamp: now, markets: ex.markets };
  
  return ex.markets;
}

export async function loadMarketsSafe(ex) {
  try {
    // If already loaded on this instance, skip
    if (ex.markets && Object.keys(ex.markets).length > 0) return;

    // Check global cache
    const now = Date.now();
    const cached = marketCache[ex.id];
    
    if (cached && (now - cached.timestamp < CACHE_TTL)) {
      if (DBG) console.log(`[MKTS][safe][exchanges] Loading ${ex.id} markets from cache`);
      ex.setMarkets(cached.markets);
      return;
    }

    if (!ex.markets || Object.keys(ex.markets).length === 0) {
      await ex.loadMarkets();
      // Update cache
      marketCache[ex.id] = { timestamp: now, markets: ex.markets };
    }
  } catch (e) {
    // OKX frequently fails private asset endpoints — ignore
    console.warn(
      `[MKTS][safe] ${ex.id} loadMarkets skipped: ${e.message}`
    );

    // Fallback: ensure markets object exists
    if (!ex.markets) ex.markets = {};
  }
}

/** Normalizes user/TV symbol into a sane ccxt "unified" symbol string. */
export function normalizeSymbolInput(venue, accountType, input, fallbackBase = 'BTC') {
  const v = String(venue || '').toLowerCase();
  const isFut = String(accountType || 'futures').toLowerCase() === 'futures';
  const original = String(input || '').toUpperCase().trim();
  let raw = original;

  if (raw.includes(':')) raw = raw.split(':').pop();
  raw = raw.replace(/(\.P|PERP|\-PERP)$/i, '');

  let base = null;
  let m = /^([A-Z0-9]{2,20})USDT$/i.exec(raw);
  if (m) base = m[1];
  if (!base) { m = /^([A-Z0-9]{2,20})\/USDT(?::USDT)?$/i.exec(raw); if (m) base = m[1]; }
  if (!base) {
    const cleaned = raw.replace('/USDT','').replace(':USDT','');
    if (/^[A-Z0-9]{2,20}$/.test(cleaned) && cleaned !== 'USDT') base = cleaned;
  }
  if (!base || base === 'USDT' || base === '' || base === '/') base = String(fallbackBase).toUpperCase();

  let unified = `${base}/USDT`;
  if (isFut && v.startsWith('binance')) unified += ':USDT'; // binanceusdm uses quote-suffix
  if (DBG) console.log(`${C.dim}[EX][norm] original="${original}" -> unified="${unified}" (${v}/${isFut?'futures':'spot'})${C.reset}`);
  return unified;
}

/** Resolve a tradable market symbol on this exchange, with fallbacks. */
export async function resolveMarketSymbol(ex, venue, unifiedWanted, accountType = 'futures', fallbackUnified = 'BTC/USDT:USDT') {
  await loadMarkets(ex);
  const want = String(unifiedWanted || '').trim();
  const isFut = String(accountType).toLowerCase() === 'futures';
  
  // Helper to check if market type matches account type
  const checkType = (m) => {
    if (!m) return false;
    if (!isFut) return m.type === 'spot';
    return m.type === 'swap' || m.type === 'future';
  };

  // 1. Exact match with type check
  if (want && ex.markets[want] && checkType(ex.markets[want])) return want;

  // 2. Try variations (suffix vs no suffix)
  const withSuffix = want.endsWith(':USDT') ? want : (want + ':USDT');
  const noSuffix = want.replace(':USDT','');
  
  // Prioritize based on account type
  const candidates = isFut 
    ? [withSuffix, want, noSuffix] 
    : [noSuffix, want, withSuffix];

  for (const s of candidates) { 
    if (s && ex.markets[s] && checkType(ex.markets[s])) return s; 
  }
  
  // 3. Regex lookup if direct lookup failed
  const targetType = isFut ? 'swap' : 'spot';
  const m = /^([A-Z0-9]+)\/([A-Z0-9]+)(?::([A-Z0-9]+))?$/i.exec(noSuffix);
  const base = m ? m[1].toUpperCase() : null;
  const quote = m ? m[2].toUpperCase() : 'USDT';

  if (base) {
    const found = Object.values(ex.markets).find(mkt =>
      mkt?.base?.toUpperCase?.() === base && mkt?.quote?.toUpperCase?.() === quote && mkt?.type === targetType
    );
    if (found?.symbol) return found.symbol;

    const composed = `${base}/${quote}${isFut ? ':USDT' : ''}`;
    if (ex.markets[composed]) return composed;
  }

  // Fallback to BTC/USDT of the target type
  const anyBtc = Object.values(ex.markets).find(mkt =>
    mkt?.base?.toUpperCase?.() === 'BTC' && mkt?.quote?.toUpperCase?.() === 'USDT' && mkt?.type === targetType
  );
  if (anyBtc?.symbol) return anyBtc.symbol;

  throw new Error(`No market found for ${want || fallbackUnified} on ${ex.id} (${targetType}).`);
}

/* ---------- precision helpers ---------- */
function roundStep(x, step)  { if (!step) return x; return Math.floor(x / step) * step; }
function toFixed(x, p)       { return (p || p === 0) ? Number(Number(x).toFixed(p)) : Number(x); }
export function roundQtyPrice(ex, symbol, side, qty, price) {
  const m = ex.market(symbol);
  const qp = m?.precision?.amount ?? m?.precision?.quantity ?? 0;
  const pp = m?.precision?.price  ?? 0;
  const lot = m?.limits?.amount?.min || m?.limits?.amount?.minCost ? m.limits.amount.min : null;

  // Use precision first, then step if provided in limits
  let q = toFixed(qty, qp);
  if (m?.limits?.amount?.step) q = roundStep(q, m.limits.amount.step);

  let p = toFixed(price, pp);
  if (m?.limits?.price?.step)  p = roundStep(p, m.limits.price.step);

  if (lot && q < lot) q = lot; // clamp to min amount if needed
  return { qty: q, price: p };
}

/** Best-effort leverage/margin/hedge config per venue. */
export async function setTradingMode(
  ex, venue, symbol, { accountType='futures', marginMode='cross', leverage=3, hedgeMode=false } = {}
) {
  const v = String(venue || '').toLowerCase();
  if (accountType !== 'futures') return;

  try {
    if (v.startsWith('binance')) {
      // CCXT will map setLeverage to fapi endpoints when defaultType=swap
      if (ex.setLeverage) await ex.setLeverage(leverage, symbol);
      // Hedge vs one-way is an account setting in Binance; positionSide is set at order time if hedgeMode (LONG/SHORT).
    } else if (v === 'okx') {
      // OKX needs tdMode per order; leverage can be set here (may be ignored if UA/portfolio mode)
      if (ex.setLeverage) await ex.setLeverage(leverage, symbol, { marginMode: marginMode.toUpperCase() });
      // posSide (long/short) is passed per order if hedgeMode=true.
    } else if (v === 'bybit' || v === 'bitget') {
      if (ex.setLeverage) { try { await ex.setLeverage(leverage, symbol); } catch {} }
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[EX][warn] setTradingMode(${v}): ${e.message}${C.reset}`);
  }
}

/**
 * Place a LIMIT order with correct venue params:
 * - post-only everywhere we can (maker), unless postOnly=false is passed
 * - reduceOnly flag is respected
 * - OKX: tdMode + posSide; Binance (hedge): positionSide LONG/SHORT + GTX
 * - Bybit/Bitget: postOnly and reduceOnly are supported in unified params
 */
export async function placeLimit(
  ex,
  venue,
  symbol,
  side,
  qty,
  price,
  { reduceOnly=false, accountType='futures', marginMode='cross', hedgeMode=true, postOnly=true } = {}
) {
  await loadMarkets(ex);
  const v = String(venue || '').toLowerCase();
  const isFut = String(accountType || 'futures').toLowerCase() === 'futures';

  const { qty: q, price: p } = roundQtyPrice(ex, symbol, side, qty, price);

  // Unified params first
  const params = {};
  if (postOnly) params.postOnly = true;
  if (reduceOnly) params.reduceOnly = true;

  // Venue-specific mappings
  if (isFut) {
    if (v.startsWith('binance')) {
      // Binance USD-M futures: use GTX for post-only (maker) and positionSide when hedge mode
      // Ref: Binance Futures API docs (GTC/IOC/FOK/GTX). GTX = POST_ONLY.
      params.timeInForce = 'GTX'; // maker-only
      if (hedgeMode) params.positionSide = (side === 'buy') ? 'LONG' : 'SHORT';
      // reduceOnly is supported on USD-M createOrder via ccxt unified param
    } else if (v === 'okx') {
      // OKX v5: tdMode + optional posSide when hedge mode (long/short)
      // Ref: OKX API v5: tdMode ('cross'|'isolated'), posSide ('long'|'short') in long_short mode.
      params.tdMode = (marginMode === 'isolated') ? 'isolated' : 'cross';
      if (hedgeMode) {
        // Fix posSide for reduceOnly: close-long=sell+long, close-short=buy+short
        const isLong = (side === 'buy' && !reduceOnly) || (side === 'sell' && reduceOnly);
        params.posSide = isLong ? 'long' : 'short';
      }
      // postOnly via ccxt 'postOnly: true' works; reduceOnly supported on swaps
    } else if (v === 'bybit') {
      // Bybit v5 supports postOnly/reduceOnly via unified params in ccxt
      // Some symbols require correct leverage/margin mode set at account level.
      // Nothing extra beyond postOnly/reduceOnly here.
    } else if (v === 'bitget') {
      // Bitget: postOnly & reduceOnly allowed; ccxt maps these to timeInForceValue/postOnly flags internally.
      // No extra mapping required.
    }
  }

  try {
    const symbolToSend = (v === 'okx' && ex.markets?.[symbol]?.id) 
      ? ex.markets[symbol].id 
      : symbol;

    return await ex.createOrder(symbolToSend, 'limit', side, q, p, params);
  } catch (e) {
    // Improve diagnostics
    const msg = e?.message || String(e);
    console.error(`${C.red}[EX][orderError] ${ex.id} ${symbol} ${side} q=${q} p=${p} -> ${msg}${C.reset}`);

    // Helpful hints
    if (/reduce-only rule/i.test(msg) || /reduceOnly/i.test(msg)) {
      console.error(`${C.yellow}Hint: reduceOnly requires an existing opposite position; remove reduceOnly for entries.${C.reset}`);
    }
    if (/posSide/i.test(msg)) {
      console.error(`${C.yellow}Hint: OKX hedge needs params.posSide='long'|'short'; one-way ('net') must omit it.${C.reset}`);
    }
    if (/timeInForce|GTX/i.test(msg)) {
      console.error(`${C.yellow}Hint: Some venues reject GTX on certain markets. Try postOnly=false to allow taker fills.${C.reset}`);
    }
    throw e;
  }
}

export default {
  getClient,
  loadMarkets,
  normalizeSymbolInput,
  resolveMarketSymbol,
  roundQtyPrice,
  setTradingMode,
  placeLimit,
};
