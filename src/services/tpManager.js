// src/services/tpManager.js

import ccxt from 'ccxt';

const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  red: '\x1b[31m',
};

/* ============================================================================
   TP math + rounding
   ========================================================================== */

// pct is decimal (0.002 = 0.2%)
export function computeTpPrice(side, entryPrice, pct) {
  const e = Number(entryPrice);
  const p = Number(pct);
  // Allow p <= 0 for delta neutral / breakeven
  if (!Number.isFinite(e) || e <= 0 || !Number.isFinite(p)) {
    throw new Error(`computeTpPrice: bad args entry=${entryPrice} pct=${pct}`);
  }

  const s = String(side || '').toLowerCase();

  // LONG (buy)  -> TP above entry
  // SHORT (sell) -> TP below entry
  return s === 'buy' ? e * (1 + p) : e * (1 - p);
}

export function roundPrice(ex, symbol, price) {
  try {
    const prec = ex.markets?.[symbol]?.precision?.price;
    if (prec != null) return Number(Number(price).toFixed(prec));
    return Number(ex.priceToPrecision(symbol, price));
  } catch {
    return Number(price);
  }
}

export function roundQty(ex, symbol, qty) {
  try {
    const prec = ex.markets?.[symbol]?.precision?.amount;
    if (prec != null) return Number(Number(qty).toFixed(prec));
    return Number(ex.amountToPrecision(symbol, qty));
  } catch {
    return Number(qty);
  }
}

function opposite(side) {
  return String(side).toLowerCase() === 'buy' ? 'sell' : 'buy';
}

/* ============================================================================
   Lightweight fill accounting so we can decide per-entry vs aggregate
   ========================================================================== */

// Lightweight fill accounting for potential aggregate TP
// key = `${exId}|${symbol}|${posKey}|${side}`
const fillBook = new Map();

/**
 * Keep track of fills per (exchange, symbol, posKey, side).
 * We store:
 * - count   : how many fills
 * - qtySum  : total filled qty
 * - lastQty : last fill size (used as "1x order size" reference)
 */
export function noteFill(
  symbol,
  side,
  exId = 'generic',
  posKey = 'BOTH',
  qty = 0,
) {
  const k = `${String(exId)}|${symbol}|${posKey}|${side}`;
  const f = fillBook.get(k) || { count: 0, qtySum: 0, lastQty: 0 };

  f.count += 1;

  const qAbs = Math.abs(Number(qty) || 0);
  if (qAbs > 0) {
    f.qtySum += qAbs;
    f.lastQty = qAbs;
  }

  fillBook.set(k, f);

  if (DBG) {
    console.log(
      `[TPStats] noteFill key=${k} count=${f.count} qtySum=${f.qtySum} lastQty=${f.lastQty}`,
    );
  }
}

/**
 * After N fills on the same side, if the *position size* is at least
 * `ratio` × the typical order size, place ONE aggregate TP using the
 * position's **average entry price**.
 *
 * Rules:
 * - threshold = min fill count before we even consider aggregate TP
 * - ratio     = position size must be >= ratio × "1x entry size" (default 5x)
 * - pct       = TP offset from avg entry (0.002 = 0.2%)
 *
 * For LONG:
 *   TP = entryPrice * (1 + pct)
 * For SHORT:
 *   TP = entryPrice * (1 - pct)
 *
 * This works for all exchanges because we use `placeReduceOnlyLimit`,
 * which already has per-venue params (Binance/Bybit/Bitget/OKX).
 *
 * NOTE: Bitget uses hedge-mode close rules internally inside placeReduceOnlyLimit.
 */
export async function maybeAdjustTpAfterN(
  ex,
  symbol,
  side,
  {
    threshold = 5,
    ratio = 2,
    pct = 0.002,
    hedgeMode = true,
  } = {},
) {
  const exId = ex.id || 'generic';
  const sideL = String(side || '').toLowerCase();

  const posKey = hedgeMode
    ? sideL === 'buy'
      ? 'LONG'
      : 'SHORT'
    : 'BOTH';

  const k = `${exId}|${symbol}|${posKey}|${sideL}`;
  const f = fillBook.get(k);
  if (!f) {
    if (DBG) console.log(`[TP][${ex.id}] maybeAdjustTpAfterN: no stats for ${k}`);
    return false;
  }

  // Require at least N fills on this side before aggregating
  if (f.count < threshold) {
    if (DBG) {
      console.log(
        `[TP][${ex.id}] maybeAdjustTpAfterN: fills=${f.count} < threshold=${threshold} for ${k}`,
      );
    }
    return false;
  }

  try {
    const pos = await fetchSidePosition(ex, symbol, sideL, hedgeMode);
    if (!pos) {
      if (DBG) {
        console.log(
          `[TP][${ex.id}] maybeAdjustTpAfterN: no side position for ${symbol}`,
        );
      }
      return false;
    }

    const entryPrice = Number(pos.entryPrice) || 0;
    const size = Math.abs(Number(pos.size) || 0);

    if (!(entryPrice > 0 && size > 0)) {
      if (DBG) {
        console.log(
          `[TP][${ex.id}] maybeAdjustTpAfterN: invalid pos entryPrice=${entryPrice} size=${size} for ${symbol}`,
        );
      }
      return false;
    }

    // Approximate "1x order size" from fills (prefer last fill)
    const unitQty = Math.abs(
      Number(
        f.lastQty ||
          (f.qtySum && f.count ? f.qtySum / f.count : 0),
      ) || 0,
    );
    if (unitQty <= 0) {
      if (DBG) {
        console.log(
          `[TP][${ex.id}] maybeAdjustTpAfterN: unitQty <= 0 (qtySum=${f.qtySum}, count=${f.count})`,
        );
      }
      return false;
    }

    const required = unitQty * ratio;
    if (size < required) {
      if (DBG) {
        console.log(
          `[TP][${ex.id}] agg-TP skip ${symbol}: posSize=${size} < required=${required} (unitQty=${unitQty}, ratio=${ratio})`,
        );
      }
      return false;
    }

    // Compute TP from **position avg entry**
    const rawTpPx = computeTpPrice(sideL, entryPrice, pct);
    const tpPx = roundPrice(ex, symbol, rawTpPx);

    const ok = await placeReduceOnlyLimit(
      ex,
      symbol,
      opposite(sideL), // for Bitget we remap inside placeReduceOnlyLimit
      size,
      tpPx,
      { hedgeMode },
    );
    if (!ok) {
      if (DBG) {
        console.log(
          `[TP][${ex.id}] maybeAdjustTpAfterN: placeReduceOnlyLimit returned falsy for ${symbol}`,
        );
      }
      return false;
    }

    // Reset counters for this (exchange, symbol, posKey, side)
    fillBook.set(k, { count: 0, qtySum: 0, lastQty: 0 });

    if (DBG) {
      console.log(
        `${C.green}[TP][${ex.id}] agg-TP placed ${symbol} side=${sideL} posSize=${size} tpPx=${tpPx}${C.reset}`,
      );
    }

    return true;
  } catch (e) {
    if (DBG) {
      console.log(
        `[TP][${ex.id}] maybeAdjustTpAfterN error for ${symbol}: ${e.message}`,
      );
    }
    return false;
  }
}

/* ============================================================================
   Public helpers used by your runner/execWebhook
   ========================================================================== */

/**
 * placeImmediateTpForPending – computes TP from the *limitEntryPx* you just submitted.
 * It places a reduce-only opposite-side limit order with qty = the entry qty (per-entry TP).
 *
 * NOTE: In your current runner, per-entry TP is often handled via
 *       placeImmediateReduceOnlyTpUnified in ccxtUnified.js.
 *       This helper is still here for compatibility with older flows.
 */
export async function placeImmediateTpForPending(
  ex,
  symbol,
  side,
  limitEntryPx,
  qty,
  pct,
  { hedgeMode = true } = {},
) {
  try {
    const tpPx = roundPrice(ex, symbol, computeTpPrice(side, limitEntryPx, pct));
    const tpQty = roundQty(ex, symbol, qty);

    await placeReduceOnlyLimit(ex, symbol, opposite(side), tpQty, tpPx, {
      hedgeMode,
      reason: 'immediate TP from pending entry',
    });

    if (DBG) {
      console.log(
        `${C.green}[TP][${ex.id}] immediate per-entry TP placed: ${symbol} ${opposite(
          side,
        ).toUpperCase()} ${tpQty} @ ${tpPx}${C.reset}`,
      );
    }
    return { ok: true, price: tpPx, qty: tpQty };
  } catch (e) {
    console.log(
      `${C.dim}[TP][${ex.id}] immediate per-entry TP skipped/failed: ${e.message}${C.reset}`,
    );
    return { ok: false, error: e.message };
  }
}

/**
 * setTpFromEntryPct – for *filled* position: reads the average entry price and
 * places a reduce-only TP at entry±pct. By default quantity = entire side position.
 * If you want per-entry style, pass a custom qty (e.g. last fill qty) via opts.perEntryQty.
 */
export async function setTpFromEntryPct(
  ex,
  symbol,
  side,
  pct,
  { hedgeMode = true, perEntryQty = null } = {},
) {
  try {
    const pos = await fetchSidePosition(ex, symbol, side, hedgeMode);
    if (!pos || !pos.entryPrice || !pos.size) {
      throw new Error('no side position / entry price');
    }

    const tpPx = roundPrice(ex, symbol, computeTpPrice(side, pos.entryPrice, pct));
    const tpQty = roundQty(
      ex,
      symbol,
      perEntryQty != null ? perEntryQty : Math.abs(Number(pos.size)),
    );

    await placeReduceOnlyLimit(ex, symbol, opposite(side), tpQty, tpPx, {
      hedgeMode,
      reason: 'setTpFromEntryPct',
    });

    if (DBG) {
      console.log(
        `${C.green}[TP][${ex.id}] setTpFromEntryPct: ${symbol} ${opposite(
          side,
        ).toUpperCase()} ${tpQty} @ ${tpPx}${C.reset}`,
      );
    }
    return { ok: true, price: tpPx, qty: tpQty };
  } catch (e) {
    console.log(
      `${C.red}[TP][${ex.id}] setTpFromEntryPct failed: ${e.message}${C.reset}`,
    );
    return { ok: false, error: e.message };
  }
}

/* ============================================================================
   Exchange-specific reduce-only LIMIT placement
   ========================================================================== */

async function placeReduceOnlyLimit(
  ex,
  symbol,
  side,
  qty,
  price,
  { hedgeMode = true, reason = '' } = {},
) {
  await safeLoadMarkets(ex);
  const id = (ex.id || '').toLowerCase();
  const mkt = ex.markets?.[symbol];

  if (!mkt) throw new Error(`market not loaded for ${symbol}`);

  const q = roundQty(ex, symbol, qty);
  const p = roundPrice(ex, symbol, price);

  if (DBG) {
    console.log(
      `[TP][${ex.id}] placeReduceOnlyLimit reason="${reason}" symbol=${symbol} side=${side} qty=${q} px=${p}`,
    );
  }

  // By default do NOT postOnly for TP; just GTC reduce-only or close-mode

  // ------------------------ BINANCE ------------------------
  if (id.includes('binance')) {
    // Binance USDM reduceOnly:
    // - only for futures/portfolio margin, not spot
    // - param is string 'true' | 'false'
    // - positionSide LONG/SHORT for hedge mode, else BOTH
    // - DO NOT pass reduceOnly if market is NOT contract (avoid -1106)
    const isContract = !!mkt.contract;
    const params = {};

    if (isContract) {
      params.reduceOnly = 'true'; // string form for binance futures
      if (hedgeMode) {
        // SELL TP closes LONG -> positionSide LONG
        // BUY  TP closes SHORT -> positionSide SHORT
        params.positionSide = side === 'sell' ? 'LONG' : 'SHORT';
      } else {
        // one-way mode
        params.positionSide = 'BOTH';
      }
    }

    try {
      return await ex.createOrder(symbol, 'limit', side, q, p, params);
    } catch (e) {
      // If we still hit -1106, fallback without reduceOnly param
      const msg = String(e?.message || '');
      if (/(-1106|reduceonly)/i.test(msg) && isContract) {
        if (DBG)
          console.log(
            `${C.dim}[TP][binance] retry without reduceOnly param: ${msg}${C.reset}`,
          );
        const fallback = { ...(params || {}) };
        delete fallback.reduceOnly;
        return await ex.createOrder(symbol, 'limit', side, q, p, fallback);
      }
      throw e;
    }
  }

  // ------------------------ BYBIT ------------------------
  if (id === 'bybit' || id === 'bybitusdm' || id === 'bybit2') {
    // Linear USDT Perp:
    // timeInForce default ok, reduceOnly true, positionIdx (1 long, 2 short in hedge; 0 one-way)
    const params = {
      category: 'linear',
      reduceOnly: true,
      positionIdx: hedgeMode ? (side === 'sell' ? 1 : 2) : 0, // SELL closes LONG(1), BUY closes SHORT(2)
    };
    return await ex.createOrder(symbol, 'limit', side, q, p, params);
  }

  // ------------------------ OKX ------------------------
  if (id === 'okx') {
    // OKX: reduceOnly flag + posSide long/short in hedge
    const params = {
      tdMode: 'cross',
      reduceOnly: true,
      ...(hedgeMode ? { posSide: side === 'sell' ? 'long' : 'short' } : {}),
    };

    const symbolToSend = (id === 'okx' && ex.markets?.[symbol]?.id) 
      ? ex.markets[symbol].id 
      : symbol;

    return await ex.createOrder(symbolToSend, 'limit', side, q, p, params);
  }

  // ------------------------ BITGET (hedge mode) ------------------------
  if (id === 'bitget') {
    /**
     * Bitget hedge mode rules from docs:
     * - Open long:  side=buy,  tradeSide=open
     * - Close long: side=buy,  tradeSide=close
     * - Open short: side=sell, tradeSide=open
     * - Close short:side=sell, tradeSide=close
     *
     * Your unified caller passes side = opposite(entrySide)
     *   - For closing LONG, caller side='sell' (opposite of 'buy')
     *   - For closing SHORT, caller side='buy' (opposite of 'sell')
     *
     * We must map that back to Bitget hedge close semantics:
     *   - close LONG -> bitgetSide = 'buy'
     *   - close SHORT-> bitgetSide = 'sell'
     *
     * We also must NOT use reduceOnly here (Bitget says reduceOnly is for
     * one-way mode), and must send tradeSide='close' explicitly.
     */

    const sideL = String(side || '').toLowerCase();

    // If unified says SELL (closing long), Bitget wants BUY(close)
    // If unified says BUY  (closing short), Bitget wants SELL(close)
    const bitgetSide = sideL === 'sell' ? 'buy' : 'sell';

    const params = {
      productType: 'USDT-FUTURES',
      // Let account-level margin mode (isolated/cross) apply; you already
      // call setMarginMode upstream. We don't force marginMode here anymore.
      // marginMode: 'isolated' | 'crossed', // omitted to avoid conflicts
      // marginCoin is generally USDT for your setup; can be omitted if set elsewhere:
      // marginCoin: 'USDT',
      tradeSide: 'close', // REQUIRED in hedge mode for closing
      // No reduceOnly here (Bitget doc: reduceOnly is for one-way mode)
    };

    if (DBG) {
      console.log(
        `[TP][bitget] hedge close TP symbol=${symbol} side(unified)=${sideL} mappedSide=${bitgetSide} qty=${q} px=${p} params=${JSON.stringify(
          params,
        )}`,
      );
    }

    try {
      return await ex.createOrder(symbol, 'limit', bitgetSide, q, p, params);
    } catch (e) {
      console.log(
        `${C.red}[TP][bitget] hedge close TP failed: ${e.message}${C.reset}`,
      );
      return null;
    }
  }

  // ------------------------ DEFAULT / OTHER ------------------------
  try {
    return await ex.createOrder(symbol, 'limit', side, q, p, { reduceOnly: true });
  } catch {
    return await ex.createOrder(symbol, 'limit', side, q, p);
  }
}

/* ============================================================================
   Position readers (best-effort across venues)
   ========================================================================== */

async function safeLoadMarkets(ex) {
  try {
    if (!ex.markets) await ex.loadMarkets();
  } catch {}
}

async function fetchSidePosition(ex, symbol, side, hedgeMode = true) {
  // Returns { size, entryPrice } for the *side* (long or short)
  await safeLoadMarkets(ex);
  const id = (ex.id || '').toLowerCase();
  const wantLong = String(side || '').toLowerCase() === 'buy';

  // Try CCXT unified fetchPositions first
  try {
    const list = await ex.fetchPositions([symbol]);
    // CCXT normalizes: contracts with info about side/positionAmt/entryPrice
    let best = null;
    for (const p of list || []) {
      if (!p || p.symbol !== symbol) continue;
      // If hedge -> two positions (long/short). Use contracts > 0 for long, < 0 for short.
      const amt = Number(
        p.contracts ??
          p.positionAmt ??
          p.size ??
          p.info?.positionAmt ??
          0,
      );
      const ep = Number(p.entryPrice ?? p.info?.entryPrice ?? 0);
      if (wantLong && amt > 0) best = { size: amt, entryPrice: ep };
      if (!wantLong && amt < 0) best = { size: amt, entryPrice: ep };
    }
    if (best) return best;
  } catch {}

  // Binance fallback via fetchPositionRisk (some ccxt versions expose it)
  if (id.includes('binance') && typeof ex.fetchPositionRisk === 'function') {
    try {
      const risks = await ex.fetchPositionRisk([symbol]);
      for (const r of risks || []) {
        if (r.symbol !== symbol) continue;
        const amt = Number(
          r.contracts ??
            r.positionAmt ??
            r.info?.positionAmt ??
            0,
        );
        const ep = Number(r.entryPrice ?? r.info?.entryPrice ?? 0);
        if (wantLong && amt > 0) return { size: amt, entryPrice: ep };
        if (!wantLong && amt < 0) return { size: amt, entryPrice: ep };
      }
    } catch {}
  }

  // As a last resort you could inspect balances or raw info,
  // but for now just return null if nothing matched.
  return null;
}

/* ============================================================================
   (Optional) Global “mass TP” if you want a different rule than maybeAdjustTpAfterN
   ========================================================================== */

export async function massTpOnEntirePosition(
  ex,
  symbol,
  side,
  { pct = 0.02, hedgeMode = true } = {},
) {
  const pos = await fetchSidePosition(ex, symbol, side, hedgeMode);
  if (!pos || !pos.size || !pos.entryPrice) {
    return { ok: false, error: 'no position' };
  }

  const tpPx = roundPrice(ex, symbol, computeTpPrice(side, pos.entryPrice, pct));
  const tpQty = Math.abs(Number(pos.size));

  await placeReduceOnlyLimit(ex, symbol, opposite(side), tpQty, tpPx, {
    hedgeMode,
    reason: 'massTpOnEntirePosition',
  });
  return { ok: true, price: tpPx, qty: tpQty };
}
