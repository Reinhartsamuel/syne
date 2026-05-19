// src/adapters/ccxtTrade.js
import ccxt from 'ccxt';

/** Build CCXT client for a venue and accountType ('futures'|'spot'). */
export function getClient(venue, creds = {}, accountType = 'futures') {
  const id = String(venue || '').toLowerCase();
  if (!ccxt[id]) throw new Error(`Unsupported venue: ${venue}`);

  // Map some ids to proper future classes or set options
  const opts = {
    apiKey: creds.apiKey || '',
    secret: creds.apiSecret || '',
    password: creds.apiPass || creds.passphrase || undefined,
    enableRateLimit: true,
    options: {},
  };

  // Futures routing hints (ccxt unified)
  if (accountType === 'futures') {
    if (id === 'binanceusdm' || id === 'binance') {
      opts.options = { defaultType: 'future' };
    } else if (id === 'bybit') {
      opts.options = { defaultType: 'swap' };
    } else if (id === 'okx') {
      // OKX unified – CCXT handles via market type
    } else if (id === 'bitget') {
      opts.options = { defaultType: 'swap' };
    }
  } else {
    // spot/default
  }

  return new ccxt[id](opts);
}

export async function loadMarkets(ex) {
  try { await ex.loadMarkets(); } catch {}
}

/** Try multiple common TV symbol shapes and resolve a market or throw. */
export function resolveMarketSymbolOrThrow(ex, tvSymbol) {
  let raw = String(tvSymbol || '').trim();
  if (!raw) throw new Error('Missing tvSymbol');

  // Strip suffixes like :USDT, .P, PERP etc.
  raw = raw.replace(/:USDT$/i, '')
           .replace(/\.P$/i, '')
           .replace(/-PERP$/i, '')
           .replace(/PERP$/i, '');

  // If it's the compact "BTCUSDT", expand to "BTC/USDT"
  const compact = /^[A-Z0-9]+USDT$/i.test(raw) ? (raw.toUpperCase().replace('USDT', '/USDT')) : raw;

  const candidates = [
    raw,
    compact,
    compact.toUpperCase(),
    compact.toUpperCase() + ':USDT',
  ];

  for (const sym of candidates) {
    // Market by key or by unified symbol
    const m = ex.markets[sym] || ex.market(symbolMaybe(sym, ex));
    if (m && m.symbol) return { symbol: m.symbol, market: m };
  }

  // Try to locate by base/quote pairs when user passed weird
  const upper = compact.toUpperCase();
  const [base, quoteMaybe] = upper.includes('/') ? upper.split('/') : [upper.replace('USDT',''), 'USDT'];
  const alt = `${base}/${quoteMaybe}`;
  try {
    const m = ex.market(alt);
    if (m && m.symbol) return { symbol: m.symbol, market: m };
  } catch {}

  // Last: attempt a scan of markets for same base/quote ignoring suffixes
  const baseOnly = base.replace(/[^A-Z0-9]/g, '');
  const quoteOnly = (quoteMaybe || 'USDT').replace(/[^A-Z0-9]/g, '');
  for (const mId in ex.markets) {
    const m = ex.markets[mId];
    if (String(m.base).toUpperCase() === baseOnly && String(m.quote).toUpperCase() === quoteOnly) {
      return { symbol: m.symbol, market: m };
    }
  }

  throw new Error(`No market found for ${tvSymbol} on ${ex.id} (${ex.options?.defaultType || ''})`);
}

function symbolMaybe(s, ex) {
  // If user already provided "AAA/BBB:BBB", ccxt.market() expects that exact format;
  // else pass-thru.
  return s;
}

/** Free quote balance (USDT/USDC/etc) – unified for spot/swap/futures. */
export async function fetchFreeQuoteBalance(ex, market) {
  // Try unified private balance call
  try {
    const bal = await ex.fetchBalance();
    // Prefer total/free on quote currency
    const q = String(market.quote).toUpperCase();
    const w = bal?.free?.[q] ?? bal?.total?.[q] ?? 0;
    return Number(w) || 0;
  } catch (e) {
    // If auth missing, return 0 to force "insufficient" error messaging
    return 0;
  }
}

/**
 * Compute an order size that:
 *  - uses min(capitalUSD, freeQuote) * leverage
 *  - respects price tick size & amount step size
 *  - enforces minQty and minCost (if can’t afford -> explicit error)
 * Returns: { qty, price, notional, usdToUse }
 */
export function computeSizedOrder(ex, market, rawPrice, capitalUSD, leverage, freeQuote, opts = {}) {
  if (!rawPrice || rawPrice <= 0) throw new Error(`Invalid price (${rawPrice})`);

  // Round price to tick size
  const tick = Number(market.precision?.price ?? market.info?.tickSize ?? 0);
  const px = roundToTick(rawPrice, tick);

  // Quote we can actually deploy
  const usdAvail = Math.max(0, Number(freeQuote || 0));
  const usdCap   = Math.max(0, Number(capitalUSD || 0));
  const usdToUse = Math.min(usdCap, usdAvail);

  // Initial qty (unrounded)
  const notionalTarget = usdToUse * Math.max(1, Number(leverage || 1));
  let qty = notionalTarget / px;

  // Round qty down to step size
  const step = Number(market.precision?.amount ?? market.info?.stepSize ?? 0);
  qty = floorToStep(qty, step);

  const minQty  = numSafe(market.limits?.amount?.min);
  const minCost = numSafe(market.limits?.cost?.min);

  // If rounding wiped qty to 0, see if we can bump to minQty affordably
  if (qty <= 0 && minQty > 0) {
    const requiredNotional = minQty * px;
    const requiredQuote = requiredNotional / Math.max(1, Number(leverage || 1));
    if (requiredQuote <= usdToUse + 1e-8) {
      // we can afford minQty – use it
      qty = minQty;
    }
  }

  // Enforce minQty
  if (minQty > 0 && qty > 0 && qty < minQty) {
    // Try bump to minQty if we can afford it
    const reqNotional = minQty * px;
    const reqQuote = reqNotional / Math.max(1, Number(leverage || 1));
    if (reqQuote <= usdToUse + 1e-8) {
      qty = minQty;
    }
  }

  // After bump, ensure qty is >= step and not zero
  qty = floorToStep(qty, step);
  if (!qty || qty <= 0) {
    // compute minimum required capital for a valid order
    const minQtyEff = Math.max(minQty || step || 0, step || 0);
    const reqNotional = minQtyEff * px;
    const reqQuote = reqNotional / Math.max(1, Number(leverage || 1));
    throw new Error(
      `Computed qty <= 0 after rounding (min size too large). ` +
      `minQty=${minQty||'n/a'} step=${step||'n/a'} tick=${tick||'n/a'} ` +
      `need >= ${reqQuote.toFixed(2)} ${market.quote} of capital (at lev=${leverage})`
    );
  }

  // Enforce minCost (notional)
  const notional = qty * px;
  if (minCost > 0 && notional < minCost - 1e-10) {
    // try to bump to meet minCost if we can afford it
    const neededQty = ceilToStep(minCost / px, step);
    const neededNotional = neededQty * px;
    const neededQuote = neededNotional / Math.max(1, Number(leverage || 1));
    if (neededQuote <= usdToUse + 1e-8) {
      qty = neededQty;
    } else {
      throw new Error(
        `Notional ${notional.toFixed(6)} < minCost ${minCost}. ` +
        `Need capital >= ${neededQuote.toFixed(2)} ${market.quote} (lev=${leverage}).`
      );
    }
  }

  // Final round (safety)
  qty = floorToStep(qty, step);
  return { qty, price: px, notional: qty * px, usdToUse };
}

function numSafe(n) {
  const x = Number(n);
  return Number.isFinite(x) && x > 0 ? x : 0;
}
function roundToTick(px, tick) {
  if (!tick || tick <= 0) return px;
  return Math.round(px / tick) * tick;
}
function floorToStep(qty, step) {
  if (!step || step <= 0) return qty;
  return Math.floor(qty / step) * step;
}
function ceilToStep(qty, step) {
  if (!step || step <= 0) return qty;
  return Math.ceil(qty / step) * step;
}

/**
 * Place a post-only LIMIT using CCXT with best-effort params per venue.
 * Throws exchange error with original message if rejected.
 */
export async function placePostOnlyLimit(ex, market, side, qty, price, { hedgeMode = true, accountType = 'futures', marginMode = 'cross' } = {}) {
  const symbol = market.symbol;
  const params = {};

  const exid = ex.id;

  // Post-only flags per venue
  if (exid.startsWith('binance')) {
    // GTX = Post Only on Binance futures
    params.timeInForce = 'GTX';
    if (hedgeMode && market.linear !== undefined) {
      // CCXT sets hedge via positionSide param on binance futures
      params.positionSide = (side === 'buy') ? 'LONG' : 'SHORT';
    }
    // reduceOnly on entries must be false or omitted
  } else if (exid === 'bybit') {
    params.postOnly = true;
    if (hedgeMode) params.positionIdx = (side === 'buy') ? 1 : 2; // 1=long, 2=short
  } else if (exid === 'okx') {
    params.postOnly = true;
    params.tdMode = marginMode === 'isolated' ? 'isolated' : 'cross';
    if (hedgeMode) params.posSide = (side === 'buy') ? 'long' : 'short';
  } else if (exid === 'bitget') {
    params.postOnly = true;
    if (hedgeMode) params.posSide = (side === 'buy') ? 'long' : 'short';
  } else {
    // generic
    params.postOnly = true;
  }

  // Try once; if venue complains about hedge param, retry without hedge-only bits
  try {
    const symbolToSend = (exid === 'okx' && ex.markets?.[symbol]?.id) 
      ? ex.markets[symbol].id 
      : symbol;
    return await ex.createOrder(symbolToSend, 'limit', side, qty, price, params);
  } catch (e) {
    const msg = String(e?.message || '');
    if (/position side/i.test(msg) || /position idx/i.test(msg) || /posSide/i.test(msg)) {
      const retry = { ...params };
      delete retry.positionSide;
      delete retry.positionIdx;
      delete retry.posSide;
      // keep post-only
      const symbolToSend = (exid === 'okx' && ex.markets?.[symbol]?.id) 
        ? ex.markets[symbol].id 
        : symbol;
      return await ex.createOrder(symbolToSend, 'limit', side, qty, price, retry);
    }
    throw e;
  }
}
