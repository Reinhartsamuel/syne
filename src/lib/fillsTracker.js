// src/lib/fillsTracker.js
// Utility: reconcile a freshly-placed entry with TP/SL targets (computed from ATR or custom pct)
// Safe-by-default: computes & returns targets; can optionally place orders if placeTP/SL = true.

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  red: '\x1b[31m',
};

function fnum(n, d = 6) { return (Number(n) || 0).toFixed(d); }

// Round price to tick size and amount to step size if market meta is present
function roundToMarket(market, price, amount) {
  let px = Number(price);
  let amt = Number(amount);

  const tick = Number(market?.precision?.price ?? market?.info?.tickSize ?? market?.limits?.price?.min ?? 0);
  const step = Number(market?.precision?.amount ?? market?.info?.stepSize ?? market?.limits?.amount?.step ?? 0);

  if (tick && isFinite(tick) && tick > 0) {
    px = Math.round(px / tick) * tick;
  }
  if (step && isFinite(step) && step > 0) {
    amt = Math.floor(amt / step) * step; // floor for safety on min step
  }
  return { price: px, amount: amt };
}

function deriveTargets({ side, entryPrice, atr4hPct, tpPct, slPct }) {
  // atr4hPct is a fraction (e.g., 0.00118) from cuanterusV2; tpPct/slPct are fractions if provided (0.01 = 1%)
  const mul = (v) => 1 + v;
  const sub = (v) => 1 - v;

  const useTp = (typeof tpPct === 'number' && tpPct > 0) ? tpPct : (typeof atr4hPct === 'number' ? atr4hPct : 0);
  const useSl = (typeof slPct === 'number' && slPct > 0) ? slPct : (typeof atr4hPct === 'number' ? atr4hPct : 0);

  let tp = null, sl = null;
  if (side === 'buy') {
    if (useTp > 0) tp = entryPrice * mul(useTp);
    if (useSl > 0) sl = entryPrice * sub(useSl);
  } else if (side === 'sell') {
    if (useTp > 0) tp = entryPrice * sub(useTp);
    if (useSl > 0) sl = entryPrice * mul(useSl);
  }
  return { tp, sl };
}

// Best-effort param mapping per venue for reduce-only TP/SL.
// We use ccxt unified createOrder; some venues may ignore postOnly/hedge flags.
// If placement fails, we log and still return the computed targets.
async function placeTP(ex, venue, market, symbol, side, qty, price, { hedgeMode, marginMode }) {
  const params = { reduceOnly: true };
  const v = (venue || '').toLowerCase();

  // postOnly on TP to mimic maker TP where possible
  if (v === 'okx') {
    params.tdMode = (marginMode === 'isolated') ? 'isolated' : 'cross';
    if (hedgeMode) {
      // On OKX, posSide: 'long' reduces long, 'short' reduces short
      params.posSide = side === 'buy' ? 'short' : 'long'; // TP is opposite side reduce
    }
    params.postOnly = true;
  } else if (v.startsWith('binance')) {
    params.timeInForce = 'GTX';
  } else if (v === 'bybit' || v === 'bitget') {
    params.postOnly = true;
  }

  const opp = side === 'buy' ? 'sell' : 'buy';
  return ex.createOrder(symbol, 'limit', opp, qty, price, params);
}

async function placeSL(ex, venue, market, symbol, side, qty, stopPrice, { hedgeMode, marginMode }) {
  const params = { reduceOnly: true };
  const v = (venue || '').toLowerCase();

  // ccxt unified stop-market; different venues need different fields
  if (v.startsWith('binance')) {
    // Binance futures: type 'stop_market' + stopPrice
    params.stopPrice = stopPrice;
    if (hedgeMode) params.positionSide = (side === 'buy') ? 'LONG' : 'SHORT';
    return ex.createOrder(symbol, 'stop_market', (side === 'buy' ? 'sell' : 'buy'), qty, undefined, params);
  } else if (v === 'okx') {
    // OKX: use stop-market with tdMode (+ posSide if hedge)
    params.tdMode = (marginMode === 'isolated') ? 'isolated' : 'cross';
    if (hedgeMode) params.posSide = side === 'buy' ? 'long' : 'short'; // SL is same side as position
    // In many ccxt versions, okx stop market uses 'stop' with trigger params;
    // but unified 'stop_market' with 'stopPrice' generally works:
    params.stopPrice = stopPrice;
    return ex.createOrder(symbol, 'stop_market', (side === 'buy' ? 'sell' : 'buy'), qty, undefined, params);
  } else if (v === 'bybit' || v === 'bitget') {
    params.stopPrice = stopPrice;
    return ex.createOrder(symbol, 'stop_market', (side === 'buy' ? 'sell' : 'buy'), qty, undefined, params);
  }

  // Fallback: try unified
  params.stopPrice = stopPrice;
  return ex.createOrder(symbol, 'stop_market', (side === 'buy' ? 'sell' : 'buy'), qty, undefined, params);
}

/**
 * Public API — can be called with either:
 *  1) A single context object:
 *     {
 *       ex, venue, follower, market, symbol, side, qty, entryPrice,
 *       hedgeMode, marginMode, accountType, atr4hPct, tpPct, slPct,
 *       placeTP, placeSL, logPrefix
 *     }
 *
 *  2) Legacy positional:
 *     (ex, venue, follower, market, entryOrder, opts)
 *     where opts may contain { atr4hPct, placeTP, placeSL, logPrefix }
 */
export async function reconcileFillsAndTPSL(...args) {
  let ctx = {};
  if (args.length === 1 && typeof args[0] === 'object' && args[0] !== null && ('ex' in args[0] || 'symbol' in args[0])) {
    ctx = args[0];
  } else {
    // Positional to ctx adapter
    const [ex, venue, follower, market, entryOrder, opts = {}] = args;
    ctx = {
      ex,
      venue,
      follower,
      market,
      symbol: entryOrder?.symbol,
      side: (entryOrder?.side || '').toLowerCase(),
      qty: Number(entryOrder?.amount || entryOrder?.qty || 0),
      entryPrice: Number(entryOrder?.price || opts.entryPrice || 0),
      hedgeMode: !!follower?.hedgeMode,
      marginMode: follower?.marginMode || 'cross',
      accountType: follower?.accountType || 'futures',
      atr4hPct: opts.atr4hPct, // fraction
      tpPct: (typeof follower?.takeProfitPct === 'number') ? (follower.takeProfitPct / 100) : undefined,
      slPct: (typeof follower?.stopLossPct === 'number') ? (follower.stopLossPct / 100) : undefined,
      placeTP: !!opts.placeTP,
      placeSL: !!opts.placeSL,
      logPrefix: opts.logPrefix || '',
    };
  }

  const {
    ex, venue, follower, market, symbol, side,
    qty, entryPrice, hedgeMode = false, marginMode = 'cross',
    atr4hPct, tpPct, slPct, placeTP: doTP = false, placeSL: doSL = false, logPrefix = ''
  } = ctx;

  if (!symbol || !side || !entryPrice || !qty) {
    // nothing to do; return computed if possible
    const tg = deriveTargets({ side, entryPrice, atr4hPct, tpPct, slPct });
    return { ok: false, reason: 'missing-input', ...tg };
  }

  const { tp, sl } = deriveTargets({ side, entryPrice, atr4hPct, tpPct, slPct });

  // If we have market meta, round targets & qty
  const roundedTP = (tp && market) ? roundToMarket(market, tp, qty).price : tp;
  const roundedSL = (sl && market) ? roundToMarket(market, sl, qty).price : sl;
  const roundedQty = market ? roundToMarket(market, entryPrice, qty).amount : qty;

  // Optionally place orders
  const results = { ok: true, symbol, side, entryPrice, qty: roundedQty, tp: roundedTP, sl: roundedSL };

  try {
    if (doTP && roundedTP) {
      await placeTP(ex, venue, market, symbol, side, roundedQty, roundedTP, { hedgeMode, marginMode });
      console.log(`${C.green}${logPrefix}[TP] ${symbol} ${side === 'buy' ? 'SELL' : 'BUY'} reduce-only @ ${fnum(roundedTP)} qty=${fnum(roundedQty)}${C.reset}`);
      results.tpPlaced = true;
    }
  } catch (e) {
    console.log(`${C.yellow}${logPrefix}[TP-warn] ${e.message}${C.reset}`);
    results.tpPlaced = false;
    results.tpError = e.message;
  }

  try {
    if (doSL && roundedSL) {
      await placeSL(ex, venue, market, symbol, side, roundedQty, roundedSL, { hedgeMode, marginMode });
      console.log(`${C.green}${logPrefix}[SL] ${symbol} ${side === 'buy' ? 'SELL' : 'BUY'} stop-market @ ${fnum(roundedSL)} qty=${fnum(roundedQty)}${C.reset}`);
      results.slPlaced = true;
    }
  } catch (e) {
    console.log(`${C.yellow}${logPrefix}[SL-warn] ${e.message}${C.reset}`);
    results.slPlaced = false;
    results.slError = e.message;
  }

  return results;
}

// default export includes the named for convenience
export default { reconcileFillsAndTPSL };
