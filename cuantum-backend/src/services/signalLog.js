// src/services/signalLog.js
// ---------------------------------------------------------------------------
// Signal log: one persisted row per engine signal, powering the "Latest
// signals" table on the strategy detail page.
//
// Why it exists: the runner used to compute triggers and log them to the
// console only. Every broker-facing record (`TradeEvent`) is written from the
// order path, so a strategy with no live follower produced a completely empty
// history — nothing to show in the UI and no way to eyeball what an engine
// decided before it is given real money. This module records the decision
// itself, labelled with `mode`:
//
//   - 'live'        the engine routed orders to followers for this signal
//   - 'signal-only' the engine decided but no live follower was there to
//                   execute it (dry-run visibility, no orders placed)
//
// The write path is best-effort: a logging failure must never break the
// runner loop. Rows never carry follower ids, credentials or account data —
// `GET /api/strategy/:id/signals` is a per-strategy (not per-user) read.
// ---------------------------------------------------------------------------

import { Signal, Follower } from '../models.js';

const MAX_DETAIL_LENGTH = 200;
const MAX_ROWS_PER_CALL = 32;

// Liveness cadence: while a strategy has NO live follower its engine still
// records a heartbeat row this often, so the strategy detail page always has a
// fresh "latest signal" and users can verify the engine is running (dry run —
// nothing is routed). Env-tunable, floored at 10s.
export const SIGNAL_HEARTBEAT_MS = Math.max(
  10_000,
  Number(process.env.SIGNAL_HEARTBEAT_MS || 60_000) || 60_000,
);

// How long a liveness heartbeat row is kept before the Signal TTL index
// removes it (7 days by default). Only heartbeat rows carry
// `heartbeatExpireAt`, so real signal rows are never expired. Env-tunable.
export const SIGNAL_HEARTBEAT_RETENTION_MS = Math.max(
  60_000,
  Number(
    process.env.SIGNAL_HEARTBEAT_RETENTION_MS || 7 * 24 * 60 * 60 * 1000,
  ) || 7 * 24 * 60 * 60 * 1000,
);

const SIGNAL_TYPES = new Set([
  'entry',
  'lay',
  'recenter',
  'close',
  'skip',
  'cancel',
  'tp',
  'sl',
  'signal',
]);

/** Types that are worth a row even though nothing was routed. */
const REPORTED_SKIP_REASONS = new Set(['max_recenters', 'trend_filter']);

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function toStr(v, maxLength = 60) {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s ? s.slice(0, maxLength) : undefined;
}

export function normalizeSide(side) {
  const s = String(side || '').toLowerCase();
  if (s === 'buy' || s === 'long') return 'buy';
  if (s === 'sell' || s === 'short') return 'sell';
  return undefined;
}

/** 62605.8 -> '62,605.8'; keeps small alt prices readable. */
export function fmtPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return '—';
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 1 : abs >= 1 ? 2 : 6;
  return n.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  });
}

export function fmtPct(frac, digits = 3) {
  const n = Number(frac);
  if (!Number.isFinite(n)) return '—';
  return `${(n * 100).toFixed(digits)}%`;
}

function isoFromMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n).toISOString();
}

/**
 * Validate + shape one row for persistence. Returns null for unusable input
 * so a malformed event can never write a half-empty document.
 */
export function buildSignalRow(strategy, row) {
  if (!strategy || !row) return null;
  const type = SIGNAL_TYPES.has(row.type) ? row.type : 'signal';
  const detail = toStr(row.detail, MAX_DETAIL_LENGTH);
  const price = toNum(row.price);
  if (price === undefined && !detail) return null; // nothing worth showing
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
  const doc = {
    strategy,
    source: toStr(row.source, 40),
    type,
    side: normalizeSide(row.side),
    symbol: toStr(row.symbol, 32),
    timeframe: toStr(row.timeframe, 8),
    venue: toStr(row.venue, 16),
    price,
    qty: toNum(row.qty),
    barTs: toNum(row.barTs),
    mode: row.mode === 'live' ? 'live' : 'signal-only',
    detail,
    meta,
  };
  // Liveness heartbeats are retained only briefly: the TTL index on
  // `heartbeatExpireAt` removes them, while real signal rows (field unset)
  // are never expired.
  if (meta.heartbeat) {
    doc.heartbeatExpireAt = new Date(Date.now() + SIGNAL_HEARTBEAT_RETENTION_MS);
  }
  return doc;
}

/**
 * Rows for engine entry triggers (V2 cross / V3 Pine open).
 *
 * @param {Array} triggers [{ side, limitPrice, qty }]
 * @param {object} ctx { price, symbol, timeframe, barTs, label, venue, source }
 */
export function triggerSignalRows(triggers, ctx = {}) {
  const rows = [];
  for (const t of Array.isArray(triggers) ? triggers : []) {
    const limitPrice = toNum(t?.limitPrice);
    const price = limitPrice ?? toNum(ctx.price);
    const barTs = toNum(ctx.barTs);
    const parts = [];
    if (ctx.label) parts.push(String(ctx.label));
    parts.push(limitPrice !== undefined ? `limit ${fmtPrice(limitPrice)}` : 'market');
    const bar = isoFromMs(barTs);
    if (bar) parts.push(`bar ${bar}`);
    rows.push({
      source: ctx.source,
      type: 'entry',
      side: normalizeSide(t?.side),
      price,
      qty: toNum(t?.qty),
      symbol: ctx.symbol,
      timeframe: ctx.timeframe,
      venue: ctx.venue,
      barTs,
      detail: parts.join(' · '),
      meta: { limitPrice, barTs, refPrice: toNum(ctx.price) },
    });
  }
  return rows;
}

/**
 * Rows for ATR-grid step events (pure: gridStep() events in, rows out).
 * Skip events are only reported when they actually blocked a lay/recenter.
 */
export function gridEventSignalRows(events, ctx = {}) {
  const gridCfg = ctx.cfg || {};
  const marketCtx = ctx.ctx || {};
  const rows = [];
  const side =
    gridCfg.mode === 'long' ? 'buy' : gridCfg.mode === 'short' ? 'sell' : undefined;
  const base = { source: ctx.source, symbol: ctx.symbol, timeframe: ctx.timeframe, venue: ctx.venue };
  for (const ev of Array.isArray(events) ? events : []) {
    const t = String(ev?.type || '');
    if (t === 'lay' || t === 'recenter') {
      const parts = [
        `${Number(ev.levels) || 0} leg(s)`,
        `base ${fmtPrice(ev.base)}`,
        `ATR ${fmtPct(ev.atrFrac)}`,
      ];
      if (ev.reason) parts.push(`reason ${ev.reason}`);
      rows.push({
        ...base,
        type: t,
        side,
        price: toNum(ev.base),
        barTs: toNum(marketCtx.barTs),
        detail: parts.join(' · '),
        meta: {
          levels: Number(ev.levels) || 0,
          atr: toNum(ev.atr),
          atrFrac: toNum(ev.atrFrac),
          recenters: toNum(ev.recenters),
          reason: toStr(ev.reason, 24) || null,
          barTs: toNum(marketCtx.barTs),
        },
      });
    } else if (t === 'close') {
      rows.push({
        ...base,
        type: 'close',
        price: toNum(ev.base),
        barTs: toNum(marketCtx.barTs),
        detail: `all legs resolved · base ${fmtPrice(ev.base)}`,
        meta: { reason: toStr(ev.reason, 24) || null, base: toNum(ev.base), barTs: toNum(marketCtx.barTs) },
      });
    } else if (t === 'skip' && REPORTED_SKIP_REASONS.has(String(ev.reason))) {
      const want = toStr(ev.want, 24);
      rows.push({
        ...base,
        type: 'skip',
        price: toNum(marketCtx.close),
        barTs: toNum(marketCtx.barTs),
        detail: `no ${want || 'lay'} — ${ev.reason}`,
        meta: { reason: toStr(ev.reason, 24) || null, want: want || null, barTs: toNum(marketCtx.barTs) },
      });
    }
  }
  return rows;
}

/**
 * One liveness row: the engine evaluated the market but no live follower was
 * there to route to. Keeps the "Latest signals" table fresh so the detail page
 * can show the strategy is running even before it is funded (dry run — no
 * orders are ever placed). `meta.heartbeat = true` lets the UI render it apart
 * from a real signal row.
 *
 * A heartbeat is deliberately NON-DIRECTIONAL: it never carries a `side`, so it
 * can never be mistaken for a buy/sell signal. Any `info.side` is ignored.
 *
 * @param {object} info { source, price, symbol, timeframe, venue,
 *   barTs, detail, meta }
 * @returns {object|null} row for recordSignals(), or null without detail
 */
export function heartbeatSignalRow(info = {}) {
  const detail = toStr(info.detail, MAX_DETAIL_LENGTH);
  if (!detail) return null;
  return {
    source: toStr(info.source, 40),
    type: 'signal',
    price: toNum(info.price),
    symbol: toStr(info.symbol, 32),
    timeframe: toStr(info.timeframe, 8),
    venue: toStr(info.venue, 16),
    barTs: toNum(info.barTs),
    detail,
    meta: {
      heartbeat: true,
      ...(info.meta && typeof info.meta === 'object' ? info.meta : {}),
    },
  };
}

/**
 * Throttle gate for `heartbeatSignalRow`. The runner stores the last heartbeat
 * ts per strategy (StrategyState.json.signalHeartbeatAt) so a restart does not
 * re-emit and each live loop does not spam rows.
 *
 * @param {number} prevTs last heartbeat timestamp (ms), 0/undefined if never
 * @param {number} [now]
 */
export function heartbeatDue(prevTs, now = Date.now()) {
  return now - (Number(prevTs) || 0) >= SIGNAL_HEARTBEAT_MS;
}

/** Live (= enabled + live) follower count; 0 on any error. */
export async function liveFollowerCount(strategyId) {
  if (!strategyId) return 0;
  try {
    return await Follower.countDocuments({
      strategy: strategyId,
      enabled: true,
      live: true,
    });
  } catch {
    return 0;
  }
}

/** True when this skip reason was already logged for the same engine bar. */
export async function skipAlreadyRecorded(strategyId, reason, barTs) {
  try {
    const exists = await Signal.exists({
      strategy: strategyId,
      type: 'skip',
      'meta.reason': String(reason),
      barTs: Number(barTs) || 0,
    });
    return !!exists;
  } catch {
    return false;
  }
}

/**
 * Persist rows for one strategy. Never throws: logging must not take the
 * runner loop (or a trade path) down.
 *
 * @returns {Promise<number>} number of rows written
 */
export async function recordSignals(strategy, rows, opts = {}) {
  try {
    const strategyId = strategy?._id || strategy;
    if (!strategyId) return 0;
    const mode = opts.mode === 'live' ? 'live' : 'signal-only';
    const source = opts.source || strategy?.source;
    const built = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const doc = buildSignalRow(strategyId, {
        ...row,
        source: row?.source || source,
        symbol: row?.symbol ?? opts.symbol,
        timeframe: row?.timeframe ?? opts.timeframe,
        venue: row?.venue ?? opts.venue,
        mode,
      });
      if (doc) built.push(doc);
      if (built.length >= MAX_ROWS_PER_CALL) break;
    }
    if (!built.length) return 0;
    const inserted = await Signal.insertMany(built, { ordered: false });
    return Array.isArray(inserted) ? inserted.length : 0;
  } catch (e) {
    console.error(
      `[SignalLog] failed to record signals for strategy ${strategy?.name || strategy?._id || '?'}: ${e.message}`,
    );
    return 0;
  }
}

/**
 * Shape a stored Signal doc for the public per-strategy read endpoint.
 * Drops `payload` (raw webhook body) and anything not needed by the UI.
 */
export function toPublicSignal(doc, index = 0) {
  if (!doc) return null;
  const meta = doc.meta && typeof doc.meta === 'object' ? doc.meta : {};
  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    id: String(doc._id || index),
    ts: doc.createdAt || null,
    type: doc.type || 'signal',
    mode: doc.mode === 'live' ? 'live' : 'signal-only',
    source: doc.source || null,
    side: doc.side || null,
    symbol: doc.symbol || null,
    timeframe: doc.timeframe || null,
    venue: doc.venue || null,
    price: num(doc.price),
    qty: num(doc.qty),
    barTs: num(doc.barTs),
    detail: doc.detail || null,
    // Leg count / reason / ATR etc. — mirrors inside `detail`, kept numeric for
    // UI badges. No follower or account data is ever written here.
    meta,
  };
}

export default {
  buildSignalRow,
  triggerSignalRows,
  gridEventSignalRows,
  heartbeatSignalRow,
  heartbeatDue,
  SIGNAL_HEARTBEAT_MS,
  SIGNAL_HEARTBEAT_RETENTION_MS,
  recordSignals,
  liveFollowerCount,
  skipAlreadyRecorded,
  toPublicSignal,
  normalizeSide,
  fmtPrice,
  fmtPct,
};
