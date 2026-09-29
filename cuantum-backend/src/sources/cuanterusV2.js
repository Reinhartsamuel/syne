// src/sources/cuanterusV2.js
import ccxt from 'ccxt';
import { loadMarkets } from '../adapters/ccxtUnified.js';

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  green: '\x1b[32m',
  red: '\x1b[31m',
};

const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';

/* ----------------------------- Symbol Helpers ---------------------------- */

function stripExchangePrefix(s) {
  const t = String(s || '').trim();
  return t.includes(':') ? t.split(':').pop() : t;
}
function stripPerpSuffixes(s) {
  return s
    .replace(/\.P$/i, '')
    .replace(/-PERP$/i, '')
    .replace(/PERP$/i, '');
}
function stripTailQuotes(s) {
  return s
    .replace(/:USDT$/i, '')
    .replace(/:USD$/i, '')
    .replace(/:USDC$/i, '');
}

function insertSlashIfMissing(baseQuote) {
  // Input like "BTCUSDT" -> "BTC/USDT" (only for common quotes)
  const q = ['USDT','USD','USDC','BTC','ETH'];
  for (const QUOTE of q) {
    if (baseQuote.endsWith(QUOTE) && baseQuote.length > QUOTE.length) {
      const base = baseQuote.slice(0, baseQuote.length - QUOTE.length);
      if (/^[A-Z0-9]+$/.test(base)) return `${base}/${QUOTE}`;
    }
  }
  return baseQuote;
}

function fixCommonBaseTypos(base) {
  // Quick, safe heuristics for extremely common cases
  // e.g. "BT" -> "BTC", "XBT" -> "BTC"
  if (base === 'BT') return 'BTC';
  if (base === 'XBT') return 'BTC';
  return base;
}

function normalizeTvSymbolToUnified(tvSymbol = '') {
  if (!tvSymbol) return 'BTC/USDT';
  let raw = String(tvSymbol).trim().toUpperCase();

  raw = stripExchangePrefix(raw);
  raw = stripPerpSuffixes(raw);
  raw = stripTailQuotes(raw);

  // Remove stray spaces and invalid chars, keep alnum + / only
  raw = raw.replace(/[^\w/]/g, '');

  // If it already looks like BASE/QUOTE keep it (we’ll still sanity check)
  if (raw.includes('/')) {
    const parts = raw.split('/');
    const base = fixCommonBaseTypos(parts[0]);
    const quote = parts[1] || 'USDT';
    return `${base}/${quote}`.replace(/\/{2,}/g, '/');
  }

  // No slash? Try to insert one (BTCUSDT -> BTC/USDT)
  raw = insertSlashIfMissing(raw);

  // Final guard
  if (!raw.includes('/')) return 'BTC/USDT';
  const [base, quote] = raw.split('/');
  return `${fixCommonBaseTypos(base)}/${quote}`;
}

async function resolveMarketSymbolCcxt(ex, venue, tvSymbol, { accountType = 'futures', preferLinear = true } = {}) {
  const unified = normalizeTvSymbolToUnified(tvSymbol);
  // Use shared cache to avoid rate limit bans
  await loadMarkets(ex);

  if (ex.markets && ex.markets[unified]) return ex.markets[unified].symbol;

  // Try some direct alternates
  const noTail = unified.replace(/:USDT$|:USD$|:USDC$/i,''); // mostly no-op now
  const altUsd  = noTail.replace('/USDT','/USD');
  const altUsdc = noTail.replace('/USDT','/USDC');
  const compact = noTail.replace('/', '');

  for (const cand of [unified, noTail, altUsd, altUsdc, compact]) {
    if (ex.markets[cand]) return ex.markets[cand].symbol;
  }

  // Fuzzy: try to recover bases like "BT/USDT" -> "BTC/USDT"
  const [rawBase, rawQuote] = noTail.split('/');
  const base = fixCommonBaseTypos(rawBase || '');
  const quote = rawQuote || 'USDT';

  const markets = Object.values(ex.markets || {});
  // 1) exact quote, base startsWith(base)
  let best = null, bestScore = -1;
  for (const m of markets) {
    if ((m.quote === quote) && m.base && m.base.startsWith(base)) {
      const sc = (m.base === base ? 3 : 2) + (accountType === 'futures' ? (m.swap ? 2 : 0) : (m.spot ? 2 : 0)) + (preferLinear && /USDT|USDC/.test(m.quote) ? 1 : 0);
      if (sc > bestScore) { best = m; bestScore = sc; }
    }
  }
  if (best) return best.symbol;

  // 2) any quote, base startsWith(base)
  for (const m of markets) {
    if (m.base && m.base.startsWith(base)) {
      const sc = (m.base === base ? 2 : 1) + (accountType === 'futures' ? (m.swap ? 2 : 0) : (m.spot ? 2 : 0)) + (preferLinear && /USDT|USDC/.test(m.quote) ? 1 : 0);
      if (sc > bestScore) { best = m; bestScore = sc; }
    }
  }
  if (best) return best.symbol;

  // 3) last resort: common canonical pairs
  const fallbacks = ['BTC/USDT','ETH/USDT','BTC/USDC','ETH/USDC'];
  for (const f of fallbacks) if (ex.markets[f]) return f;

  const err = new ccxt.BadSymbol(`No market found for ${unified} on ${venue} (${accountType})`);
  err.name = 'BadSymbol';
  throw err;
}

/* ------------------------------ Math Helpers ----------------------------- */

function atr(highs, lows, closes, period = 20) {
  if (highs.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < highs.length; i++) {
    const h = highs[i], l = lows[i], cPrev = closes[i - 1];
    const tr = Math.max(h - l, Math.abs(h - cPrev), Math.abs(l - cPrev));
    trs.push(tr);
  }
  // Wilder RMA
  let rma = trs.slice(0, period).reduce((a,b)=>a+b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    rma = (rma * (period - 1) + trs[i]) / period;
  }
  return rma;
}

function pct(n, d) { return (n / d) * 100; }

/* --------------------------- Main Strategy Logic -------------------------- */

export default async function cuanterusRunner(strategy) {
  const venueForData = (process.env.CUAN_MARKET_DATA_VENUE || 'binanceusdm').toLowerCase();
  const tfMin       = Number(strategy?.config?.tfMin || 5);
  const tvSymbolIn  = strategy?.config?.symbol || 'BTCUSDT';
  const tvUnified   = normalizeTvSymbolToUnified(tvSymbolIn);

  // Market data exchange
  let ex;
  switch (venueForData) {
    case 'binanceusdm': ex = new ccxt.binanceusdm({ enableRateLimit: true }); break;
    case 'okx':         ex = new ccxt.okx({ enableRateLimit: true });         break;
    case 'bybit':       ex = new ccxt.bybit({ enableRateLimit: true });       break;
    case 'bitget':      ex = new ccxt.bitget({ enableRateLimit: true });      break;
    default:            ex = new ccxt.binanceusdm({ enableRateLimit: true });
  }

  // Resolve to a known symbol (fixes BTC//USDT & BT/USDT cases)
  let symbol;
  try {
    symbol = await resolveMarketSymbolCcxt(ex, venueForData, tvUnified, {
      accountType: 'futures',
      preferLinear: true,
    });
  } catch (e) {
    // Gracefully handle unavailable markets (exchange API down, timeout, etc.)
    if (e.name === 'BadSymbol' || e.message?.includes('No market found')) {
      if (DBG) console.log(`${C.dim}[CUAN][warn] markets unavailable for ${venueForData} — skipping ${tvUnified}${C.reset}`);
      return { triggered:false, triggers:[], tvSymbol:tvUnified, lastPrice:null, debug:{reason:'markets_unavailable'} };
    }
    throw e;
  }

  const tfStr = tfMin >= 60 ? `${Math.round(tfMin/60)}h` : `${tfMin}m`;

  // 4H for ATR(20)
  const need4h = 20 + 5;
  const h4 = await ex.fetchOHLCV(symbol, '4h', undefined, need4h);
  if (!Array.isArray(h4) || h4.length < 21) {
    if (DBG) console.log(`${C.dim}[CUAN][warn] insufficient 4H data for ATR on ${symbol}${C.reset}`);
    return { triggered:false, triggers:[], tvSymbol:tvUnified, lastPrice:null, debug:{reason:'no_4h_data'} };
  }

  const highs4 = h4.map(x=>x[2]);
  const lows4  = h4.map(x=>x[3]);
  const closes4= h4.map(x=>x[4]);
  const atr20  = atr(highs4, lows4, closes4, 20);
  const lastClose4h = closes4[closes4.length - 1];
  const ATR4H_percent = (pct(atr20, lastClose4h)) / 6;

  // Working timeframe last two bars
  const m = await ex.fetchOHLCV(symbol, tfStr, undefined, 3);
  if (!Array.isArray(m) || m.length < 2) {
    return { triggered:false, triggers:[], tvSymbol:tvUnified, lastPrice:null, debug:{reason:'no_tf_data'} };
  }

  const prev = m[m.length - 2];
  const curr = m[m.length - 1];

  const prevLow = prev[3], prevHigh = prev[2];
  const currLow = curr[3], currHigh = curr[2];
  const currClose = curr[4];
  const ts = curr[0];

  // Limit levels (mirror of Pine)
  const limitBuy  = currClose * (1 - ATR4H_percent / 100);
  const limitSell = currClose * (1 + ATR4H_percent / 100);

  // Cross rules (mirror of Pine)
  const buyCross  = (prevLow > limitBuy)  && (currLow < limitBuy);
  const sellCross = (prevHigh < limitSell) && (currHigh > limitSell);

  const triggers = [];
  if (buyCross) {
    triggers.push({
      side: 'buy',
      limitPrice: limitBuy,
      cancelOpposite: true,
      tpHintPct: ATR4H_percent,
      slHintPct: ATR4H_percent,
      ts,
    });
  }
  if (sellCross) {
    triggers.push({
      side: 'sell',
      limitPrice: limitSell,
      cancelOpposite: true,
      tpHintPct: ATR4H_percent,
      slHintPct: ATR4H_percent,
      ts,
    });
  }

  const triggered = triggers.length > 0;
  const debug = {
    venueForData,
    requestedSymbol: tvSymbolIn,
    tvSymbolUnified: tvUnified,
    resolvedSymbol: symbol,
    tfStr,
    nowIso: new Date().toISOString(),
    barTime: new Date(ts).toISOString(),
    close: currClose,
    ATR4H_percent,
    limitBuy,
    limitSell,
    flags: { buyCross, sellCross },
  };

  const color = triggered ? C.green : C.cyan;
  console.log(
    `${color}[CUANTERUS][scan] ${strategy.name} ${tvUnified} ${tfStr} @ ${debug.barTime} ` +
    `close=${currClose} ATR4H%=${ATR4H_percent.toFixed(6)} ` +
    `LMT_buy=${limitBuy} LMT_sell=${limitSell} flags: buy=${buyCross} sell=${sellCross}${C.reset}`
  );

  return {
    triggered,
    triggers,
    tvSymbol: tvUnified,
    lastPrice: currClose,
    // Open time (ms) of the working-timeframe bar this decision came from.
    // The runner uses it to route at most one trigger per (bar, side) — this
    // engine is stateless, so the same cross otherwise re-fires every tick.
    barTs: ts,
    debug,
  };
}
