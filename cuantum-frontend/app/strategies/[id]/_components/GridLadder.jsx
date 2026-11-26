"use client";

// Vertical ladder of the live/pending ATR grid. Pure CSS positioning on a
// linear price axis — no chart library. Data from GET /api/strategy/:id/grid-state.
const STATUS_STYLE = {
  pending:   "bg-gray-500/10 text-gray-300 border-gray-500/30",
  filled:    "bg-sky-500/10 text-sky-300 border-sky-500/30",
  tp_filled: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  sl_filled: "bg-red-500/10 text-red-300 border-red-500/30",
  canceled:  "bg-gray-500/5 text-gray-500 border-gray-500/20",
  dead:      "bg-gray-500/5 text-gray-600 border-gray-500/20",
};

function fmt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0
    ? n.toLocaleString("en-US", { maximumFractionDigits: n >= 1000 ? 1 : n >= 1 ? 2 : 6 })
    : "—";
}

export default function GridLadder({ view, title }) {
  if (!view || !Array.isArray(view.levels) || view.levels.length === 0) {
    return (
      <div className="text-sm text-gray-500 py-6 text-center">
        No grid laid yet — the engine places its ladder at the next {view?.atrTf || "ATR"} candle close,
        once a follower is live or a dry-run decision is recorded.
      </div>
    );
  }
  const prices = view.levels.map((l) => l.price).concat([view.base, view.lastPrice]).filter((p) => p > 0);
  const lo = Math.min(...prices), hi = Math.max(...prices), span = hi - lo || 1;
  const pct = (p) => `${(100 * (hi - p)) / span}%`; // high prices at top
  return (
    <div className="relative h-[340px] select-none" title="Linear price axis — leg spacing is drawn to scale">
      {/* base + last price markers */}
      {view.base > 0 && (
        <div className="absolute left-0 right-0 border-t border-dashed border-[#B6F26F]/60" style={{ top: pct(view.base) }}>
          <span className="absolute right-0 -top-4 text-[10px] text-[#B6F26F]">base {fmt(view.base)}</span>
        </div>
      )}
      {view.lastPrice > 0 && (
        <div className="absolute left-0 right-0 border-t border-white/60" style={{ top: pct(view.lastPrice) }}>
          <span className="absolute left-0 -top-4 text-[10px] text-white">price {fmt(view.lastPrice)}</span>
        </div>
      )}
      {view.levels.map((l) => {
        const buy = l.side === "buy";
        return (
          <div key={l.leg} className="absolute left-0 right-0 flex items-center gap-2 px-2"
               style={{ top: pct(l.price), transform: "translateY(-50%)" }}>
            <span className={`w-16 text-right text-[10px] font-semibold ${buy ? "text-emerald-400" : "text-red-400"}`}>
              {buy ? "BUY" : "SELL"} {l.leg}
            </span>
            <span className={`flex-1 h-px ${buy ? "bg-emerald-400/40" : "bg-red-400/40"}`} />
            <span className="font-mono text-[11px] text-gray-300">{fmt(l.price)}</span>
            <span className={`px-1.5 py-0.5 rounded-full border text-[9px] uppercase ${STATUS_STYLE[l.status] || STATUS_STYLE.pending}`}>
              {l.status}
            </span>
            {l.tpPrice > 0 && <span className="text-[9px] text-emerald-400/80">TP {fmt(l.tpPrice)}</span>}
            {l.slPrice > 0 && <span className="text-[9px] text-red-400/80">SL {fmt(l.slPrice)}</span>}
          </div>
        );
      })}
      {title && (
        <div className="absolute top-2 left-2 px-2 py-0.5 text-[10px] font-medium uppercase bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded">
          {title}
        </div>
      )}
    </div>
  );
}