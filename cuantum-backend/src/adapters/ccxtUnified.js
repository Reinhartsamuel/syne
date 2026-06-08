// src/adapters/ccxtUnified.js
import ccxt from 'ccxt';
import { marketCache, CACHE_TTL } from './marketCache.js';

const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';

// ---------------------------------------------------------------------------
// Client cache — reuse ccxt instances by venue+credentials to prevent OOM
// ---------------------------------------------------------------------------
const _clientCache = new Map();          // cacheKey -> { instance, lastUsed }
const CLIENT_CACHE_TTL = 30 * 60 * 1000; // 30 min

function _evictStaleClients() {
  const now = Date.now();
  for (const [key, entry] of _clientCache) {
    if (now - entry.lastUsed > CLIENT_CACHE_TTL) {
      _clientCache.delete(key);
    }
  }
}

// Run eviction every 10 minutes
setInterval(_evictStaleClients, 10 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// Client bootstrap
// ---------------------------------------------------------------------------

function makeOkxClOrdId(brokerCode) {
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  return (brokerCode + suffix).slice(0, 32);
}


export function getClient(venue, { apiKey, apiSecret, apiPass, accountType } = {}) {
  const id = (venue || '').toLowerCase();
  if (!ccxt[id]) throw new Error(`Unsupported venue: ${venue}`);

  // defaultType: futures/swap for these venues, else spot
  let defaultType = 'spot';

  if (accountType === 'spot') {
    defaultType = 'spot';
  } else {
    // Legacy / Futures behavior
    defaultType =
      id.includes('binance')
        ? 'future'
        : id === 'okx' || id === 'bybit' || id === 'bitget'
        ? 'swap'
        : 'spot';
  }

  // Build a deterministic cache key from venue + credentials + account type
  const cacheKey = `${id}:${apiKey || '_public_'}:${defaultType}`;

  const cached = _clientCache.get(cacheKey);
  if (cached) {
    cached.lastUsed = Date.now();
    return cached.instance;
  }

  const opts = {
    apiKey,
    secret: apiSecret,
    password: apiPass,
    enableRateLimit: true,
    timeout: 20000,
    options: { 
      defaultType,
      recvWindow: 10000,
    },
  };

  const instance = new ccxt[id](opts);
  _clientCache.set(cacheKey, { instance, lastUsed: Date.now() });
  return instance;
}

export async function loadMarketsSafe(ex) {
  try {
    // If already loaded on this instance, skip
    if (ex.markets && Object.keys(ex.markets).length > 0) return;

    // Check global cache
    const now = Date.now();
    const type = ex.options?.defaultType || 'spot';
    const cacheKey = `${ex.id}:${type}`;
    const cached = marketCache[cacheKey];
    
    if (cached && (now - cached.timestamp < CACHE_TTL)) {
      if (DBG) console.log(`[MKTS][safe] Loading ${cacheKey} markets from cache`);
      ex.setMarkets(cached.markets);
      return;
    }

    // Load fresh
    if (DBG) console.log(`[MKTS][safe] Fetching fresh markets for ${cacheKey}`);
    const markets = await ex.loadMarkets();
    
    // Update cache
    marketCache[cacheKey] = { timestamp: now, markets };

  } catch (e) {
    // OKX frequently fails private asset endpoints — ignore
    console.warn(
      `[MKTS][safe] ${ex.id} loadMarkets skipped: ${e.message}`
    );

    // Fallback: ensure markets object exists
    if (!ex.markets) ex.markets = {};
  }
}


export async function loadMarkets(ex) {
  try {
    // Fast-path: if this client instance already has markets loaded, skip entirely
    if (ex.markets && Object.keys(ex.markets).length > 0) return;

    // Check global cache first
    const now = Date.now();
    const type = ex.options?.defaultType || 'spot';
    const cacheKey = `${ex.id}:${type}`;
    const cached = marketCache[cacheKey];
    
    if (cached && (now - cached.timestamp < CACHE_TTL)) {
      if (DBG) console.log(`[MKTS] Loading ${cacheKey} markets from cache`);
      ex.setMarkets(cached.markets);
      return;
    }

    // Load fresh
    if (DBG) console.log(`[MKTS] Fetching fresh markets for ${cacheKey}`);
    const markets = await ex.loadMarkets();
    
    // Update cache
    marketCache[cacheKey] = { timestamp: now, markets };

  } catch (e) {
    if (DBG) console.log(`[MKTS][warn] ${ex.id} loadMarkets failed: ${e.message}`);
    if (!ex.markets) ex.markets = {};
  }
}

// ---------------------------------------------------------------------------
// Symbol resolution
// ---------------------------------------------------------------------------

function parseBaseQuote(tvSymbol) {
  if (!tvSymbol) return { base: 'BTC', quote: 'USDT' };

  let raw = tvSymbol.includes(':') ? tvSymbol.split(':')[0] : tvSymbol; // drop ":USDT"
  raw = raw.replace('.P', '').replace('PERP', '').replace('-PERP', '');

  if (raw.includes('/')) {
    const [b, q] = raw.split('/');
    return { base: b.toUpperCase(), quote: (q || 'USDT').toUpperCase() };
  }

  const m = raw.match(/^([A-Z0-9]+)(USDT|USD)$/i);
  if (m) return { base: m[1].toUpperCase(), quote: m[2].toUpperCase() };

  return { base: raw.toUpperCase(), quote: 'USDT' };
}


// ---------------------------------------------------------------------------
// Take Profit helper (0.2% move from entry)
// ---------------------------------------------------------------------------
export function calcTpPrice({
  side,
  entryPrice,
  tpOffsetPct = 0.002,
  ex,
  symbol,
}) {
  const raw =
    side === 'buy'
      ? entryPrice * (1 + tpOffsetPct)
      : entryPrice * (1 - tpOffsetPct);

  try {
    return Number(ex.priceToPrecision(symbol, raw));
  } catch {
    return Number(raw);
  }
}

/**
 * Normalize ANY incoming symbol (TV / raw / ccxt) into a valid ccxt market symbol.
 * This MUST be used before setLeverage / setPositionMode / createOrder.
 */
export async function normalizeSymbol(ex, venue, inputSymbol) {
  if (!inputSymbol) throw new Error('normalizeSymbol: missing symbol');

  await loadMarketsSafe(ex);

  // already valid
  if (ex.markets?.[inputSymbol]) {
    const m = ex.markets[inputSymbol];
    const wantSwap = ex.options?.defaultType === 'swap' || ex.options?.defaultType === 'future';
    
    // If we want swap/future, but this is a spot-only market, skip early return
    // and proceed to resolveMarketSymbol to find the correct contract
    const isSpotOnly = m.spot && !m.swap && !m.future && !m.contract;
    
    if (!(wantSwap && isSpotOnly)) {
      return inputSymbol;
    }
  }

  // try resolving
  const resolved = resolveMarketSymbol(ex, venue, inputSymbol);

  if (!ex.markets?.[resolved]) {
    throw new Error(
      `[normalizeSymbol] failed: ${inputSymbol} → ${resolved}`
    );
  }

  return resolved;
}

/**
 * Resolve the *USDT-linear futures* symbol whenever possible.
 */
export function resolveMarketSymbol(ex, venue, tvSymbol) {
  if (!tvSymbol) throw new Error('Missing symbol');
  if (!ex.markets || !Object.keys(ex.markets).length) {
    throw new Error('Markets not loaded');
  }

  // ✅ HARD STOP: already a valid CCXT symbol
  // ... but verify it matches the client mode (e.g. don't return Spot symbol for Swap client)
  if (ex.markets[tvSymbol]) {
    const m = ex.markets[tvSymbol];
    const wantSwap = ex.options?.defaultType === 'swap' || ex.options?.defaultType === 'future';
    
    // If we want swap/future, but this is a spot-only market, skip the hard stop
    const isSpotOnly = m.spot && !m.swap && !m.future && !m.contract;
    
    if (!(wantSwap && isSpotOnly)) {
      return tvSymbol;
    }
  }

  const exchangeId = (ex?.id || venue || '').toLowerCase();
  const { base, quote } = parseBaseQuote(tvSymbol);

  // =====================================================
  // 🔥 BYBIT — FORCE LINEAR USDT PERPETUAL
  // =====================================================
  if (exchangeId.startsWith('bybit')) {
    const linear = `${base}/USDT:USDT`;
    if (ex.markets[linear]) return linear;

    for (const m of Object.values(ex.markets)) {
      if (
        m?.contract === true &&
        m?.linear === true &&
        (m?.settle || '').toUpperCase() === 'USDT' &&
        (m?.base || '').toUpperCase() === base
      ) {
        return m.symbol;
      }
    }

    throw new Error(`[Bybit] No linear USDT contract found for ${base}`);
  }

  // =====================================================
  // 🔥 OKX — FORCE USDT SWAP (NEVER OPTIONS / INVERSE)
  // =====================================================
  if (exchangeId === 'okx') {
    // 1️⃣ Absolute preferred
    const perp = `${base}/USDT:USDT`;
    if (ex.markets[perp]) return perp;

    // 2️⃣ Strict scan
    for (const m of Object.values(ex.markets)) {
      if (!m || m.active === false) continue;

      if (
        m.swap === true &&
        m.linear === true &&
        m.option !== true &&
        (m.settle || '').toUpperCase() === 'USDT' &&
        (m.base || '').toUpperCase() === base
      ) {
        return m.symbol;
      }
    }

    throw new Error(`[OKX] No USDT perpetual swap found for ${base}`);
  }

  // =====================================================
  // 🔥 BITGET — FORCE MIX/USDT-FUTURES
  // =====================================================
  if (exchangeId === 'bitget') {
    const perp = `${base}/USDT:USDT`;
    if (ex.markets[perp]) return perp;

    for (const m of Object.values(ex.markets)) {
      if (
        m.swap === true &&
        m.linear === true &&
        (m.settle || '').toUpperCase() === 'USDT' &&
        (m.base || '').toUpperCase() === base
      ) {
        return m.symbol;
      }
    }
    // Fallback: If no swap found, maybe throw?
    // But for now let it fall through to "OTHER EXCHANGES" if strict check fails,
    // though "OTHER EXCHANGES" logic is very similar.
    // The main benefit here is checking `swap === true` explicitly.
    // "OTHER EXCHANGES" checks `contract === true` which might include options or futures.
  }

  // =====================================================
  // OTHER EXCHANGES — BEST USDT CONTRACT
  // =====================================================
  let best = null;

  for (const m of Object.values(ex.markets)) {
    if (!m || m.active === false) continue;
    if ((m.base || '').toUpperCase() !== base) continue;

    const isContract = !!m.contract;
    const settle = (m.settle || '').toUpperCase();
    const q = (m.quote || '').toUpperCase();

    if (isContract && settle === 'USDT') {
      best = m;
      if (q === 'USDT') break;
    }
  }

  if (best) return best.symbol;

  // =====================================================
  // SPOT FALLBACK (Conditional)
  // =====================================================
  const wantSwap = ex.options?.defaultType === 'swap' || ex.options?.defaultType === 'future';
  
  if (!wantSwap) {
    const spot = `${base}/${quote}`;
    if (ex.markets[spot]) return spot;
  } else {
    // If we wanted swap/future, DO NOT return spot.
    // Throwing error here ensures we don't accidentally trade spot.
    throw new Error(
      `[resolveMarketSymbol] No FUTURES/SWAP market found for ${base}/${quote} on ${exchangeId} (mode=${ex.options?.defaultType})`
    );
  }

  throw new Error(
    `[resolveMarketSymbol] no market for ${base}/${quote} on ${exchangeId}`,
  );
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

export async function fetchAvailableUSD(ex, _venue) {
  try {
    const bal = await ex.fetchBalance();

    // Bybit V5 Unified Account Specific Check (Priority)
    // "totalAvailableBalance" is the most accurate "spending power" for UTA
    if (ex.id === 'bybit' && bal?.info?.result?.list?.[0]?.totalAvailableBalance) {
       return Number(bal.info.result.list[0].totalAvailableBalance);
    }

    if (bal?.USDT?.free != null) return Number(bal.USDT.free);
    if (bal?.USDT?.total != null) return Number(bal.USDT.total);
    if (bal?.free?.USDT != null) return Number(bal.free.USDT);
    if (bal?.total?.USDT != null) return Number(bal.total.USDT);
    if (bal?.free?.USD != null) return Number(bal.free.USD);
    if (bal?.USD?.free != null) return Number(bal.USD.free);
  } catch (e) {
    if (DBG) console.log(`[BAL][warn] ${ex.id} ${e.message}`);
  }
  return 0;
}

export async function fetchTotalBalanceUSD(ex) {
  try {
    const bal = await ex.fetchBalance();
    if (bal?.USDT?.total != null) return Number(bal.USDT.total);
    if (bal?.total?.USDT != null) return Number(bal.total.USDT);
    if (bal?.USD?.total != null) return Number(bal.USD.total);
    if (bal?.total?.USD != null) return Number(bal.total.USD);
    
    // fallback to free if total missing
    if (bal?.USDT?.free != null) return Number(bal.USDT.free);
    if (bal?.free?.USDT != null) return Number(bal.free.USDT);
  } catch (e) {
    if (DBG) console.log(`[BAL][total][warn] ${ex.id} ${e.message}`);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Trading mode / leverage / hedge (FORCE HEDGE MODE)
// ---------------------------------------------------------------------------
export async function setTradingMode(
  ex,
  venue,
  symbol,
  {
    leverage = 3,
    marginMode = 'isolated',
    hedgeMode = true,
  } = {},
) {
  await loadMarketsSafe(ex);

  // =====================================================
  // 🔥 HARD SYMBOL NORMALIZATION (ABSOLUTE FIX)
  // =====================================================
  if (!ex.markets?.[symbol]) {
    const resolved = resolveMarketSymbol(ex, venue, symbol);

    if (!ex.markets?.[resolved]) {
      throw new Error(
        `[MODE] symbol normalization failed: ${symbol} → ${resolved}`,
      );
    }

    if (DBG) {
      console.log(`[MODE] normalized symbol ${symbol} → ${resolved}`);
    }

    symbol = resolved;
  }

  const id = (venue || ex?.id || '').toLowerCase();

  // ✅ DEFINE cfgMarginMode *AFTER* normalization
  const cfgMarginMode =
    (marginMode || 'isolated').toLowerCase() === 'isolated'
      ? 'isolated'
      : 'cross';

  const lev =
    Number.isFinite(Number(leverage)) && Number(leverage) >= 1
      ? Math.min(125, Number(leverage))
      : 1;

  if (DBG) {
    console.log(
      `[MODE][${id}] leverage=${lev} marginMode=${cfgMarginMode} hedge=${hedgeMode} symbol=${symbol}`,
    );
  }

  // 🔽 KEEP THE REST OF YOUR FUNCTION UNCHANGED


  // =====================================================
  // 1️⃣ POSITION MODE (HEDGE)
  // =====================================================
  if (typeof ex.setPositionMode === 'function') {
    try {
      if (id.startsWith('bybit')) {
        await ex.setPositionMode(true, symbol, { category: 'linear' });
      } else {
        await ex.setPositionMode(true);
      }
    } catch (e) {
      // ignore (already set / not supported)
      if (DBG) {
        console.log(`[MODE][${id}] setPositionMode ignored: ${e.message}`);
      }
    }
  }

  // =====================================================
  // 2️⃣ MARGIN MODE
  // =====================================================

  // ❌ BITGET — NEVER call setMarginMode
  if (id === 'bitget') {
    if (DBG) {
      console.log(
        `[MODE][bitget] marginMode=${cfgMarginMode} will be enforced via order tdMode`,
      );
    }
  }
else if (id === 'okx') {
  // =====================================================
  // 1️⃣ ENABLE HEDGE MODE (LONG + SHORT)
  // =====================================================
  try {
    await ex.setPositionMode(true, symbol, {
      marginMode: cfgMarginMode, // 🔑 REQUIRED BY OKX
    });

    if (DBG) {
      console.log(`[MODE][okx] hedge mode enabled ✔`);
    }
  } catch (e) {
    // OKX throws if already enabled → safe to ignore
    if (DBG) {
      console.log(`[MODE][okx] setPositionMode ignored: ${e.message}`);
    }
  }

  // =====================================================
  // 2️⃣ SET LEVERAGE (MUST SPECIFY posSide)
  // =====================================================
  try {
    await ex.setLeverage(lev, symbol, {
      marginMode: cfgMarginMode,
      posSide: 'long',
    });

    await ex.setLeverage(lev, symbol, {
      marginMode: cfgMarginMode,
      posSide: 'short',
    });

    if (DBG) {
      console.log(
        `[MODE][okx] leverage=${lev} marginMode=${cfgMarginMode} posSide=long+short ✔`,
      );
    }
  } catch (e) {
    console.log(`[MODE][okx] setLeverage failed: ${e.message}`);
  }

  return true;
}



  // ✅ BINANCE
  else if (id.includes('binance')) {
    try {
      await ex.setMarginMode(cfgMarginMode, symbol);
    } catch (e) {
      // Binance throws if already set or position exists → safe to ignore
      if (DBG) {
        console.log(`[MODE][binance] setMarginMode ignored: ${e.message}`);
      }
    }
  }

  // =====================================================
  // 3️⃣ LEVERAGE
  // =====================================================
  try {
    if (id.startsWith('bybit')) {
      // CCXT handles buyLeverage/sellLeverage conversion to string automatically
      await ex.setLeverage(lev, symbol);
    }

    else if (id === 'bitget') {
      await ex.setLeverage(lev, symbol, {
        productType: 'USDT-FUTURES',
        marginCoin: 'USDT',
      });
    }

    else if (id.includes('binance')) {
      await ex.setLeverage(lev, symbol);
    }
  } catch (e) {
    console.log(`[MODE][${id}] setLeverage failed: ${e.message}`);
  }

  if (DBG) {
    console.log(`[MODE][${id}] trading mode configured ✔`);
  }

  return true;
}


// ---------------------------------------------------------------------------
/** Precision / pre-check helpers */
// ---------------------------------------------------------------------------

function priceToStep(ex, mkt, px) {
  try {
    return Number(ex.priceToPrecision(mkt.symbol, px));
  } catch {
    return Number(px);
  }
}
function qtyToStep(ex, mkt, qty) {
  try {
    return Number(ex.amountToPrecision(mkt.symbol, qty));
  } catch {
    return Number(qty);
  }
}
function getMinQty(mkt) {
  return Number(mkt?.limits?.amount?.min || 0);
}
function getMinCost(mkt) {
  return Number(mkt?.limits?.cost?.min || 0);
}

/**
 * Ensure qty/price satisfy exchange step sizes & minimums.
 */
export function preCheckAndRound(
  market,
  price,
  qty,
  leverage = 5,
  exInstance = null,
) {
  const ex =
    exInstance ||
    market?.exchange || {
      priceToPrecision: (_s, p) => p,
      amountToPrecision: (_s, q) => q,
      id: 'unknown',
    };

  // -----------------------------
  // 1️⃣ Precision rounding
  // -----------------------------
  const pxR0 = (() => {
    try {
      return Number(ex.priceToPrecision(market.symbol, price));
    } catch {
      return Number(price);
    }
  })();

  const isOkxContract =
    ex.id === 'okx' && (market?.contract || market?.swap || market?.future);
  const ctVal = isOkxContract
    ? Number(market?.contractSize || market?.info?.ctVal || 0)
    : 0;

  // -----------------------------
  // 2️⃣ Exchange minimums & Step
  // -----------------------------
  const rawMinQty = Number(market?.limits?.amount?.min || 0);
  const mCost = Number(market?.limits?.cost?.min || 0);
  const mQty = isOkxContract && ctVal > 0 ? rawMinQty * ctVal : rawMinQty;
  
  // Robust step size calculation
  let step = 0;
  if (market?.precision?.amount) {
    const p = Number(market.precision.amount);
    // 0 = DECIMAL_PLACES, 1 = SIGNIFICANT_DIGITS, 2 = TICK_SIZE
    if (ex.precisionMode === 0) { 
      step = Math.pow(10, -p);
    } else if (ex.precisionMode === 1) {
       // Significant digits - harder to handle linearly, fallback to amountToPrecision
       step = 0; 
    } else {
      step = p; 
    }
  }

  // -----------------------------
  // 3️⃣ Smart Quantity Rounding
  // -----------------------------
  let qR0 = 0;
  
  // Try smart rounding if we have a valid linear step
  if (isOkxContract && ctVal > 0) {
    const qtyContracts = qty / ctVal;
    let qContracts = 0;
    if (step > 0 && qtyContracts > 0) {
      const stepsRaw = qtyContracts / step;
      const stepsRounded = Math.floor(stepsRaw + 1e-9);
      const candidate = stepsRounded * step;
      try {
        qContracts = Number(ex.amountToPrecision(market.symbol, candidate));
      } catch {
        qContracts = candidate;
      }
    } else {
      try {
        qContracts = Number(ex.amountToPrecision(market.symbol, qtyContracts));
      } catch {
        qContracts = Number(qtyContracts);
      }
    }
    qR0 = qContracts * ctVal;
  } else if (step > 0 && qty > 0) {
    const stepsRaw = qty / step;
    // Round DOWN (floor) to ensure we don't exceed wallet/maxNotional
    const stepsRounded = Math.floor(stepsRaw + 1e-9);
    const candidate = stepsRounded * step;
    
    // Verify precision again (floating point drift)
    try {
      qR0 = Number(ex.amountToPrecision(market.symbol, candidate));
    } catch {
      qR0 = candidate;
    }
  } else {
    // Fallback to default
    try {
      qR0 = Number(ex.amountToPrecision(market.symbol, qty));
    } catch {
      qR0 = Number(qty);
    }
  }

  // 🚨 CRITICAL: Ensure we didn't round UP if it exceeds our input qty (budget cap)
  // If qR0 > qty, we must reduce it by one step (or more) to fit budget
  if (qR0 > qty + 1e-9) {
     if (step > 0) {
        qR0 -= isOkxContract && ctVal > 0 ? step * ctVal : step;
     } else {
        // If step is unknown, try to infer it or just fallback to floor-ish logic
        // But typically step is known if precision is enforced. 
        // If not, we might fail min-notional check later, but better than "insufficient funds".
        // Let's try to reduce by small epsilon or rely on amountToPrecision(TRUNCATE) if available?
        // Safest: try to re-round with floor logic if possible.
        // For now, let's assume if step is missing, we can't do much but hope. 
        // But actually, we CAN try to reduce.
        qR0 = qR0 * 0.999; // drastic fallback
        try { qR0 = Number(ex.amountToPrecision(market.symbol, qR0)); } catch {}
     }
  }

  // enforce minimum quantity
  let isMinQtyForced = false;
  if (mQty && qR0 < mQty) {
    if (isOkxContract && ctVal > 0) {
      let qContracts = rawMinQty;
      try {
        qContracts = Number(ex.amountToPrecision(market.symbol, rawMinQty));
      } catch {}
      qR0 = qContracts * ctVal;
    } else {
      try {
        // Round UP to minQty
        qR0 = Number(ex.amountToPrecision(market.symbol, mQty));
      } catch {
        qR0 = mQty;
      }
    }
    isMinQtyForced = true;
  }

  // enforce minimum notional (if exchange provides it)
  let notional0 = qR0 * pxR0;
  if (mCost && notional0 < mCost) {
    let needQty = mCost / pxR0;
    
    if (isOkxContract && ctVal > 0) {
      let needContracts = needQty / ctVal;
      if (step > 0) {
        const steps = Math.ceil(needContracts / step);
        needContracts = steps * step;
      }
      try {
        needContracts = Number(ex.amountToPrecision(market.symbol, needContracts));
      } catch {}
      qR0 = needContracts * ctVal;
    } else {
      if (step > 0) {
        const steps = Math.ceil(needQty / step);
        needQty = steps * step;
      }

      try {
        qR0 = Number(ex.amountToPrecision(market.symbol, needQty));
      } catch {
        qR0 = needQty;
      }
    }
    notional0 = qR0 * pxR0;
    isMinQtyForced = true; // effectively forced by min cost
  }

  // -----------------------------
  // 3️⃣ Wallet requirement
  // -----------------------------
  const finalNotional = qR0 * pxR0;
  const needWalletUSD = finalNotional / Math.max(1, leverage);

  if (!qR0 || qR0 <= 0 || !Number.isFinite(qR0)) {
    return {
      ok: false,
      reason: 'qty-rounded-zero',
      qtyRounded: 0,
      pxRounded: pxR0,
      needWalletUSD,
      minQty: mQty,
      minCost: mCost,
      isMinQtyForced: false,
    };
  }

  // ----------------------------------------------------
  // 🔥 OKX STRICT CHECK (CRITICAL FIX)
  // ----------------------------------------------------
  // OKX does NOT expose minCost, but still enforces
  // minQty * price / leverage >= wallet
  if (isOkxContract && rawMinQty > 0 && ctVal > 0) {
    const minNotional = rawMinQty * ctVal * pxR0;
    const minWalletUSD = minNotional / Math.max(1, leverage);

    if (needWalletUSD + 1e-8 < minWalletUSD) {
      return {
        ok: false,
        reason: 'insufficient-wallet-for-min-qty',
        qtyRounded: rawMinQty * ctVal,
        pxRounded: pxR0,
        needWalletUSD: minWalletUSD,
        minQty: rawMinQty * ctVal,
        minCost: mCost,
      };
    }
  }

  // -----------------------------
  // ✅ VALID ORDER
  // -----------------------------
  return {
    ok: true,
    qtyRounded: qR0,
    pxRounded: pxR0,
    needWalletUSD,
    minQty: mQty,
    minCost: mCost,
    isMinQtyForced,
  };
}


// Legacy quantize helper
function quantize(ex, market, { qty, price }) {
  const m = market || {};
  const minQty = m.limits?.amount?.min ?? 0;
  const minCost = m.limits?.cost?.min ?? 0;

  let q = qtyToStep(ex, m, qty);
  const p = priceToStep(ex, m, price);

  if (minQty && q < Number(minQty)) q = Number(minQty);
  if (minCost && p * q < Number(minCost)) {
    const needed = Number(minCost) / p;
    q = qtyToStep(ex, m, needed);
  }

  return { qty: Number(q), price: Number(p), minQty, minCost };
}



export async function waitForOrderFilled(ex, orderId, symbol, timeoutMs = 48 * 60 * 60 * 1000) {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const o = await ex.fetchOrder(orderId, symbol);

    if (o && o.status === 'closed') {
      return o;
    }

    if (o && o.status === 'canceled') {
      throw new Error('Order canceled');
    }

    await new Promise(r => setTimeout(r, 500));
  }

  throw new Error('Order fill timeout');
}

export async function placeBitgetPerEntryTpAfterFill(
  ex,
  symbol,
  entryOrder,
  entrySide,
  tpOffsetPct,
) {
  const filledQty = Number(entryOrder.filled);
  const avgPx = Number(entryOrder.average);

  if (!(filledQty > 0 && avgPx > 0)) {
    throw new Error('Invalid filled order');
  }

  const isLong = entrySide === 'buy';
  const closeSide = isLong ? 'sell' : 'buy';

  const rawTpPx = isLong
    ? avgPx * (1 + tpOffsetPct)
    : avgPx * (1 - tpOffsetPct);

  const tpPrice = Number(ex.priceToPrecision(symbol, rawTpPx));
  const qty = Number(ex.amountToPrecision(symbol, filledQty));

  const params = {
    productType: 'USDT-FUTURES',
    marginCoin: 'USDT',
    takeProfitPrice: tpPrice, // 🔑 ONLY SUPPORTED METHOD
  };

  return await ex.createOrder(
    symbol,
    'market',   // 🔑 REQUIRED
    closeSide,
    qty,
    undefined,
    params,
  );
}


export async function placeLimitUnifiedTPincluded(
  ex,
  venue,
  symbol,
  side,
  qty,
  price,
  {
    postOnly = true,
    reduceOnly = false,
    marginMode = marginMode,
    hedgeMode = true, // ignored, we force hedge anyway
    takeProfitPrice,  // optional override, usually not passed
  } = {},
) {
  const id = (venue || '').toLowerCase();
  await loadMarkets(ex);
  const mkt = ex.markets?.[symbol];
  if (!mkt) throw new Error(`Market not found: ${symbol}`);

  // 🔒 force hedge mode ON for order params as well
  const forcedHedge = true;
  const forcedMarginMode = (marginMode || 'cross').toLowerCase();

  // precision-safe rounding
  const q = (() => {
    try {
      return Number(ex.amountToPrecision(symbol, qty));
    } catch {
      return Number(qty);
    }
  })();
  const px = (() => {
    try {
      return Number(ex.priceToPrecision(symbol, price));
    } catch {
      return Number(price);
    }
  })();

  const haveTP = Number.isFinite(takeProfitPrice) && takeProfitPrice > 0;
  const tpRounded = haveTP
    ? (() => {
        try {
          return Number(ex.priceToPrecision(symbol, takeProfitPrice));
        } catch {
          return Number(takeProfitPrice);
        }
      })()
    : null;

  // ===== BITGET: inline per-entry TP via presetStopSurplusPrice =====
  if (id === 'bitget') {
    const qNum = Number(q);
    const pxNum = Number(px);
      
  const pxNumRaw = Number(px);

  // 🔧 Adjust pxNum: +1 for long, -1 for short
  const pxNumSelisih =
    side === 'buy'
      ? pxNumRaw + 1   // long: 88_000 -> 88_001
      : pxNumRaw - 1;  // short: 88_001 -> 88_000


    const tdMode =
      (forcedMarginMode || 'cross').toLowerCase() === 'isolated'
        ? 'isolated'
        : 'cross';

    const params = {
      // post-only on Bitget
      ...(postOnly ? { timeInForceValue: 'post_only' } : {}),
      tdMode,                                   // 'cross' or 'isolated'
      tradeSide: reduceOnly ? 'close' : 'open', // entries vs exits
      productType: 'USDT-FUTURES',
      ...(reduceOnly ? { reduceOnly: true } : {}),
    };

    // Inline TP per entry (partial TP – only this order size)
    if (!reduceOnly) {
      // use explicit takeProfitPrice if provided, else default 0.2% offset
      const tpOffsetPct = 0.002; // 0.2%
      const tpSelisih = 0.0001;
      const basePx = haveTP ? tpRounded : pxNum;
      const rawTpPx =
        side === 'buy'
          ? basePx * (1 + (haveTP ? 0 : tpOffsetPct))
          : basePx * (1 - (haveTP ? 0 : tpOffsetPct));

      const tpPxRounded = (() => {
        try {
          return Number(ex.priceToPrecision(symbol, rawTpPx));
        } catch {
          return Number(rawTpPx);
        }
      })();
      const rawTpPxSelisih =
        side === 'buy'
          ? basePx * (1 + (haveTP ? 0 : tpSelisih))
          : basePx * (1 - (haveTP ? 0 : tpSelisih));

      const tpPxSelisih = (() => {
        try {
          return Number(ex.priceToPrecision(symbol, rawTpPxSelisih));
        } catch {
          return Number(rawTpPxSelisih);
        }
      })();
      params.presetStopSurplusPrice = String(pxNumSelisih);
      // trigger on fill price / mark price. 'fill_price' works as a standard trigger
      params.presetStopSurplusType = 'limit_price';
      // If you want explicit market-execute on trigger:
      params.presetStopSurplusExecutePrice = String(tpPxRounded);
    }

    if (DBG) {
      console.log(
        `[ORDER][bitget] LIMIT ${side} ${symbol} q=${qNum} px=${pxNum} params=${JSON.stringify(
          params,
        )}`,
      );
    }

    const ord = await ex.createOrder(symbol, 'limit', side, qNum, pxNum, params);
    return ord;
  }

  // ===== OKX: Explicit Retry Logic (Hedge vs Net) =====
  if (id === 'okx') {
    const qNum = Number(q);
    const pxNum = Number(px);
    
    // Correct posSide logic:
    // Opening Long (Buy) -> long
    // Closing Long (Sell, reduceOnly) -> long
    // Opening Short (Sell) -> short
    // Closing Short (Buy, reduceOnly) -> short
    let targetPosSide = side === 'buy' ? 'long' : 'short';
    if (reduceOnly) {
       // If reducing, we are acting ON the position. 
       // Reducing a LONG means SELLING. side=sell. targetPosSide=long.
       // Reducing a SHORT means BUYING. side=buy. targetPosSide=short.
       targetPosSide = side === 'buy' ? 'short' : 'long';
    }

    const baseParams = {
      tdMode: forcedMarginMode === 'isolated' ? 'isolated' : 'cross',
      postOnly: !!postOnly,
      // 🚨 OKX V5: reduceOnly is "Only applicable to Net mode". 
      // In Hedge Mode, closing is defined by side + posSide.
      // sending reduceOnly=true with posSide causes "Parameter posSide error".
      ...(id === 'okx' ? {} : (reduceOnly ? { reduceOnly: true } : {})),
      ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
    };

    const symbolToSend = (id === 'okx' && ex.markets?.[symbol]?.id) 
      ? ex.markets[symbol].id 
      : symbol;

  const attempts = [
      // 1. Try Standard Hedge Mode (explicit posSide)
      { ...baseParams, posSide: targetPosSide },
    ];

    let lastErr = null;
    for (let i = 0; i < attempts.length; i++) {
      try {
        if (DBG || true) // Force log for debugging
          console.log(`[OKX][Retry${i}] ${side} ${symbolToSend} (orig=${symbol}) params=${JSON.stringify(attempts[i])}`);
          
        const ord = await ex.createOrder(symbolToSend, 'limit', side, qNum, pxNum, attempts[i]);
        return ord;
      } catch (e) {
        lastErr = e;
        console.warn(`[OKX][Retry${i}] Failed: ${e.message}`);
      }
    }
    throw lastErr || new Error('OKX createOrder failed after retries');
  }

  // ===== Other exchanges via compatibility attempts =====
  let params = {};
      const qNum = Number(q);
    const pxNum = Number(px);
      
  const pxNumRaw = Number(px);

  // 🔧 Adjust pxNum: +1 for long, -1 for short
  const pxNumSelisih =
    side === 'buy'
      ? pxNumRaw + 1   // long: 88_000 -> 88_001
      : pxNumRaw - 1;  // short: 88_001 -> 88_000


  // 🔧 Adjust pxNum: +1 for long, -1 for short
  const tpOffsetPct = 0.002; // 0.2%
      const tpSelisih = 0.0001;
      const basePx = haveTP ? tpRounded : pxNum;
      const rawTpPx =
        side === 'buy'
          ? basePx * (1 + (haveTP ? 0 : tpOffsetPct))
          : basePx * (1 - (haveTP ? 0 : tpOffsetPct));

      const tpPxRounded = (() => {
        try {
          return Number(ex.priceToPrecision(symbol, rawTpPx));
        } catch {
          return Number(rawTpPx);
        }
      })();
      const rawTpPxSelisih =
        side === 'buy'
          ? basePx * (1 + (haveTP ? 0 : tpSelisih))
          : basePx * (1 - (haveTP ? 0 : tpSelisih));


  // ===== Other exchanges via compatibility attempts =====
  
  if (id.includes('binance')) {
    // Binance: plain LIMIT entry, no inline TP.
    // TP is always handled later by the watcher.
    params = {
      ...(reduceOnly ? { reduceOnly: true } : {}),
      timeInForce: postOnly ? 'GTX' : 'GTC',
      ...(forcedHedge ? { positionSide: side === 'buy' ? 'LONG' : 'SHORT' } : {}),
      // ⛔ no takeProfitPrice 
    };
  } else if (id === 'bybit' || id === 'bybitusdm' || id === 'bybit2') {
    params = {
      category: 'linear',
      ...(postOnly ? { timeInForce: 'PostOnly' } : {}),
      ...(reduceOnly ? { reduceOnly: true } : {}),
      positionIdx: forcedHedge ? (side === 'buy' ? 1 : 2) : 0,

      // ✅ CCXT-CORRECT INLINE PARTIAL TP
      ...(haveTP
        ? {
            tpslMode: 'Partial', // IMPORTANT: must exist
            takeProfit: {
              triggerPrice: tpRounded, // 🔑 REQUIRED NESTED FORMAT
            },
          }
        : {}),
    };
  } else {
    // Default: try unified takeProfitPrice if supported
    params = {
      ...(reduceOnly ? { reduceOnly: true } : {}),
      ...(postOnly ? { postOnly: true } : {}),
      ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
    };
  }

  const symbolToSend = (id === 'okx' && ex.markets?.[symbol]?.id) 
    ? ex.markets[symbol].id 
    : symbol;

  const attempts = [
    params,
    id.includes('binance')
      ? { ...params, timeInForce: 'GTC' }
      : id.startsWith('bybit')
      ? { ...params, timeInForce: undefined }
      : { ...params },
    
    id.includes('binance')
      ? (() => {
          const p = { ...params };
          delete p.positionSide;
          return p;
        })()
      : { ...params },
  ];

  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    try {
      if (DBG && i > 0)
        console.log(
          `[CompatRetry] ${ex.id} retry#${i} params=${JSON.stringify(
            attempts[i],
          )}`,
        );
      const ord = await ex.createOrder(symbolToSend, 'limit', side, q, px, attempts[i]);
      return ord;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('createOrder failed');
}


function normalizeQtyForExchange(ex, market, baseQty) {
  // OKX swap uses contracts, not base qty
  if (ex.id === 'okx' && market.contract === true) {
    const ctVal =
      Number(market.contractSize || market.info?.ctVal || 1);

    if (!ctVal || !Number.isFinite(ctVal)) {
      throw new Error(`[OKX] invalid contract size for ${market.symbol}`);
    }

    const contracts = baseQty / ctVal;
    return Number(
      ex.amountToPrecision(market.symbol, contracts),
    );
  }

  // Other exchanges: base qty as-is
  return Number(
    ex.amountToPrecision(market.symbol, baseQty),
  );
}


// ---------------------------------------------------------------------------
/**
 * placeLimitUnified: unified createOrder wrapper with exchange-specific params and retries.
 * Includes extended Bybit fallback detection and permutations to handle "position idx" issues.
 */
export async function placeLimitUnified(
  ex,
  venue,
  symbol,
  side,
  qty,
  price,
  leverageOrOptions,
  maybeOptions,
) {
  const options =
    leverageOrOptions &&
    typeof leverageOrOptions === 'object' &&
    !Array.isArray(leverageOrOptions)
      ? leverageOrOptions
      : maybeOptions || {};
  const {
    postOnly = true,
    reduceOnly = false,
    marginMode = 'isolated',
    hedgeMode = true,
    takeProfitPrice,
  } = options;
  const id = (venue || ex.id || '').toLowerCase();
  await loadMarkets(ex);
  const mkt = ex.markets?.[symbol];
  if (!mkt) throw new Error(`Market not found: ${symbol}`);

  // 🔒 force hedge mode ON for order params as well
  // BUT only for contracts (Swap/Future). Spot does not support Hedge mode params like posSide.
  const isContract = mkt.contract || mkt.swap || mkt.future || mkt.option || (mkt.type && mkt.type !== 'spot');
  const forcedHedge = !!isContract;
  const forcedMarginMode = (marginMode || 'isolated').toLowerCase();

  // precision-safe rounding
const q = normalizeQtyForExchange(ex, mkt, qty);

  const px = (() => {
    try {
      return Number(ex.priceToPrecision(symbol, price));
    } catch {
      return Number(price);
    }
  })();

  const haveTP = Number.isFinite(takeProfitPrice) && takeProfitPrice > 0;
  const tpRounded = haveTP
    ? (() => {
        try {
          return Number(ex.priceToPrecision(symbol, takeProfitPrice));
        } catch {
          return Number(takeProfitPrice);
        }
      })()
    : null;

  // ---------------- BYBIT: proactive detection for positionIdx support ----------------
  let bybitSupportsPositionIdx = true;
  if (ex.id && ex.id.startsWith('bybit')) {
    try {
      const pos = await (typeof ex.fetchPositions === 'function'
        ? ex.fetchPositions([symbol]).catch(() => null)
        : Promise.resolve(null));
      if (Array.isArray(pos) && pos.length) {
        const found = pos.some((p) => {
          if (!p) return false;
          if (p.positionIdx != null) return true;
          if (p.position_idx != null) return true;
          if (p.posSide != null) return true;
          if (p.positionSide != null) return true;
          if (p.info && (p.info.positionIdx != null || p.info.position_idx != null || p.info.posSide != null)) return true;
          return false;
        });
        if (!found) {
          bybitSupportsPositionIdx = false;
        }
      } else {
        // no positions -> inconclusive; keep default true and rely on fallback
      }
    } catch (eDetect) {
      if (DBG) console.log(`[BYBIT][detect] fetchPositions detection failed: ${eDetect.message}`);
      bybitSupportsPositionIdx = true;
    }
  }

  // ===== Bitget: plain LIMIT (no inline TP; TP handled by watcher/TP manager) =====
  if (id === 'bitget') {
    const qNum = Number(q);
    const pxNum = Number(px);

const tdMode =
  (forcedMarginMode || 'cross').toLowerCase() === 'isolated'
    ? 'isolated'
    : 'cross';

    const marginCoin = 'USDT'; // USDT-margined futures

    const params = {
      ...(postOnly ? { timeInForceValue: 'GTC' } : {}),
      marginMode: tdMode,
      tradeSide: reduceOnly ? 'close' : 'open',
      productType: 'USDT-FUTURES',
      marginCoin,
      ...(reduceOnly ? { reduceOnly: false } : {}),
    };

    if (DBG) {
      console.log(
        `[ORDER][bitget] LIMIT ${side} ${symbol} q=${qNum} px=${pxNum} ` +
          `marginMode=${marginMode} tdMode=${tdMode} marginCoin=${marginCoin} ` +
          `params=${JSON.stringify(params)}`,
      );
    }

    const ord = await ex.createOrder(symbol, 'limit', side, qNum, pxNum, params);
    return ord;
  }

  // ===== Other exchanges via compatibility attempts =====
  let params = {};

if (id.includes('binance')) {
  params = {
    ...(reduceOnly ? { reduceOnly: true } : {}),
    timeInForce: postOnly ? 'GTX' : 'GTC',
    ...(forcedHedge ? { positionSide: side === 'buy' ? 'LONG' : 'SHORT' } : {}),
    isIsolated: forcedMarginMode === 'isolated', // 🔑 FIX
  };

} else if (id === 'bybit' || id === 'bybitusdm' || id === 'bybit2') {
    params = {
      category: 'linear',
      ...(postOnly ? { timeInForce: 'PostOnly' } : {}),
      ...(reduceOnly ? { reduceOnly: true } : {}),
      positionIdx: side === 'buy' ? 1 : 2, // Hedge Mode default
    };
  }

else if (id === 'okx') {
    const brokerCode = process.env.OKX_BROKER_CODE;

    // Correct posSide logic for OKX Hedge Mode
    // Open Long (Buy) -> posSide: long
    // Open Short (Sell) -> posSide: short
    // Close Long (Sell, reduceOnly) -> posSide: long
    // Close Short (Buy, reduceOnly) -> posSide: short
    let targetPosSide = side === 'buy' ? 'long' : 'short';
    if (reduceOnly) {
      targetPosSide = side === 'buy' ? 'short' : 'long';
    }

    params = {
      tdMode: forcedMarginMode === 'isolated' ? 'isolated' : 'cross',
      postOnly: !!postOnly,
      // 🚨 OKX V5: reduceOnly is "Only applicable to Net mode". 
      // In Hedge Mode, we rely on posSide to close.
      // We NEVER send reduceOnly if we are sending posSide (forcedHedge).
      // But for Spot/Net (forcedHedge=false), we MUST send reduceOnly if requested.
      ...(id === 'okx' && forcedHedge ? {} : (reduceOnly ? { reduceOnly: true } : {})),
      ...(forcedHedge ? { posSide: targetPosSide } : {}),
      // lever removed (not supported in createOrder params and was causing [object Object] issues)
      ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
    };

    if (brokerCode) {
      params.clOrdId = makeOkxClOrdId(brokerCode);
      params.tag = brokerCode;
    }
  }
 else {
    params = {
      ...(reduceOnly ? { reduceOnly: true } : {}),
      ...(postOnly ? { postOnly: true } : {}),
      ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
    };
  }

  const symbolToSend = (id === 'okx' && ex.markets?.[symbol]?.id) 
    ? ex.markets[symbol].id 
    : symbol;

  const attempts = [
    params,
    id.includes('binance')
      ? { ...params, timeInForce: 'GTC' }
      : id.startsWith('bybit')
      ? { ...params, timeInForce: undefined }
      : id === 'okx'
      ? { ...params, postOnly: undefined }
      : { ...params },
    
    id.includes('binance')
      ? (() => {
          const p = { ...params };
          delete p.positionSide;
          return p;
        })()
      : id.startsWith('bybit')
      ? { ...params, positionIdx: 0 }
      : id === 'okx'
      ? (() => {
          // OKX Net Mode Fallback
          const p = { ...params };
          delete p.posSide; 
          if (reduceOnly) {
            p.reduceOnly = true;
          }
          return p;
        })()
      : { ...params },

    // OKX Explicit 'net' posSide Fallback (Restore this as 4th attempt)
    id === 'okx'
      ? (() => {
          const p = { ...params };
          p.posSide = 'net';
          if (reduceOnly) {
            p.reduceOnly = true;
          }
          return p;
        })()
      : null,
  ].filter(Boolean);

  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    try {
      if (i > 0 || DBG) // Always log retries or if debug is on
        console.log(
          `[CompatRetry] ${ex.id} attempt#${i} params=${JSON.stringify(attempts[i])}`,
        );

      // Detailed debug logging for Bybit just before createOrder
      if (DBG && id.startsWith('bybit')) {
        console.log(`[ORDER_DEBUG][bybit] createOrder attempt#${i} symbol=${symbolToSend} side=${side} qty=${q} px=${px} params=${JSON.stringify(attempts[i])}`);
      }

      const ord = await ex.createOrder(symbolToSend, 'limit', side, q, px, attempts[i]);

      if (DBG && id.startsWith('bybit')) {
        console.log(`[ORDER_DEBUG][bybit] createOrder result: ${JSON.stringify(ord, null, 2)}`);
      }
      return ord;
    } catch (e) {
      lastErr = e;
      
      console.log(`[CompatRetry] ${ex.id} attempt#${i} FAILED: ${e.message} (code=${e.code})`);

      // 🚨 FATAL ERRORS: Do not retry if the error is definitely not a parameter issue
      // 51008: Insufficient balance (OKX)
      // 110007: Insufficient balance (Bybit)
      const msg = e.message || '';
      if (
        msg.includes('51008') || 
        msg.includes('110007') || 
        msg.includes('Insufficient balance') || 
        msg.includes('insufficient funds')
      ) {
        throw e;
      }
    }
  }
  throw lastErr || new Error('createOrder failed');
}

// ---------------------------------------------------------------------------
// Unified immediate TP (reduce-only-ish) for filled entries
// ---------------------------------------------------------------------------

// ==================================================
// 🔑 UNIVERSAL POSITION WAIT (ALL EXCHANGES)
// ==================================================
// Removed old waitForPosition

async function placeBitgetCloseWithRetry(
  ex,
  symbol,
  side,
  qty,
  price,
  params,
  {
    retries = 5,
    delayMs = 400,
  } = {},
) {
  let lastErr = null;

  for (let i = 0; i < retries; i++) {
    try {
      return await ex.createOrder(
        symbol,
        'limit',
        side,
        qty,
        price,
        params,
      );
    } catch (e) {
      lastErr = e;

      const msg = String(e?.message || '');
      const code =
        e?.code ||
        e?.info?.code ||
        e?.info?.data?.code;

      // 🔥 ONLY retry on "No position to close"
      if (
        String(code) === '22002' ||
        msg.includes('No position to close')
      ) {
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }

      throw e; // other errors = real errors
    }
  }

  throw lastErr;
}


// ==================================================
// 🔥 PLACE IMMEDIATE REDUCE-ONLY TP (FIXED)
// ==================================================
export async function placeImmediateReduceOnlyTpUnified(
  ex,
  venue,
  symbol,
  entrySide,
  entryPx,
  qty,
  tpOffsetPct,
  { hedgeMode = false, marginMode = 'cross', posSide = null } = {},
) {
  const id = (venue || ex.id || '').toLowerCase();
  await loadMarketsSafe(ex);

  // 🔒 HARD SYMBOL GUARD
  if (!ex.markets?.[symbol]) {
    console.log(`[TP][${ex.id}] invalid symbol ${symbol}`);
    return null;
  }

  const mkt = ex.markets[symbol];
  const forcedHedge = true;
  // Use detected marginMode if valid, else default to 'cross'
  const forcedMarginMode = (marginMode && marginMode !== 'undefined' ? marginMode : 'cross').toLowerCase();
  const targetSide = entrySide === 'buy' ? 'sell' : 'buy';

  // --------------------------------------------------
  // 1️⃣ Compute TP price
  // --------------------------------------------------
  const rawTpPx =
    entrySide === 'buy'
      ? entryPx * (1 + tpOffsetPct)
      : entryPx * (1 - tpOffsetPct);

  // --------------------------------------------------
  // 2️⃣ Quantize qty / price + OKX contract normalization
  // --------------------------------------------------
  const qBase = quantize(ex, mkt, { qty, price: rawTpPx }).qty;
  const q = normalizeQtyForExchange(ex, mkt, qBase);
  const px = quantize(ex, mkt, { qty, price: rawTpPx }).price;

  if (!(q > 0 && px > 0)) {
    console.log(
      `[TP][${ex.id}] invalid TP q=${q} px=${px} symbol=${symbol}`,
    );
    return null;
  }


// ===== BITGET (HEDGE/ONE-WAY COMPATIBILITY) =====
if (id === 'bitget') {
  // Fix direction: if entry was buy (Long), we must SELL to close.
  const targetSide = entrySide === 'buy' ? 'sell' : 'buy';
  
  // If posSide is provided (from verified position), use it.
  // Otherwise, if we suspect Hedge Mode, derive it.
  const derivedPosSide = entrySide === 'buy' ? 'long' : 'short';
  const effectivePosSide = posSide || derivedPosSide;
  
  const tdMode = forcedMarginMode === 'isolated' ? 'isolated' : 'cross';

  // ------------------------------------------------------------------
  // BITGET SPECIFIC LOGIC
  // Strict compliance with User's DB settings and correct closing logic
  // ------------------------------------------------------------------
  const bitgetAttempts = [];

  // 1. CONFIDENT: Explicit Closing of Specific Position Side (Hedge Mode)
  // If we know it's a Short, we BUY with posSide='short' + reduceOnly
  if (posSide) {
      // STRICT: reduceOnly + posSide
      bitgetAttempts.push({ 
          tdMode, 
          reduceOnly: true, 
          posSide, 
          hedged: true 
      });
      
      // FALLBACK: tradeSide='close' (Bitget V2 alternative)
      bitgetAttempts.push({ 
          tdMode, 
          tradeSide: 'close', 
          posSide, 
          hedged: true,
          productType: 'USDT-FUTURES', 
          marginCoin: 'USDT'
      });
  }

  // 2. ONE-WAY / UNILATERAL: Clean reduceOnly
  // If no posSide detected, or if user is in One-Way mode
  bitgetAttempts.push({ 
      tdMode, 
      reduceOnly: true 
  });
  
  // 3. ONE-WAY FALLBACK: tradeSide='close' with full context
  bitgetAttempts.push({ 
      tdMode, 
      tradeSide: 'close', 
      productType: 'USDT-FUTURES', 
      marginCoin: 'USDT' 
  });

  // 4. LAST RESORT: Try 'oneWayMode' flag explicitly if defined
  bitgetAttempts.push({ 
    tdMode, 
    oneWayMode: true, 
    reduceOnly: true 
  });

  // 6. LEGACY / BRUTE FORCE
  bitgetAttempts.push({ 
    tdMode, 
    reduceOnly: true, 
    productType: 'USDT-FUTURES', 
    marginCoin: 'USDT' 
  });

  let lastError = null;
  for (const [i, p] of bitgetAttempts.entries()) {
    try {
      console.log(`[TP][bitget] Attempt ${i+1}/${bitgetAttempts.length}: side=${targetSide} qty=${q} @ ${px} params=${JSON.stringify(p)}`);
      const ord = await ex.createOrder(
        symbol,
        'limit',
        targetSide,
        q,
        px,
        p,
      );
      console.log(
        `[TP][bitget] SUCCESS on attempt ${i+1}: ID=${ord.id}`,
      );
      return ord;
    } catch (e) {
      lastError = e;
      console.log(`[TP][bitget] Fail attempt ${i+1}: ${e.message}`);
      
      // Stop if we hit a clear "No position" error on a High Confidence attempt?
      // No, because maybe we guessed the mode wrong.
      // Continue to next attempt
    }
  }

  console.log(`[TP][bitget] watcher TP failed after all attempts: ${lastError?.message}`);
  return null;
}

  // ==================================================
  // 4️⃣ PARAMS BY EXCHANGE
  // ==================================================
  let params = {};
  let orderType = 'limit';

  if (id.includes('binance')) {
    const isContract = !!mkt.contract;
    params = {
      timeInForce: 'GTC',
      ...(isContract ? { reduceOnly: true } : {}),
      ...(forcedHedge
        ? { positionSide: entrySide === 'buy' ? 'LONG' : 'SHORT' }
        : { positionSide: 'BOTH' }),
    };
  }

  else if (id.startsWith('bybit')) {
    const isInverse = mkt.inverse || mkt.type === 'inverse' || mkt.info?.contractType === 'InversePerpetual';
    params = {
      category: isInverse ? 'inverse' : 'linear',
      reduceOnly: true,
      // Default to Hedge Mode indices (1/2)
      positionIdx: entrySide === 'buy' ? 1 : 2,
    };
  }

  else if (id === 'okx') {
    const brokerCode = process.env.OKX_BROKER_CODE;

    params = {
      tdMode: forcedMarginMode === 'isolated' ? 'isolated' : 'cross',
      // reduceOnly: true, // 🚨 REMOVED: Incompatible with Hedge Mode posSide
      posSide: entrySide === 'buy' ? 'long' : 'short',
    };

    if (brokerCode) {
      params.clOrdId = makeOkxClOrdId(brokerCode);
      params.tag = brokerCode;
    }
  }

  else {
    params = { reduceOnly: true };
  }

  // ==================================================
  // 5️⃣ SAFE CREATE ORDER WITH OKX RETRIES
  // ==================================================
  const attempts = [
    params,
    id.startsWith('bybit') ? { ...params, positionIdx: 0 } : null,

    id.includes('binance')
      ? (() => {
          const p = { ...params };
          delete p.positionSide;
          return p;
        })()
      : null,
    id.includes('binance')
      ? (() => {
          const p = { ...params };
          delete p.reduceOnly;
          return p;
        })()
      : null,

    // Bybit One-Way Mode Fallback (positionIdx: 0)
    id.startsWith('bybit')
      ? { ...params, positionIdx: 0 }
      : null,
    // OKX Net Mode Fallback
    id === 'okx'
      ? (() => {
          const p = { ...params };
          delete p.posSide;
          // TP function implies reduceOnly=true. Net mode needs it explicitly.
          p.reduceOnly = true;
          return p;
        })()
      : null,
    
    // OKX Explicit 'net' posSide Fallback
    id === 'okx'
      ? (() => {
          const p = { ...params };
          p.posSide = 'net';
          // TP function implies reduceOnly=true. Net mode needs it explicitly.
          p.reduceOnly = true;
          return p;
        })()
      : null,
  ].filter(Boolean);

  const symbolToSend = (id === 'okx' && ex.markets?.[symbol]?.id) 
    ? ex.markets[symbol].id 
    : symbol;

  const errors = [];
  for (let i = 0; i < attempts.length; i++) {
    try {
      if (DBG || id === 'okx') {
        console.log(
          `[TP][okx] attempt#${i} ${targetSide} ${q} @ ${px} symbol=${symbolToSend} params=${JSON.stringify(
            attempts[i],
          )}`,
        );
      }

      console.log(`[TP][${ex.id}] Placing TP: ${targetSide} ${q} @ ${px} symbol=${symbolToSend} params=${JSON.stringify(attempts[i])}`);

      const ord = await ex.createOrder(
        symbolToSend,
        orderType,
        targetSide,
        q,
        px,
        attempts[i],
      );

      return ord;
    } catch (e) {
      errors.push(`Retry#${i}: ${e.message}`);
      if (DBG) console.log(`[TP][${ex.id}] TP attempt#${i} failed: ${e.message}`);
      
      if (id.includes('binance')) {
        const msg = String(e?.message || '');
        if (/-1106/.test(msg) || /reduceonly/i.test(msg)) {
          try {
            const fb = { ...params };
            delete fb.reduceOnly;
            const ord2 = await ex.createOrder(symbol, orderType, targetSide, q, px, fb);
            if (DBG) console.log(`[TP][binance] fallback TP without reduceOnly ok ${targetSide} ${q} @ ${px}`);
            return ord2;
          } catch (e2) {
             errors.push(`BinanceFallback: ${e2.message}`);
             if (DBG) console.log(`[TP][binance] fallback TP without reduceOnly failed: ${e2.message}`);
          }
        }
      }
    }
  }

  console.log(
    `[TP][${ex.id}] TP failed: ${errors.join(' | ')}`,
  );
  return null;
}

export async function placeImmediateReduceOnlySlUnified(
  ex,
  venue,
  symbol,
  entrySide,
  entryPx,
  qty,
  slOffsetPct,
  { hedgeMode = false, marginMode = 'cross', posSide = null } = {},
) {
  const id = (venue || ex.id || '').toLowerCase();
  await loadMarketsSafe(ex);

  if (!ex.markets?.[symbol]) {
    console.log(`[SL][${ex.id}] invalid symbol ${symbol}`);
    return null;
  }

  const mkt = ex.markets[symbol];
  const rawSlPx =
    entrySide === 'buy'
      ? entryPx * (1 - slOffsetPct)
      : entryPx * (1 + slOffsetPct);

  const qBase = quantize(ex, mkt, { qty, price: rawSlPx }).qty;
  const q = normalizeQtyForExchange(ex, mkt, qBase);
  const px = quantize(ex, mkt, { qty, price: rawSlPx }).price;

  if (!(q > 0 && px > 0)) {
    console.log(
      `[SL][${ex.id}] invalid SL q=${q} px=${px} symbol=${symbol}`,
    );
    return null;
  }

  const targetSide = entrySide === 'buy' ? 'sell' : 'buy';
  let orderSide = targetSide;
  let params = { reduceOnly: true, stopPrice: px, triggerPrice: px };
  const orderType = 'stop_market';
  const triggerDirection = entrySide === 'buy' ? 'descending' : 'ascending';
  const triggerDirectionAlt = entrySide === 'buy' ? 2 : 1;

  if (id.includes('binance')) {
    const isContract = !!mkt.contract;
    params = {
      ...params,
      timeInForce: 'GTC',
      ...(isContract ? { reduceOnly: true } : {}),
      ...(hedgeMode
        ? { positionSide: entrySide === 'buy' ? 'LONG' : 'SHORT' }
        : { positionSide: 'BOTH' }),
    };
  } else if (id.startsWith('bybit')) {
    const isInverse =
      mkt.inverse ||
      mkt.type === 'inverse' ||
      mkt.info?.contractType === 'InversePerpetual';
    params = {
      ...params,
      category: isInverse ? 'inverse' : 'linear',
      reduceOnly: true,
      positionIdx: entrySide === 'buy' ? 1 : 2,
      triggerDirection,
      triggerBy: 'MarkPrice',
      orderType: 'Market',
      closeOnTrigger: true,
    };
  } else if (id === 'okx') {
    params = {
      ...params,
      tdMode: marginMode === 'isolated' ? 'isolated' : 'cross',
      ...(hedgeMode ? { posSide: entrySide === 'buy' ? 'long' : 'short' } : {}),
      orderPx: '-1',
      triggerPx: px,
    };
    if (hedgeMode) delete params.reduceOnly;
  } else if (id === 'bitget') {
    orderSide = entrySide === 'buy' ? 'buy' : 'sell';
    if (String(symbol).endsWith(':USDT')) {
      params.productType = 'USDT-FUTURES';
      params.marginCoin = 'USDT';
    }
    params.tradeSide = 'close';
    params.triggerType = 'mark_price';
    params.planType = 'loss_plan';
    delete params.reduceOnly;
  }

  const attempts = [
    params,
    id.includes('binance')
      ? (() => {
          const p = { ...params };
          delete p.triggerPrice;
          return p;
        })()
      : null,
    id.includes('binance')
      ? (() => {
          const p = { ...params };
          delete p.reduceOnly;
          return p;
        })()
      : null,
    id.includes('binance')
      ? (() => {
          const p = { ...params };
          delete p.positionSide;
          return p;
        })()
      : null,
    id.startsWith('bybit') ? { ...params, positionIdx: 0 } : null,
    id.startsWith('bybit') ? { ...params, triggerDirection: triggerDirectionAlt } : null,
    id.startsWith('bybit') ? { ...params, triggerBy: 'LastPrice' } : null,
    id.startsWith('bybit') ? (() => {
        const p = { ...params };
        delete p.orderType;
        delete p.closeOnTrigger;
        return p;
      })() : null,
    id === 'okx'
      ? (() => {
          const p = { ...params };
          delete p.posSide;
          p.reduceOnly = true;
          return p;
        })()
      : null,
    id === 'okx'
      ? (() => {
          const p = { ...params };
          p.posSide = 'net';
          p.reduceOnly = true;
          return p;
        })()
      : null,
    id === 'bitget'
      ? (() => ({
          ...params,
          planType: 'normal_plan',
        }))()
      : null,
    id === 'bitget'
      ? (() => ({
          ...params,
          triggerType: 'last_price',
        }))()
      : null,
  ].filter(Boolean);

  const symbolToSend = id === 'okx' && ex.markets?.[symbol]?.id ? ex.markets[symbol].id : symbol;
  const errors = [];
  for (let i = 0; i < attempts.length; i++) {
    try {
      console.log(
        `[SL][${ex.id}] attempt#${i} ${orderSide} ${q} stop=${px} symbol=${symbolToSend} params=${JSON.stringify(
          attempts[i],
        )}`,
      );
      const ord = await ex.createOrder(
        symbolToSend,
        orderType,
        orderSide,
        q,
        undefined,
        attempts[i],
      );
      return ord;
    } catch (e) {
      errors.push(`Retry#${i}: ${e.message}`);
    }
  }

  console.log(`[SL][${ex.id}] SL failed: ${errors.join(' | ')}`);
  return null;
}

/**
 * Robust Position Wait (Universal)
 * Waits for the exchange to report a position matching the expected side and minQty.
 * Critical for Bitget/Bybit where order fill != position ready immediately.
 */
export async function waitForPosition(ex, symbol, side, minQty, timeoutMs = 10000) {
  const start = Date.now();
  const holdSide = side === 'buy' ? 'long' : 'short';

  // If exchange doesn't support fetchPositions, skip
  if (typeof ex.fetchPositions !== 'function') return null;

  while (Date.now() - start < timeoutMs) {
    try {
      const positions = await ex.fetchPositions([symbol]);

      const pos = positions?.find((p) => {
        // 1. Symbol check
        const sym = (p.symbol || p.info?.symbol || '').toUpperCase();
        if (sym !== symbol.toUpperCase()) return false;

        // 2. Side check
        let s = (p.side || p.posSide || p.positionSide || '').toLowerCase();
        // Normalize 'buy' -> 'long', 'sell' -> 'short' (common in Bybit Unified)
        if (s === 'buy') s = 'long';
        if (s === 'sell') s = 'short';

        // Loose check: if 'both', we assume it might be valid, but usually we want 'long'/'short'
        if (s && s !== 'both' && s !== holdSide) return false;

        // 3. Size check
        const size = Math.abs(Number(p.contracts || p.size || p.positionAmt || 0));
        return size >= minQty * 0.99; // 1% tolerance for dust/fees
      });

      if (pos) {
        // Normalize pos return
        const contracts = Math.abs(Number(pos.contracts || pos.size || pos.positionAmt || 0));
        let amount = contracts; // fallback
        
        const baseAmount = Math.abs(Number(pos.amount || 0)); 
        if (baseAmount > 0) amount = baseAmount;

        // OKX Specific: Calculate amount from contracts * contractSize if baseAmount missing/suspicious
        if (ex.id === 'okx' && contracts > 0) {
            const m = ex.market(symbol);
            const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
            if (ctVal > 0) {
                 amount = contracts * ctVal;
            }
        }
        
        // Extract Margin Mode (Bitget: 'crossed', 'isolated')
        // OKX: 'cross', 'isolated'
        let detectedMarginMode = pos.marginMode || pos.info?.marginMode || pos.info?.margin_mode;
        if (!detectedMarginMode && pos.info && typeof pos.info === 'object') {
           // Deep check for Bitget V2 inside info
           if (pos.info.marginMode) detectedMarginMode = pos.info.marginMode;
        }

        if (detectedMarginMode === 'crossed') detectedMarginMode = 'cross';
        if (detectedMarginMode === 'fixed') detectedMarginMode = 'isolated'; // Bitget V1

        // Extract Position Side (Bitget: 'long', 'short')
        const rawSide = (pos.side || pos.posSide || pos.positionSide || pos.info?.holdSide || pos.info?.posMode || '').toLowerCase();
        const detectedPosSide = (rawSide === 'long' || rawSide === 'short') ? rawSide : null;

        if (process.env.DBG || true) { // Always log for now to debug user issue
             console.log(`[PosWait] Detected: size=${contracts} mode=${detectedMarginMode} posSide=${detectedPosSide} rawSide=${rawSide}`);
        }

        return {
            entryPrice: Number(pos.entryPrice || pos.avgPrice || 0),
            contracts,
            amount: baseAmount > 0 ? baseAmount : contracts, // Prefer base amount if available
            side: holdSide,
            marginMode: detectedMarginMode,
            posSide: detectedPosSide
        };
      }

    } catch (e) {
      if (process.env.DBG) console.error(`[PosWait] error: ${e.message}`);
    }

    await new Promise((r) => setTimeout(r, 500));
  }

  return null; // Timeout
}
