"use client";

// Latest signals table for the strategy detail page.
//
// Reads `GET /api/strategy/:id/signals` — one row per engine decision, written
// by the runner for every strategy source (V2 EMA cross, V3 Pine, ATR grid):
//   mode 'live'        the engine routed the signal to followers
//   mode 'signal-only' the engine decided on a new bar but no live follower
//                      executed it (dry-run visibility, no orders placed)
//
// Rows carry no follower/account data, so the endpoint is per-strategy and the
// table is safe to render for any strategy — including one that has never
// traded for real.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Activity } from "lucide-react";
import { apiGet } from "../../../lib/api";
import { humanizeSignal } from "./humanize.mjs";

const PAGE_SIZE = 50;
const POLL_MS = 30000;

const TYPE_STYLES = {
  entry: "bg-[#B6F26F]/10 text-[#B6F26F] border-[#B6F26F]/30",
  lay: "bg-sky-500/10 text-sky-300 border-sky-500/30",
  recenter: "bg-amber-500/10 text-amber-300 border-amber-500/30",
  close: "bg-violet-500/10 text-violet-300 border-violet-500/30",
  skip: "bg-gray-500/10 text-gray-400 border-gray-500/30",
  cancel: "bg-gray-500/10 text-gray-400 border-gray-500/30",
  tp: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
  sl: "bg-red-500/10 text-red-300 border-red-500/30",
  signal: "bg-gray-500/10 text-gray-400 border-gray-500/30",
};

function typeStyle(type) {
  return TYPE_STYLES[type] || TYPE_STYLES.signal;
}

function fmtTime(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return { clock: "—", date: "" };
  const iso = d.toISOString();
  return { clock: iso.slice(11, 19), date: iso.slice(0, 10) };
}

function fmtAgo(ts) {
  const ms = Date.now() - new Date(ts).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function fmtNum(v, digits) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return "—";
  const abs = Math.abs(n);
  const max = digits ?? (abs >= 1000 ? 2 : abs >= 1 ? 4 : 8);
  return n.toLocaleString("en-US", { maximumFractionDigits: max });
}

function SideCell({ side }) {
  if (side !== "buy" && side !== "sell") {
    return <span className="text-gray-600">—</span>;
  }
  const buy = side === "buy";
  return (
    <span className={`font-semibold ${buy ? "text-emerald-400" : "text-red-400"}`}>
      {buy ? "BUY" : "SELL"}
    </span>
  );
}

function ModeCell({ mode }) {
  const live = mode === "live";
  return (
    <span
      title={
        live
          ? "Routed to live followers — real orders were placed"
          : "Engine decision recorded with no live follower to execute it (dry run, no orders)"
      }
      className={`px-2 py-0.5 rounded-full border text-[10px] font-medium uppercase tracking-wide whitespace-nowrap ${
        live
          ? "bg-[#B6F26F]/10 text-[#B6F26F] border-[#B6F26F]/30"
          : "bg-white/5 text-gray-400 border-white/10"
      }`}
    >
      {live ? "live" : "signal only"}
    </span>
  );
}

export default function LatestSignalsTable({ strategyId, symbol }) {
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [err, setErr] = useState(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [typeFilter, setTypeFilter] = useState("");
  const [hideHeartbeats, setHideHeartbeats] = useState(false);
  const [fetchedAt, setFetchedAt] = useState(null);
  const alive = useRef(true);

  const load = useCallback(
    async ({ initial = false } = {}) => {
      if (!strategyId) return;
      initial ? setLoading(true) : setRefreshing(true);
      try {
        const qs = new URLSearchParams({ limit: String(limit) });
        if (typeFilter) qs.set("type", typeFilter);
        if (hideHeartbeats) qs.set("heartbeat", "hide");
        const res = await apiGet(`/api/strategy/${strategyId}/signals?${qs}`);
        if (!alive.current) return;
        setRows(Array.isArray(res?.data) ? res.data : []);
        setMeta(res?.meta || null);
        setErr(null);
        setFetchedAt(new Date());
      } catch (e) {
        if (!alive.current) return;
        setErr(e?.message || "Failed to load signals");
      } finally {
        if (!alive.current) return;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [strategyId, limit, typeFilter, hideHeartbeats],
  );

  useEffect(() => {
    alive.current = true;
    load({ initial: true });
    return () => {
      alive.current = false;
    };
  }, [load]);

  // Keep the table fresh without the user having to reload the page.
  useEffect(() => {
    const t = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      load();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const typeOptions = useMemo(() => {
    const present = Array.from(new Set(rows.map((r) => r.type).filter(Boolean)));
    return ["entry", "lay", "recenter", "close", "tp", "sl", "cancel", "skip", "signal"].filter(
      (t) => present.includes(t) || typeFilter === t,
    );
  }, [rows, typeFilter]);

  const total = meta?.total ?? rows.length;

  return (
    <section className="mt-6">
      <div className="flex items-start justify-between gap-4 mb-3">
        <div>
          <h3 className="text-lg font-bold flex items-center gap-2">
            <Activity size={18} className="text-[#B6F26F]" />
            Latest signals
          </h3>
          <p className="text-xs text-gray-500 mt-1">
            {symbol ? `${symbol} · ` : ""}engine decisions, newest first
            {total > 0 ? ` · ${total} recorded` : ""}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {meta?.lastSignalAt && (
            <span
              className="hidden sm:inline-flex items-center gap-1.5 text-[11px] text-gray-500"
              title="Newest engine row for this strategy — a fresh heartbeat means the runner is evaluating it"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#B6F26F] animate-pulse" />
              engine {fmtAgo(meta.lastSignalAt)}
            </span>
          )}
          {fetchedAt && (
            <span className="hidden sm:inline text-[11px] text-gray-500">
              updated {fmtAgo(fetchedAt)}
            </span>
          )}
          <button
            type="button"
            onClick={() => load()}
            disabled={refreshing}
            className="flex items-center gap-2 px-3 py-2 rounded-xl border border-[#1f2b26] bg-[#15211A] text-xs font-medium text-gray-300 hover:border-[#B6F26F]/40 hover:text-white disabled:opacity-50"
          >
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>
      </div>

      {err && (
        <div className="mb-3 px-3 py-2 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-300">
          {err}
        </div>
      )}

      {/* How this strategy works — glossary */}
      <details className="mt-4 mb-3 group">
        <summary className="flex items-center gap-2 cursor-pointer text-sm font-medium text-gray-300 hover:text-white select-none">
          <span className="text-[11px] transform transition group-open:rotate-90">▸</span>
          How this strategy works
        </summary>
        <div className="mt-3 space-y-2 text-xs text-gray-400 leading-relaxed">
          <div><strong className="text-white">Grid / ladder</strong> — instead of one order, the bot places a set of limit orders (\"legs\") above and below the current price.</div>
          <div><strong className="text-white">Leg</strong> — one limit order in the ladder; it fills only when price reaches it.</div>
          <div><strong className="text-white">Lay</strong> — placing a fresh ladder, done only at the close of each 4-hour candle.</div>
          <div><strong className="text-white">ATR</strong> — the market's average movement per candle; it sets the distance between legs (wider ATR → wider spacing).</div>
          <div><strong className="text-white">Recenter</strong> — price drifted ≥3×ATR from the grid center (or the trend flipped, or nothing filled for 6 candles): cancel pending orders, re-lay around the new price. Already-filled legs keep their own TP/SL.</div>
          <div><strong className="text-white">TP / SL per leg</strong> — each filled leg gets its own take-profit limit and (if enabled) stop-loss, sized in ATR.</div>
          <div><strong className="text-white">signal-only vs live</strong> — \"signal only\" rows are the engine's dry-run decisions (no follower money behind them); \"live\" rows routed to real followers.</div>
        </div>
      </details>

      <div className="bg-[#15211A] border border-[#1f2b26] rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left text-gray-300">
            <thead className="bg-[#1A2922] text-xs uppercase tracking-wider text-gray-400">
              <tr>
                <th className="px-2.5 py-3 font-medium whitespace-nowrap">Time (UTC)</th>
                <th className="px-2.5 py-3 font-medium">Type</th>
                <th className="px-2.5 py-3 font-medium">Side</th>
                <th className="px-2.5 py-3 font-medium">Symbol</th>
                <th className="px-2.5 py-3 font-medium">TF</th>
                <th className="px-2.5 py-3 font-medium text-right">Price</th>
                <th className="px-2.5 py-3 font-medium">Mode</th>
                <th className="px-2.5 py-3 font-medium">Detail</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[#1f2b26]">
              {loading && (
                <tr>
                  <td colSpan={8} className="px-3 py-8 text-center text-gray-500">
                    Loading signals…
                  </td>
                </tr>
              )}

              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-3 py-8 text-center">
                    <div className="text-gray-400">No signals recorded for this strategy yet.</div>
                    <div className="text-xs text-gray-600 mt-1 max-w-xl mx-auto">
                      A row is written when the engine acts on a new bar — entry, grid lay/recenter,
                      close or a blocked lay (skip). While the strategy has no live follower the
                      runner also logs a periodic{" "}
                      <span className="text-gray-500">heartbeat</span> so you can see it is running
                      (dry run, no orders). A strategy the runner has not evaluated yet stays empty.
                    </div>
                  </td>
                </tr>
              )}

              {!loading &&
                rows.map((r) => (
                  <tr key={r.id} className="hover:bg-white/[0.02] align-top">
                    <td
                      className="px-2.5 py-2.5 font-mono text-xs whitespace-nowrap text-gray-300"
                      title={r.ts ? new Date(r.ts).toISOString() : ""}
                    >
                      {fmtTime(r.ts).clock}
                      <span className="block text-[10px] text-gray-600">
                        {fmtTime(r.ts).date} · {fmtAgo(r.ts)}
                      </span>
                    </td>
                    <td className="px-2.5 py-2.5">
                      {r.meta?.heartbeat ? (
                        <span
                          title="Liveness row — the engine evaluated the market with no live follower attached (dry run, no orders)"
                          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-sky-500/30 bg-sky-500/10 text-[10px] font-semibold uppercase tracking-wide text-sky-300 whitespace-nowrap"
                        >
                          <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" />
                          heartbeat
                        </span>
                      ) : (
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold uppercase tracking-wide ${typeStyle(
                            r.type,
                          )}`}
                        >
                          {r.type || "signal"}
                        </span>
                      )}
                    </td>
                    <td className="px-2.5 py-2.5 text-xs">
                      {r.meta?.heartbeat ? (
                        <span
                          className="text-gray-600"
                          title="Liveness row — not a buy/sell signal"
                        >
                          —
                        </span>
                      ) : (
                        <SideCell side={r.side} />
                      )}
                    </td>
                    <td className="px-2.5 py-2.5 text-xs whitespace-nowrap">
                      {r.symbol || "—"}
                      <span className="block text-[10px] text-gray-600">
                        {r.venue || "—"}
                        {Number.isFinite(Number(r.qty)) && Number(r.qty) !== 0
                          ? ` · qty ${fmtNum(r.qty)}`
                          : ""}
                      </span>
                    </td>
                    <td className="px-2.5 py-2.5 text-xs text-gray-400">{r.timeframe || "—"}</td>
                    <td className="px-2.5 py-2.5 font-mono text-xs text-right whitespace-nowrap">
                      {fmtNum(r.price)}
                    </td>
                    <td className="px-2.5 py-2.5">
                      <ModeCell mode={r.mode} />
                    </td>
                    <td
                      className="px-2.5 py-2.5 text-xs text-gray-400 leading-snug whitespace-normal"
                      title={r.detail || ""}
                    >
                      {humanizeSignal(r) || "—"}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between gap-3 px-3 py-3 border-t border-[#1f2b26] bg-[#131E18]">
          <div className="flex items-center gap-2">
            <label className="text-[11px] text-gray-500 uppercase tracking-wide">Type</label>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="bg-[#15211A] border border-[#1f2b26] rounded-lg text-xs text-gray-300 px-2 py-1.5"
            >
              <option value="">All</option>
              {typeOptions.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 text-[11px] text-gray-500 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideHeartbeats}
                onChange={(e) => setHideHeartbeats(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#B6F26F]"
              />
              Hide heartbeats
            </label>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[11px] text-gray-500">
              showing {rows.length} of {total}
            </span>
            {rows.length < total && (
              <button
                type="button"
                onClick={() => setLimit((n) => Math.min(200, n + PAGE_SIZE))}
                className="px-3 py-1.5 rounded-lg border border-[#1f2b26] text-xs text-gray-300 hover:border-[#B6F26F]/40 hover:text-white"
              >
                Load more
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
