// src/sources/gridAtr.js
// ---------------------------------------------------------------------------
// ATR Grid engine — strategy source `cuanterus_grid_atr`.
//
// Pure, I/O-free decision module. `gridStep()` takes the current per-venue grid
// state plus a fresh market context (close, Wilder ATR, optional trend EMAs)
// and returns the next state plus actions (lay / recenter / close). The
// runner section in src/runner.js owns persistence (StrategyState.json.venues
// [venue].grid), order routing (routeTriggersToFollowers) and exchange
// reconciliation — keep this module free of ccxt/mongoose so it stays unit
// testable with synthetic data.
//
// Strategy shape (per venue):
//   base = close of the lay bar on the ATR timeframe
//   long legs   (buy)  at base * (1 - k * spacing),  k = 1..N   [below base]
//   short legs  (sell) at base * (1 + k * spacing),  k = 1..N   [above base]
//   spacing     = atrMult * ATR / close   (volatility-scaled, clamped)
//   TP per leg  = leg price +/- tpAtrMult * ATR
//   SL per leg  = leg price -/+ slAtrMult * ATR  (optional, 0 = off)
//
// Recenter (cancel unfilled + re-lay around new base) when, on the ATR TF:
//   - |close - base| / ATR > recenterMult        (deviation)
//   - the trend filter that allowed the lay is now violated (trend flip)
//   - idleBars ATR-TF bars passed with no filled leg (idle)
// A grid closes itself when every leg of the current base is resolved.
// The daily recenter budget (maxRecenters) also caps FRESH lays on a closed
// grid, so a close->re-lay whipsaw cannot bypass it; when the budget is
// exhausted for the UTC day the grid stays closed with no orders until it
// resets.
// ---------------------------------------------------------------------------

export const GRID_SOURCE = 'cuanterus_grid_atr';

const TF_MS = {
  '1m': 60e3,
  '3m': 180e3,
  '5m': 300e3,
  '15m': 900e3,
  '30m': 1800e3,
  '1h': 3600e3,
  '2h': 7200e3,
  '4h': 14400e3,
  '6h': 21600e3,
  '12h': 43200e3,
  '1d': 86400e3,
};

export function tfToMs(tf) {
  return TF_MS[String(tf || '').toLowerCase()] || TF_MS['4h'];
}

/** Wilder RMA of true ranges over raw OHLCV rows. Returns null if not enough data. */
export function atrWilder(ohlc, period) {
  if (!Array.isArray(ohlc) || ohlc.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < ohlc.length; i++) {
    const hi = ohlc[i][2];
    const lo = ohlc[i][3];
    const cPrev = ohlc[i - 1][4];
    trs.push(Math.max(hi - lo, Math.abs(hi - cPrev), Math.abs(lo - cPrev)));
  }
  let rma = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) rma = (rma * (period - 1) + trs[i]) / period;
  return rma;
}

/** Classic EMA; null when not enough values. */
export function ema(values, period) {
  if (!Array.isArray(values) || values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

/** Keep grid spacing sane even on degenerate data (0.05% .. 10% of price). */
export function clampSpacingFrac(f) {
  const n = Number(f) || 0;
  return Math.min(0.1, Math.max(0.0005, n));
}

/**
 * Validate + normalize strategy.config for the grid ATR source.
 * Unknown keys are ignored; every numeric value is clamped to a safe range.
 */
export function normalizeGridCfg(cfg = {}) {
  const num = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const tf = String(cfg.atrTf || '').toLowerCase();
  const mode = ['long', 'short', 'neutral'].includes(cfg.gridMode)
    ? cfg.gridMode
    : 'long';
  return {
    symbol: String(cfg.symbol || cfg.tvSymbol || 'BTCUSDT'),
    atrTf: TF_MS[tf] ? tf : '4h',
    atrPeriod: Math.round(Math.min(100, Math.max(5, num(cfg.atrPeriod, 20)))),
    // levels PER SIDE; a neutral grid therefore lays 2 * gridLevels legs
    gridLevels: Math.round(Math.min(8, Math.max(2, num(cfg.gridLevels, 4)))),
    atrMult: Math.min(5, Math.max(0.25, num(cfg.atrMult, 1))),
    mode,
    // trend filter on the ATR TF (0 = off)
    trendEmaFast: Math.round(Math.max(0, num(cfg.trendEmaFast, 0))),
    trendEmaSlow: Math.round(Math.max(0, num(cfg.trendEmaSlow, 0))),
    // |close - base| / ATR above this → recenter
    recenterMult: Math.min(10, Math.max(1, num(cfg.recenterMult, 3))),
    // ATR-TF bars of inactivity (no fill) before an idle recenter
    idleBars: Math.round(Math.min(48, Math.max(1, num(cfg.idleBars, 6)))),
    tpAtrMult: Math.min(3, Math.max(0.5, num(cfg.tpAtrMult, 1))),
    slAtrMult: Math.min(5, Math.max(0, num(cfg.slAtrMult, 0))), // 0 = off
    // per-leg notional cap in USD (0 = auto: total grid budget / levels)
    qtyPerLevelUsd: Math.max(0, num(cfg.qtyPerLevelUsd, 0)),
    // whole-grid notional cap in USD (0 = auto: follower capitalUSD, fallback 5000)
    maxGridNotionalUsd: Math.max(0, num(cfg.maxGridNotionalUsd, 0)),
    // hard stop on re-lays per UTC day so a whipsaw day cannot burn the account
    maxRecenters: Math.round(Math.min(48, Math.max(1, num(cfg.maxRecenters, 12)))),
  };
}

/** Defensive normalization of persisted grid state (StrategyState.json). */
export function normalizeGridState(raw = {}) {
  const levels = Array.isArray(raw.levels)
    ? raw.levels
        .map((l) => ({
          leg: Number(l.leg) || 0,
          side: l.side === 'sell' ? 'sell' : 'buy',
          price: Number(l.price) || 0,
          tpPrice: Number(l.tpPrice) || 0,
          slPrice: Number(l.slPrice) || 0,
          status: [
            'pending',
            'filled',
            'tp_filled',
            'sl_filled',
            'canceled',
            'dead',
          ].includes(l.status)
            ? l.status
            : 'pending',
        }))
        .filter((l) => l.leg > 0 && l.price > 0)
    : [];
  const openOrders =
    raw.openOrders && typeof raw.openOrders === 'object' && !Array.isArray(raw.openOrders)
      ? raw.openOrders
      : {};
  return {
    active: !!raw.active,
    mode: ['long', 'short', 'neutral'].includes(raw.mode) ? raw.mode : 'long',
    base: Number(raw.base) || 0,
    baseTs: Number(raw.baseTs) || 0,
    atr: Number(raw.atr) || 0,
    atrFrac: Number(raw.atrFrac) || 0,
    tpFrac: Number(raw.tpFrac) || 0,
    slFrac: Number(raw.slFrac) || 0,
    laidBarTs: Number(raw.laidBarTs) || 0,
    lastBarTs: Number(raw.lastBarTs) || 0,
    recenters: Number(raw.recenters) || 0,
    recentersDay: Number(raw.recentersDay) || 0,
    recentersDayKey: String(raw.recentersDayKey || ''),
    levels,
    // { <followerId>: { <leg>: <venueOrderId> } } — pending entries only
    openOrders,
  };
}

function trendAllowsLay(mode, cfg, ctx) {
  if (!ctx.emaSlow) return true; // no filter configured
  const { close } = ctx;
  if (mode === 'long') return close >= ctx.emaSlow;
  if (mode === 'short') return close <= ctx.emaSlow;
  // neutral: only lay inside a range — price within 2 ATR of the trend EMA
  return Math.abs(close - ctx.emaSlow) <= 2 * ctx.atr;
}

function trendViolated(mode, cfg, ctx) {
  if (!ctx.emaSlow) return false;
  const { close } = ctx;
  if (mode === 'long') return close < ctx.emaSlow;
  if (mode === 'short') return close > ctx.emaSlow;
  return false; // neutral grids recenter on deviation/idle only
}

export function buildLevels(cfg, base, atr, close) {
  const spacing = clampSpacingFrac((cfg.atrMult * atr) / close);
  const tpFrac = clampSpacingFrac((cfg.tpAtrMult * atr) / close);
  const slFrac =
    cfg.slAtrMult > 0 ? clampSpacingFrac((cfg.slAtrMult * atr) / close) : 0;
  const sides = cfg.mode === 'long' ? ['buy'] : cfg.mode === 'short' ? ['sell'] : ['buy', 'sell'];
  const levels = [];
  let leg = 0;
  for (const side of sides) {
    for (let k = 1; k <= cfg.gridLevels; k++) {
      leg += 1;
      const dir = side === 'buy' ? -1 : 1; // buys below base, sells above
      const price = base * (1 + dir * k * spacing);
      if (!(price > 0)) continue;
      levels.push({
        leg,
        side,
        price,
        tpPrice: side === 'buy' ? price * (1 + tpFrac) : price * (1 - tpFrac),
        slPrice: slFrac > 0 ? (side === 'buy' ? price * (1 - slFrac) : price * (1 + slFrac)) : 0,
        status: 'pending',
      });
    }
  }
  // absolute cap: 2 sides * 8 levels
  return levels.slice(0, 16);
}

/**
 * Pure grid decision.
 *
 * @param {object} state  previous venue grid state (any shape; normalized)
 * @param {object} ctx    { barTs, close, atr, emaFast?, emaSlow? }
 * @param {object} cfg    normalized config from normalizeGridCfg()
 * @returns {{ state: object, lay: object[]|null, events: object[] }}
 *   lay is non-null only when a NEW ladder must be routed this tick
 *   (fresh lay or recenter); events carry lay/recenter/close/skip info.
 */
export function gridStep(state, ctx, cfg) {
  const s = normalizeGridState(state);
  const events = [];
  s.lastBarTs = Math.max(s.lastBarTs, Number(ctx.barTs) || 0);

  const atrFrac = ctx.atr / ctx.close;
  if (!(atrFrac > 0) || atrFrac > 0.15) {
    // degenerate/zero ATR — do nothing rather than lay a garbage ladder
    events.push({ type: 'skip', reason: 'atr_degenerate' });
    return { state: s, lay: null, events };
  }
  s.atr = ctx.atr;
  s.atrFrac = clampSpacingFrac(atrFrac);
  s.tpFrac = clampSpacingFrac((cfg.tpAtrMult * ctx.atr) / ctx.close);
  s.slFrac =
    cfg.slAtrMult > 0
      ? clampSpacingFrac((cfg.slAtrMult * ctx.atr) / ctx.close)
      : 0;

  // daily recenter budget (UTC day)
  const dayKey = new Date().toISOString().slice(0, 10);
  if (s.recentersDayKey !== dayKey) {
    s.recentersDayKey = dayKey;
    s.recentersDay = 0;
  }

  const layNow = (reason) => {
    const levels = buildLevels(cfg, ctx.close, ctx.atr, ctx.close);
    s.active = true;
    s.mode = cfg.mode;
    s.base = ctx.close;
    s.baseTs = Number(ctx.baseTs) || Number(ctx.barTs) || 0;
    s.laidBarTs = Number(ctx.barTs) || 0;
    s.levels = levels;
    s.openOrders = {};
    events.push({
      type: reason === 'fresh' ? 'lay' : 'recenter',
      reason: reason === 'fresh' ? null : reason,
      base: s.base,
      atr: s.atr,
      atrFrac: s.atrFrac,
      levels: levels.length,
      recenters: s.recenters,
    });
  };

  if (!s.active) {
    // only open on a NEW ATR-TF bar (never re-fire mid-bar)
    const newBar = Number(ctx.barTs) > s.laidBarTs;
    if (newBar && trendAllowsLay(cfg.mode, cfg, ctx)) {
      // Fresh lays count against the same daily budget as recenters: a
      // whipsaw day that closes + re-lays all day is exactly what
      // maxRecenters must cap, otherwise close→re-lay bypasses it.
      if (s.recentersDay >= cfg.maxRecenters) {
        events.push({ type: 'skip', reason: 'max_recenters', want: 'fresh' });
        return { state: s, lay: null, events };
      }
      s.recenters += 1;
      s.recentersDay += 1;
      layNow('fresh');
    } else if (newBar && !trendAllowsLay(cfg.mode, cfg, ctx)) {
      events.push({ type: 'skip', reason: 'trend_filter' });
    }
    return { state: s, lay: s.active ? s.levels : null, events };
  }

  // ---- active grid management ----
  const openLegs = s.levels.filter((l) => l.status === 'pending' || l.status === 'filled');
  if (openLegs.length === 0) {
    s.active = false;
    s.levels = [];
    s.openOrders = {};
    events.push({ type: 'close', reason: 'all_legs_resolved', base: s.base });
    return { state: s, lay: null, events };
  }

  const deviation = Math.abs(ctx.close - s.base) / ctx.atr;
  const idleMs = Number(ctx.barTs) - s.laidBarTs;
  let reason = null;
  if (deviation > cfg.recenterMult) reason = 'deviation';
  else if (cfg.trendEmaSlow > 0 && trendViolated(cfg.mode, cfg, ctx)) reason = 'trend_flip';
  else if (idleMs >= cfg.idleBars * tfToMs(cfg.atrTf) && !s.levels.some((l) => l.status === 'filled'))
    reason = 'idle';

  if (reason) {
    if (s.recentersDay >= cfg.maxRecenters) {
      events.push({ type: 'skip', reason: 'max_recenters', want: reason });
      return { state: s, lay: null, events };
    }
    s.recenters += 1;
    s.recentersDay += 1;
    layNow(reason);
    return { state: s, lay: s.levels, events };
  }

  return { state: s, lay: null, events };
}

/**
 * Derive a leg's status from Order docs (single source of truth).
 *
 * @param {object} legDocs { entryDocs: [], tpDocs: [], slDocs: [] }
 *   entry/tp/sl docs as returned by Order.find(...) for one leg.
 * @returns {'pending'|'filled'|'tp_filled'|'sl_filled'|'canceled'|'dead'}
 *
 * Note the platform's own vocabulary (see watchTpFillAndFinalize): a filled
 * TP sets the TP order to 'closed' and closes the entry order; a canceled SL
 * carries status 'canceled' with note 'tp-closed'.
 */
export function resolveLegStatus(legDocs) {
  const entry = legDocs.entryDocs || [];
  const tp = legDocs.tpDocs || [];
  const sl = legDocs.slDocs || [];
  const isClosed = (d) => {
    const st = String(d.status || '').toLowerCase();
    return st === 'closed' || st === 'filled';
  };
  if (sl.some((d) => isClosed(d))) return 'sl_filled';
  if (tp.some((d) => isClosed(d))) return 'tp_filled';
  if (entry.some((d) => isClosed(d))) return 'filled';
  const allCanceled =
    entry.length > 0 && entry.every((d) => String(d.status || '').toLowerCase() === 'canceled');
  if (allCanceled) return 'canceled';
  const dead =
    entry.length > 0 && entry.every((d) => ['expired', 'rejected', 'dead'].includes(String(d.status || '').toLowerCase()));
  if (dead) return 'dead';
  return 'pending';
}

export default {
  GRID_SOURCE,
  tfToMs,
  atrWilder,
  ema,
  clampSpacingFrac,
  normalizeGridCfg,
  normalizeGridState,
  gridStep,
  resolveLegStatus,
};
