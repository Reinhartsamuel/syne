// src/adapters/ccxtUnified.js
import ccxt from 'ccxt';

const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';

// ---------------------------------------------------------------------------
// Client bootstrap
// ---------------------------------------------------------------------------

export function getClient(venue, { apiKey, apiSecret, apiPass } = {}) {
  const id = (venue || '').toLowerCase();
  if (!ccxt[id]) throw new Error(`Unsupported venue: ${venue}`);

  // defaultType: futures/swap for these venues, else spot
  const defaultType =
    id.includes('binance')
      ? 'future'
      : id === 'okx' || id === 'bybit' || id === 'bitget'
      ? 'swap'
      : 'spot';

  const opts = {
    apiKey,
    secret: apiSecret,
    password: apiPass, // okx/bitget use "password"/passphrase
    enableRateLimit: true,
    timeout: 20000,
    options: { defaultType },
  };

  return new ccxt[id](opts);
}

export async function loadMarkets(ex) {
  try {
    await ex.loadMarkets();
  } catch (e) {
    if (DBG) console.log(`[MKTS][warn] ${ex.id} loadMarkets failed: ${e.message}`);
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

/**
 * Resolve the *USDT-linear futures* symbol whenever possible.
 * Order:
 *  1) contract==true && settle=='USDT'
 *  2) contract==true && quote=='USDT'
 *  3) exact "BASE/USDT" or "BASE/USDT:USDT"
 *  4) any base=BASE, quote contains 'USD'
 */
export function resolveMarketSymbol(ex, venue, tvSymbol) {
  if (!tvSymbol) throw new Error('Missing symbol');
  if (!ex.markets) throw new Error('Markets not loaded');

  const { base, quote } = parseBaseQuote(tvSymbol);

  // prefer USDT-margined contracts
  let best = null;
  for (const m of Object.values(ex.markets)) {
    if (!m || m.active === false) continue;
    const b = (m.base || '').toUpperCase();
    const q = (m.quote || '').toUpperCase();
    const settle = (m.settle || '').toUpperCase();
    const isContract = !!m.contract;
    if (b !== base) continue;

    if (isContract && settle === 'USDT') {
      best = m;
      if (q === 'USDT') break; // perfect
      continue;
    }
    if (!best && isContract && q === 'USDT') {
      best = m;
      continue;
    }
  }
  if (best) return best.symbol;

  const c1 = `${base}/${quote}`;
  if (ex.markets[c1]) return c1;
  const c2 = `${base}/USDT:USDT`;
  if (ex.markets[c2]) return c2;

  for (const k of Object.keys(ex.markets || {})) {
    const m = ex.markets[k];
    if (
      (m.base || '').toUpperCase() === base &&
      (m.quote || '').toUpperCase().includes('USD')
    ) {
      return m.symbol;
    }
  }

  throw new Error(`No market found for ${base}/${quote}`);
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

export async function fetchAvailableUSD(ex, _venue) {
  try {
    const bal = await ex.fetchBalance();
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

// ---------------------------------------------------------------------------
// Trading mode / leverage / hedge
// ---------------------------------------------------------------------------

export async function setTradingMode(
  ex,
  venue,
  symbol,
  { leverage = 3, marginMode = 'cross', hedgeMode = false } = {},
) {
  const id = (venue || ex?.id || '').toLowerCase();
  await loadMarkets(ex);

  // 1) Position mode (hedge vs one-way)
  try {
    if (ex.setPositionMode) await ex.setPositionMode(!!hedgeMode);
  } catch (_) {}

  // 2) Margin mode
  try {
    if (ex.setMarginMode) {
      const params = id === 'bybit' ? { leverage } : undefined;
      await ex.setMarginMode(
        (marginMode || 'cross').toLowerCase(),
        symbol,
        params,
      );
    }
  } catch (_) {}

  // 3) Leverage
  try {
    if (ex.setLeverage) {
      if (id === 'bybit' || id === 'bybitusdm' || id === 'bybit2') {
        try {
          await ex.setLeverage(leverage, symbol, {
            buyLeverage: leverage,
            sellLeverage: leverage,
          });
        } catch (e2) {
          const msg = String(e2?.message || '');
          if (!/110043|not modified/i.test(msg)) throw e2;
        }
      } else if (id === 'okx') {
        await ex.setLeverage(leverage, symbol, {
          marginMode:
            marginMode === 'isolated' ? 'isolated' : 'cross',
        });
      } else {
        await ex.setLeverage(leverage, symbol);
      }
    }
  } catch (_) {}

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
function getMinQty(mkt) { return Number(mkt?.limits?.amount?.min || 0); }
function getMinCost(mkt) { return Number(mkt?.limits?.cost?.min || 0); }

/**
 * Ensure qty/price satisfy exchange step sizes & minimums.
 * Returns: { ok, qtyRounded, pxRounded, needWalletUSD, minQty, minCost, reason? }
 */
export function preCheckAndRound(
  market,
  price,
  qty,
  leverage = 1,
  exInstance = null,
) {
  const ex =
    exInstance ||
    market?.exchange || {
      priceToPrecision: (_s, p) => p,
      amountToPrecision: (_s, q) => q,
    };

  const pxR0 = priceToStep(ex, market, price);
  let qR0 = qtyToStep(ex, market, qty);

  const mQty = getMinQty(market);
  const mCost = getMinCost(market);

  if (mQty && qR0 < mQty) qR0 = qtyToStep(ex, market, mQty);

  const notional0 = qR0 * pxR0;
  if (mCost && notional0 < mCost) {
    const needQty = mCost / pxR0;
    qR0 = qtyToStep(ex, market, needQty);
  }

  const finalNotional = qR0 * pxR0;
  const needWalletUSD = finalNotional / Math.max(1, leverage);

  if (!qR0 || qR0 <= 0) {
    return {
      ok: false,
      reason: 'qty-rounded-zero',
      qtyRounded: 0,
      pxRounded: pxR0,
      needWalletUSD,
      minQty: mQty,
      minCost: mCost,
    };
  }
  return {
    ok: true,
    qtyRounded: qR0,
    pxRounded: pxR0,
    needWalletUSD,
    minQty: mQty,
    minCost: mCost,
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

// ---------------------------------------------------------------------------
// Unified LIMIT order (with optional inline TP where supported)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Unified LIMIT order (with optional inline TP where supported)
// ---------------------------------------------------------------------------

export async function placeLimitUnified(
  ex,
  venue,
  symbol,
  side,
  qty,
  price,
  {
    postOnly = true,
    reduceOnly = false,
    marginMode = 'cross',
    hedgeMode = true,
    // inline TP default: we will try this first; fallbacks will drop it
    takeProfitPrice = takeProfitPrice,
  } = {},
) {
  const id = (venue || '').toLowerCase();
  await loadMarkets(ex);
  const mkt = ex.markets?.[symbol];
  if (!mkt) throw new Error(`Market not found: ${symbol}`);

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

  let params = {};

  if (id.includes('binance')) {
    // Binance futures: we'll keep inline TP OFF here and let watcher handle TP.
    params = {
      ...(reduceOnly ? { reduceOnly: true } : {}), // sending false causes -1106
      timeInForce: postOnly ? 'GTX' : 'GTC',
      ...(hedgeMode ? { positionSide: side === 'buy' ? 'LONG' : 'SHORT' } : {}),
      // (no TP inline; Binance TP handled by watcher & placeImmediateReduceOnlyTpUnified)
    };
  } else if (id === 'bybit' || id === 'bybitusdm' || id === 'bybit2') {
    // Bybit: do NOT attach inline TP on entry; use watcher to place separate TP.
    params = {
      category: 'linear',
      ...(postOnly ? { timeInForce: 'PostOnly' } : {}),
      ...(reduceOnly ? { reduceOnly: true } : {}),
      positionIdx: hedgeMode ? (side === 'buy' ? 1 : 2) : 0, // 0=oneway, 1=long, 2=short
      // ⛔ no takeProfit / tpOrderType / tpLimitPrice here
    };
  } else if (id === 'okx') {
    // OKX accepts inline TP by takeProfitPrice
    params = {
      tdMode: (marginMode || 'cross') === 'isolated' ? 'isolated' : 'cross',
      postOnly: !!postOnly,
      ...(reduceOnly ? { reduceOnly: true } : {}),
      ...(hedgeMode ? { posSide: side === 'buy' ? 'long' : 'short' } : {}),
      ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
    };
  } else if (id === 'bitget') {
    // Bitget: we do not rely on inline TP; watcher will place TP
    params = {
      ...(postOnly ? { timeInForceValue: 'post_only' } : {}),
      ...(reduceOnly ? { reduceOnly: true } : {}),
      // no inline TP here
    };
  } else {
    // Default: try unified takeProfitPrice if supported
    params = {
      ...(reduceOnly ? { reduceOnly: true } : {}),
      ...(postOnly ? { postOnly: true } : {}),
      ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
    };
  }

  // Attempts:
  //  0: original params (may include inline TP)
  //  1..: "compatibility" retries; if TP was included, we DROP takeProfitPrice here
  const attempts = [
    params,
    id.includes('binance')
      ? { ...params, timeInForce: 'GTC' }
      : id.startsWith('bybit')
      ? { ...params, timeInForce: undefined }
      : id === 'okx'
      ? { ...params, postOnly: undefined }
      : id === 'bitget'
      ? { ...params, timeInForceValue: undefined }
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
          const p = { ...params };
          delete p.posSide;
          return p;
        })()
      : { ...params },
  ];

  // 🔁 Fallback: for attempts >0, if we had TP inline, we DROP takeProfitPrice.
  if (haveTP) {
    for (let i = 1; i < attempts.length; i++) {
      if (attempts[i] && 'takeProfitPrice' in attempts[i]) {
        const p = { ...attempts[i] };
        delete p.takeProfitPrice;
        attempts[i] = p;
      }
    }
  }

  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    try {
      if (DBG && i > 0)
        console.log(
          `[CompatRetry] ${ex.id} retry#${i} params=${JSON.stringify(
            attempts[i],
          )}`,
        );
      const ord = await ex.createOrder(symbol, 'limit', side, q, px, attempts[i]);
      return ord;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('createOrder failed');
}


// ---------------------------------------------------------------------------
// Unified immediate TP (reduce-only-ish) for filled entries
// ---------------------------------------------------------------------------

/**
 * Place a TP limit order for this entry and return the created order object (or null on failure).
 * - entrySide: 'buy' or 'sell'
 * - entryPx: fill price
 * - qty: qty to TP (per-entry or aggregated)
 * - tpOffsetPct: 0.002 => 0.2% price move
 *
 * Bybit/OKX/Bitget: reduceOnly TP.
 * Binance: try reduceOnly first; on -1106 retry without reduceOnly.
 */
export async function placeImmediateReduceOnlyTpUnified(
  ex,
  venue,
  symbol,
  entrySide,
  entryPx,
  qty,
  tpOffsetPct,
  { hedgeMode = false, marginMode = 'cross' } = {},
) {
  const id = (venue || ex.id || '').toLowerCase();
  await loadMarkets(ex);

  const mkt = ex.markets?.[symbol];
  if (!mkt) {
    console.log(`[TP][${ex.id}] no market for ${symbol}`);
    return null;
  }

  const targetSide = entrySide === 'buy' ? 'sell' : 'buy';
  const rawTpPx =
    entrySide === 'buy'
      ? entryPx * (1 + tpOffsetPct)
      : entryPx * (1 - tpOffsetPct);

  const { qty: q, price: px } = (() => {
    const tmp = { qty, price: rawTpPx };
    const { qty: q2, price: p2 } = quantize(ex, mkt, tmp);
    return { qty: q2, price: p2 };
  })();

  if (!(q > 0 && px > 0)) {
    console.log(`[TP][${ex.id}] invalid TP q=${q} px=${px} for ${symbol}`);
    return null;
  }

  let params = {};

  if (id.includes('binance')) {
    params = {
      timeInForce: 'GTC',
      reduceOnly: 'true', // string per unified behavior
      ...(hedgeMode
        ? { positionSide: entrySide === 'buy' ? 'LONG' : 'SHORT' }
        : {}),
    };
  } else if (id.startsWith('bybit')) {
    params = {
      category: 'linear',
      reduceOnly: true,
      positionIdx: hedgeMode ? (entrySide === 'buy' ? 1 : 2) : 0,
    };
  } else if (id === 'okx') {
    params = {
      tdMode: marginMode === 'isolated' ? 'isolated' : 'cross',
      reduceOnly: true,
      ...(hedgeMode
        ? { posSide: entrySide === 'buy' ? 'long' : 'short' }
        : {}),
    };
  } else if (id === 'bitget') {
    params = { reduceOnly: true };
  }

  try {
    const ord = await ex.createOrder(symbol, 'limit', targetSide, q, px, params);
    console.log(`[TP][${ex.id}] placed TP ${targetSide} ${q} @ ${px} (reduceOnly/requested)`);
    return ord;
  } catch (e) {
    const msg = String(e.message || '');
    console.log(`[TP][${ex.id}] primary TP failed for ${symbol}: ${msg}`);

    // Binance-specific fallback: drop reduceOnly and retry
    if (id.includes('binance') && (msg.includes("Parameter 'reduceonly' sent when not required") || msg.includes('-1106'))) {
      try {
        const fb = { ...params };
        delete fb.reduceOnly;
        const ord2 = await ex.createOrder(symbol, 'limit', targetSide, q, px, fb);
        console.log(`[TP][${ex.id}] fallback TP without reduceOnly ok ${targetSide} ${q} @ ${px}`);
        return ord2;
      } catch (e2) {
        console.log(`[TP][${ex.id}] fallback TP without reduceOnly failed: ${e2.message}`);
        return null;
      }
    }

    return null;
  }
}
