"use client";

import { useEffect, useState, useRef } from "react";
import { apiGet } from "../../../../lib/api";
import GridLadder from "./GridLadder";

export default function GridStatusCard({ strategyId }) {
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const alive = useRef(true);

  const load = async () => {
    if (!strategyId) return;
    try {
      const res = await apiGet(`/api/strategy/${strategyId}/grid-state`);
      if (!alive.current) return;
      setView(res.data);
      setError(null);
    } catch (e) {
      if (!alive.current) return;
      setError(e?.message || "Failed to load grid state");
    } finally {
      if (!alive.current) return;
      setLoading(false);
    }
  };

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [strategyId]);

  // Keep the card fresh without the user having to reload the page.
  useEffect(() => {
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      load();
    }, 30000);
    return () => clearInterval(t);
  }, [load]);

  if (loading) {
    return (
      <div className="bg-[#15211A] border border-[#1f2b26] rounded-2xl p-6 text-center">
        <div className="text-gray-500">Loading grid state…</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-[#15211A] border border-red-500/30 rounded-2xl p-6 text-center text-red-400">
        {error}
      </div>
    );
  }

  if (!view) {
    return (
      <div className="bg-[#15211A] border border-[#1f2b26] rounded-2xl p-6 text-center">
        <div className="text-sm text-gray-500">
          Engine hasn't evaluated this grid yet.
        </div>
      </div>
    );
  }

  const pendingCount = view.levels.filter((l) => l.status === "pending").length;
  const filledCount = view.levels.filter((l) => l.status === "filled").length;
  const spacingPct = (view.atrFrac * 100).toFixed(2);
  const tpPct = (view.tpFrac * 100).toFixed(2);
  const slPct = view.slFrac > 0 ? `+${(view.slFrac * 100).toFixed(2)}%` : "off";

  return (
    <div className="bg-[#15211A] border border-[#1f2b26] rounded-2xl p-6">
      {/* Headline */}
      <div className="flex items-center gap-3 mb-4 flex-wrap">
        <span className={`px-2 py-1 rounded-full border text-xs font-medium uppercase tracking-wide ${
          view.active
            ? "bg-[#B6F26F]/10 text-[#B6F26F] border-[#B6F26F]/30"
            : "bg-gray-500/10 text-gray-400 border-gray-500/30"
        }`}>
          {view.active ? "grid active" : "grid flat — waiting for next " + (view.atrTf || "ATR") + " close"}
        </span>
        <span className={`px-2 py-1 rounded-full border text-xs font-medium uppercase tracking-wide ${
          view.mode === "live"
            ? "bg-[#B6F26F]/10 text-[#B6F26F] border-[#B6F26F]/30"
            : "bg-white/5 text-gray-400 border-white/10"
        }`}>
          {view.mode === "live" ? "live" : "dry run"}
        </span>
        {view.gridMode && (
          <span className="px-2 py-1 rounded-full border text-xs font-medium uppercase tracking-wide bg-sky-500/10 text-sky-300 border-sky-500/30">
            {view.gridMode}
          </span>
        )}
      </div>

      {/* Stats row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm mb-4">
        <div className="p-3 bg-black/20 rounded-xl">
          <div className="text-xs text-gray-500">Spacing</div>
          <div className="font-mono font-medium text-white" title="atrMult × ATR / price">
            {spacingPct}%
          </div>
        </div>
        <div className="p-3 bg-black/20 rounded-xl">
          <div className="text-xs text-gray-500">TP</div>
          <div className="font-mono font-medium text-emerald-400">
            +{tpPct}%
          </div>
        </div>
        <div className="p-3 bg-black/20 rounded-xl">
          <div className="text-xs text-gray-500">SL</div>
          <div className="font-mono font-medium text-red-400">
            {slPct}
          </div>
        </div>
        <div className="p-3 bg-black/20 rounded-xl">
          <div className="text-xs text-gray-500">Recenter budget</div>
          <div className="font-mono font-medium text-white">
            {view.recentersDay}/{view.maxRecenters} today
          </div>
        </div>
      </div>

      {/* Leg counts */}
      <div className="flex items-center gap-4 text-xs text-gray-400 mb-4">
        <span>Legs: <span className="text-white">{pendingCount}</span> pending · <span className="text-sky-300">{filledCount}</span> filled</span>
        {view.base > 0 && <span>Base: <span className="font-mono text-white">{view.base.toLocaleString()}</span></span>}
        {view.lastPrice > 0 && <span>Price: <span className="font-mono text-white">{view.lastPrice.toLocaleString()}</span></span>}
      </div>

      {/* Ladder */}
      <GridLadder view={view} />
    </div>
  );
}