// Read-only, follower-safe view of the persisted ATR grid state.
// Input: StrategyState.json (Mixed), strategy.config, latest recorded price.
// Output: what the ladder looks like — geometry + leg statuses. NEVER includes
// openOrders (keyed by followerId) or any account data.
import { normalizeGridCfg, normalizeGridState } from '../sources/gridAtr.js';

export function pickGridVenue(stateJson = {}) {
  const venues = (stateJson && stateJson.venues) || {};
  let live = null;
  let preview = null;
  for (const [v, s] of Object.entries(venues)) {
    const g = s && s.grid;
    if (g && (g.active || (Array.isArray(g.levels) && g.levels.length))) live = live || v;
    if (s && s.gridPreview) preview = preview || v;
  }
  if (live) return { venue: live, kind: 'live' };
  if (preview) return { venue: preview, kind: 'preview' };
  return null;
}

export function buildGridStateView({ stateJson, strategyConfig, lastPrice = null, heartbeatAt = null }) {
  const pick = pickGridVenue(stateJson);
  if (!pick) return null;
  const src = stateJson.venues[pick.venue];
  const grid = normalizeGridState(pick.kind === 'live' ? src.grid : src.gridPreview);
  const cfg = normalizeGridCfg(strategyConfig || {});
  return {
    venue: pick.venue,
    mode: pick.kind,                    // 'live' | 'preview' (dry run)
    gridMode: grid.mode,                // long | short | neutral
    active: grid.active,
    base: grid.base,
    atr: grid.atr,
    atrFrac: grid.atrFrac,
    tpFrac: grid.tpFrac,
    slFrac: grid.slFrac,
    atrTf: cfg.atrTf,
    maxRecenters: cfg.maxRecenters,
    recentersDay: grid.recentersDay,
    laidBarTs: grid.laidBarTs,
    lastBarTs: grid.lastBarTs,
    lastPrice,
    heartbeatAt,
    levels: grid.levels.map((l) => ({
      leg: l.leg, side: l.side, price: l.price,
      tpPrice: l.tpPrice, slPrice: l.slPrice, status: l.status,
    })),
  };
}