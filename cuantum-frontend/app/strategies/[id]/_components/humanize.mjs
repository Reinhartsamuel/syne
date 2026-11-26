// Plain-language translation of one engine signal row (pure, tested by humanize.test.mjs).
const REASONS = {
  deviation: 'price moved too far from the grid center',
  trend_flip: 'the trend filter flipped against the grid',
  idle: 'no leg filled for several candles',
  max_recenters: 'the daily re-lay budget is used up — waits until the next UTC day',
  trend_filter: 'the trend filter blocked a new grid',
  atr_degenerate: 'ATR looked degenerate — the engine waited instead of laying',
};

function fmtPrice(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return null;
  return n.toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) >= 1000 ? 1 : Math.abs(n) >= 1 ? 2 : 6 });
}
function fmtPct(frac) {
  const n = Number(frac);
  return Number.isFinite(n) ? `${(n * 100).toFixed(2)}%` : null;
}

export function humanizeSignal(row) {
  if (!row) return '';
  const m = row.meta || {};
  if (m.heartbeat) return 'Engine is running — checked the market, nothing to do (dry run, no orders)';
  const price = fmtPrice(row.price);
  switch (row.type) {
    case 'lay': {
      const parts = [`${m.levels ?? '?'} limit orders placed around base ${price ?? '—'}`];
      const sp = fmtPct(m.atrFrac);
      if (sp) parts.push(`spacing ${sp} of price (1 ATR step)`);
      parts.push('they only fill if price reaches them');
      return parts.join(' — ');
    }
    case 'recenter':
      return `Grid re-laid around ${price ?? '—'} — ${REASONS[m.reason] || m.reason || 'conditions changed'}`;
    case 'close':
      return 'All legs resolved — the grid is flat again (no open positions)';
    case 'entry':
      return `${String(row.side || '').toUpperCase()} limit order placed at ${price ?? '—'}${row.qty ? ` (qty ${row.qty})` : ''}`;
    case 'tp':
      return 'Take-profit order armed for a filled leg';
    case 'sl':
      return 'Stop-loss order armed for a filled leg';
    case 'cancel':
      return 'Open orders cancelled';
    case 'skip':
      return `Skipped laying — ${REASONS[m.reason] || m.reason || 'conditions not met'}`;
    default:
      return row.detail || 'Engine event';
  }
}