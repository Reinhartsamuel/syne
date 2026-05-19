// src/adapters/ccxtUnified.js
import ccxt from 'ccxt';

const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';

// ---------------------------------------------------------------------------
// Client bootstrap
// ---------------------------------------------------------------------------

function makeOkxClOrdId(brokerCode) {
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  return (brokerCode + suffix).slice(0, 32);
}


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
    password: apiPass,
    enableRateLimit: true,
    timeout: 20000,
    options: { defaultType },
  };

  return new ccxt[id](opts);
}

export async function loadMarketsSafe(ex) {
  try {
    if (!ex.markets || Object.keys(ex.markets).length === 0) {
      await ex.loadMarkets();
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
  if (ex.markets?.[inputSymbol]) return inputSymbol;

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
  if (ex.markets[tvSymbol]) {
    return tvSymbol;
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
  // SPOT FALLBACK
  // =====================================================
  const spot = `${base}/${quote}`;
  if (ex.markets[spot]) return spot;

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
      await ex.setLeverage(leverage, symbol, {
        buyLeverage: leverage,
        sellLeverage: leverage,
      });
    }

    else if (id === 'bitget') {
      await ex.setLeverage(leverage, symbol, {
        productType: 'USDT-FUTURES',
        marginCoin: 'USDT',
      });
    }

    else if (id.includes('binance')) {
      await ex.setLeverage(leverage, symbol);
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

  let qR0 = (() => {
    try {
      return Number(ex.amountToPrecision(market.symbol, qty));
    } catch {
      return Number(qty);
    }
  })();

  // -----------------------------
  // 2️⃣ Exchange minimums
  // -----------------------------
  const mQty = Number(market?.limits?.amount?.min || 0);
  const mCost = Number(market?.limits?.cost?.min || 0);

  // enforce minimum quantity
  if (mQty && qR0 < mQty) {
    try {
      qR0 = Number(ex.amountToPrecision(market.symbol, mQty));
    } catch {
      qR0 = mQty;
    }
  }

  // enforce minimum notional (if exchange provides it)
  let notional0 = qR0 * pxR0;
  if (mCost && notional0 < mCost) {
    const needQty = mCost / pxR0;
    try {
      qR0 = Number(ex.amountToPrecision(market.symbol, needQty));
    } catch {
      qR0 = needQty;
    }
    notional0 = qR0 * pxR0;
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
    };
  }

  // ----------------------------------------------------
  // 🔥 OKX STRICT CHECK (CRITICAL FIX)
  // ----------------------------------------------------
  // OKX does NOT expose minCost, but still enforces
  // minQty * price / leverage >= wallet
  if (ex.id === 'okx' && mQty > 0) {
    const minNotional = mQty * pxR0;
    const minWalletUSD = minNotional / Math.max(1, leverage);

    if (needWalletUSD + 1e-8 < minWalletUSD) {
      return {
        ok: false,
        reason: 'insufficient-wallet-for-min-qty',
        qtyRounded: mQty,
        pxRounded: pxR0,
        needWalletUSD: minWalletUSD,
        minQty: mQty,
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
}




 else if (id === 'okx') {
    // OKX: we can still allow inline TP for convenience
    params = {
      tdMode: forcedMarginMode === 'isolated' ? 'isolated' : 'cross',
      postOnly: !!postOnly,
      ...(reduceOnly ? { reduceOnly: true } : {}),
      ...(forcedHedge ? { posSide: side === 'buy' ? 'long' : 'short' } : {}),
      ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
    };
  } else {
    // Default: try unified takeProfitPrice if supported
    params = {
      ...(reduceOnly ? { reduceOnly: true } : {}),
      ...(postOnly ? { postOnly: true } : {}),
      ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
    };
  }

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

      : id === 'okx'
      ? (() => {
          const p = { ...params };
          delete p.posSide;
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
      const ord = await ex.createOrder(symbol, 'limit', side, q, px, attempts[i]);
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
  leverage,
  {
    postOnly = true,
    reduceOnly = false,
    marginMode = 'isolated',
    hedgeMode = true, // ignored, we force hedge anyway
    takeProfitPrice,  // optional override, usually not passed
  } = {},
) {
  const id = (venue || ex.id || '').toLowerCase();
  await loadMarkets(ex);
  const mkt = ex.markets?.[symbol];
  if (!mkt) throw new Error(`Market not found: ${symbol}`);

  // 🔒 force hedge mode ON for order params as well
  const forcedHedge = true;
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
  positionIdx: side === 'buy' ? 1 : 2,

  // 🔑 FORCE MARGIN MODE
  tradeMode: forcedMarginMode === 'isolated' ? 1 : 0,
};
}

else if (id === 'okx') {
  const brokerCode = process.env.OKX_BROKER_CODE;

  params = {
    tdMode: forcedMarginMode === 'isolated' ? 'isolated' : 'cross',
    postOnly: !!postOnly,
    ...(reduceOnly ? { reduceOnly: true } : {}),
    ...(forcedHedge ? { posSide: side === 'buy' ? 'long' : 'short' } : {}),
    lever: String(leverage), // 🔑 FIX
    ...(haveTP ? { takeProfitPrice: tpRounded } : {}),
  };

  // 🔑 OKX BROKER INTEGRATION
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

      : id === 'okx'
      ? (() => {
          const p = { ...params };
          delete p.posSide;
          return p;
        })()
      : { ...params },
  ];

  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    try {
      if (DBG && i > 0)
        console.log(
          `[CompatRetry] ${ex.id} retry#${i} params=${JSON.stringify(attempts[i])}`,
        );

      // Detailed debug logging for Bybit just before createOrder
      if (DBG && id.startsWith('bybit')) {
        console.log(`[ORDER_DEBUG][bybit] createOrder attempt#${i} symbol=${symbol} side=${side} qty=${q} px=${px} params=${JSON.stringify(attempts[i])}`);
      }

      const ord = await ex.createOrder(symbol, 'limit', side, q, px, attempts[i]);

      if (DBG && id.startsWith('bybit')) {
        console.log(`[ORDER_DEBUG][bybit] createOrder result: ${JSON.stringify(ord, null, 2)}`);
      }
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

// ==================================================
// 🔑 UNIVERSAL POSITION WAIT (ALL EXCHANGES)
// ==================================================
async function waitForPosition(
  ex,
  symbol,
  entrySide,
  timeoutMs = 5000,
  pollMs = 250,
) {
  const deadline = Date.now() + timeoutMs;
  const wantSide = entrySide === 'buy' ? 'long' : 'short';

  while (Date.now() < deadline) {
    try {
      if (typeof ex.fetchPositions !== 'function') return true;

      const positions = await ex.fetchPositions([symbol]);

      const found = positions?.some((p) => {
        if (!p) return false;

        const side =
          (p.side ||
            p.posSide ||
            p.positionSide ||
            p.info?.posSide ||
            '').toLowerCase();

        const size =
          Number(
            p.contracts ??
            p.size ??
            p.positionAmt ??
            p.info?.availPos ??
            p.info?.available ??
            0
          );

        return side === wantSide && size > 0;
      });

      if (found) return true;
    } catch {
      // ignore and retry
    }

    await new Promise((r) => setTimeout(r, pollMs));
  }

  return false;
}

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
  { hedgeMode = false, marginMode = 'cross' } = {},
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
  const forcedMarginMode = (marginMode || 'cross').toLowerCase();
  const targetSide = entrySide === 'buy' ? 'sell' : 'buy';

  // --------------------------------------------------
  // 1️⃣ Compute TP price
  // --------------------------------------------------
  const rawTpPx =
    entrySide === 'buy'
      ? entryPx * (1 + tpOffsetPct)
      : entryPx * (1 - tpOffsetPct);

  // 🔒 OKX SAFETY — TP must be profitable
  if (id === 'okx') {
    if (entrySide === 'buy' && rawTpPx <= entryPx) return null;
    if (entrySide === 'sell' && rawTpPx >= entryPx) return null;
  }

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


// ===== BITGET (HEDGE MODE CLOSE) =====
if (id === 'bitget') {
  const sideL = String(entrySide || '').toLowerCase();
  const bitgetSide = sideL === 'buy' ? 'buy' : 'sell';

  const tdMode =
    forcedMarginMode === 'isolated' ? 'isolated' : 'cross';

  const params = {
    productType: 'USDT-FUTURES',
    tdMode,
    marginCoin: 'USDT',
    tradeSide: 'close',
    force: 'gtc',
  };

  try {
    const ord = await ex.createOrder(
      symbol,
      'limit',
      bitgetSide,
      q,
      px,
      params,
    );

    console.log(
      `[TP][bitget] watcher hedge TP placed side=${bitgetSide} qty=${q} @ ${px} symbol=${symbol}`,
    );
    return ord;
  } catch (e) {
    console.log(
      `[TP][bitget] watcher TP failed: ${e.message}`,
    );
    return null;
  }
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
      ...(isContract ? { reduceOnly: 'true' } : {}),
      ...(forcedHedge
        ? { positionSide: entrySide === 'buy' ? 'LONG' : 'SHORT' }
        : { positionSide: 'BOTH' }),
    };
  }

  else if (id.startsWith('bybit')) {
    params = {
      category: 'linear',
      reduceOnly: true,
      positionIdx: entrySide === 'buy' ? 1 : 2,
      tradeMode: forcedMarginMode === 'isolated' ? 1 : 0,
    };
  }

  else if (id === 'okx') {
    const brokerCode = process.env.OKX_BROKER_CODE;

    params = {
      tdMode: forcedMarginMode === 'isolated' ? 'isolated' : 'cross',
      reduceOnly: true,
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

    id === 'okx'
      ? (() => {
          const p = { ...params };
          delete p.reduceOnly;
          return p;
        })()
      : null,

    id === 'okx'
      ? (() => {
          const p = { ...params };
          delete p.posSide;
          return p;
        })()
      : null,
  ].filter(Boolean);

  let lastErr = null;

  for (let i = 0; i < attempts.length; i++) {
    try {
      if (DBG && id === 'okx') {
        console.log(
          `[TP][okx] attempt#${i} ${targetSide} ${q} @ ${px} params=${JSON.stringify(
            attempts[i],
          )}`,
        );
      }

      const ord = await ex.createOrder(
        symbol,
        orderType,
        targetSide,
        q,
        px,
        attempts[i],
      );

      return ord;
    } catch (e) {
      lastErr = e;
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
            if (DBG) console.log(`[TP][binance] fallback TP without reduceOnly failed: ${e2.message}`);
          }
        }
      }
    }
  }

  console.log(
    `[TP][${ex.id}] TP failed: ${lastErr?.message}`,
  );
  return null;
}
