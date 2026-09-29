// src/services/v2SignalDedupe.js
//
// The legacy V2 engine (src/sources/cuanterusV2.js) is stateless: on every runner
// tick (~every 5s) it recomputes the cross from the last two candles. While a
// candle is still forming the same cross keeps matching, so the same signal was
// routed again and again until the candle rolled — placing duplicate entries on
// the follower accounts.
//
// This module records the last bar that already emitted a trigger, per side, so a
// cross fires at most once per (bar, side). The state is persisted by the runner in
// StrategyState.json.v2, so it also survives a mid-bar restart.
//
// Kept as a pure function so it can be unit tested without mongoose or exchange
// clients.

const SIDE_KEY = { buy: 'buyBarTs', sell: 'sellBarTs' };

/**
 * Defensive reader for the persisted state. Anything non-numeric or missing
 * becomes 0, which can never equal a real bar timestamp, so a corrupted state
 * degrades to "no bar has fired yet" instead of suppressing signals.
 */
export function normalizeV2DedupeState(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const toTs = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  return {
    buyBarTs: toTs(src.buyBarTs),
    sellBarTs: toTs(src.sellBarTs),
  };
}

/**
 * Drop triggers for a (bar, side) pair that already fired.
 *
 * @param {object}   args
 * @param {Array}    args.triggers  triggers as returned by cuanterusRunner()
 * @param {number}   args.barTs     open time (ms) of the bar being evaluated
 * @param {object}   args.state     previously persisted state (may be undefined)
 * @returns {{triggers: Array, state: object, skipped: Array}}
 */
export function filterTriggersPerBar({ triggers, barTs, state }) {
  const prev = normalizeV2DedupeState(state);
  const next = { ...prev };
  const list = Array.isArray(triggers) ? triggers : [];
  const ts = Number(barTs);

  // Fail open: with no usable bar timestamp the bars cannot be told apart, so keep
  // today's behaviour rather than risk silently dropping every signal.
  if (!Number.isFinite(ts) || ts <= 0) {
    return { triggers: list, state: next, skipped: [] };
  }

  const out = [];
  const skipped = [];

  for (const trig of list) {
    const side = String(trig?.side || '').toLowerCase();
    const key = SIDE_KEY[side];

    // Unknown/absent side: not ours to judge, pass it through untouched.
    if (!key) {
      out.push(trig);
      continue;
    }

    if (prev[key] === ts) {
      skipped.push(trig);
      continue;
    }

    next[key] = ts;
    out.push(trig);
  }

  return { triggers: out, state: next, skipped };
}