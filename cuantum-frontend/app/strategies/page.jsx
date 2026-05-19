"use client";

import { useEffect, useState } from "react";
import { apiGet } from "../lib/api";
import Link from "next/link";
import { Lock } from "lucide-react";
import { FullPageLoader, Spinner } from "../../src/components/ui/Loader";

function normalizeStrategyBaseName(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .replace(/\s+(M|H|D|W)\d+$/i, "")
    .trim()
    .toLowerCase();
}

function strategyFamilyKey(strategyLike) {
  const nameKey = normalizeStrategyBaseName(strategyLike?.name || "");
  const descKey = String(strategyLike?.description || "").trim().toLowerCase();
  return `${nameKey}::${descKey}`;
}

function pickPrimaryStrategy(strategies) {
  if (!Array.isArray(strategies) || strategies.length === 0) return null;
  const ranked = [...strategies].sort((a, b) => {
    const aName = String(a?.name || "").trim();
    const bName = String(b?.name || "").trim();
    if (aName.length !== bName.length) return aName.length - bName.length;
    const aTf = String(a?.timeframe || "").toUpperCase();
    const bTf = String(b?.timeframe || "").toUpperCase();
    if (aTf === "4H" && bTf !== "4H") return -1;
    if (bTf === "4H" && aTf !== "4H") return 1;
    return 0;
  });
  return ranked[0];
}

export default function StrategiesPage() {
  const [user, setUser] = useState(null);
  const [loadingUser, setLoadingUser] = useState(true);
  const [data, setData] = useState([]);
  const [dashboards, setDashboards] = useState({});
  const [loadingData, setLoadingData] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    apiGet("/api/me")
      .then((res) => {
        if (res.ok) setUser(res.user);
      })
      .catch((e) => console.error("Failed to load user", e))
      .finally(() => setLoadingUser(false));
  }, []);

  useEffect(() => {
    if (
      user &&
      (user.subscriptionPlan === "basic" || user.subscriptionPlan === "pro")
    ) {
      setLoadingData(true);
      loadStrategies()
        .then(({ items, dashes, error }) => {
          if (error) setErr(error);
          else {
            setData(items);
            setDashboards(dashes);
          }
        })
        .finally(() => setLoadingData(false));
    }
  }, [user]);

  async function loadStrategies() {
    try {
      const json = await apiGet("/api/strategies/catalog");
      let items = Array.isArray(json) ? json : [];

      // Merge same strategy family across timeframe variants
      if (items.length > 0) {
        const grouped = new Map();
        items.forEach((s) => {
          const key = strategyFamilyKey(s);
          if (!grouped.has(key)) grouped.set(key, []);
          grouped.get(key).push(s);
        });
        items = Array.from(grouped.values())
          .map((group) => {
            const primary = pickPrimaryStrategy(group);
            if (!primary) return null;
            const timeframeSet = [
              ...new Set(
                group
                  .map((x) => String(x?.timeframe || "").trim().toUpperCase())
                  .filter(Boolean),
              ),
            ];
            return {
              ...primary,
              name:
                String(primary.name || "")
                  .replace(/\s+/g, " ")
                  .replace(/\s+(M|H|D|W)\d+$/i, "")
                  .trim() || "Untitled Strategy",
              timeframeLabel:
                timeframeSet.length > 0 ? timeframeSet.join(" / ") : "—",
            };
          })
          .filter(Boolean);
      }

      // Fetch dashboards
      const dashes = {};
      await Promise.all(
        items.map(async (s) => {
          if (!s?._id) return;
          try {
            const res = await apiGet(`/api/strategy/${s._id}/dashboard`);
            if (res.ok) dashes[s._id] = res.data;
          } catch {}
        })
      );

      return { items, dashes, error: null };
    } catch (e) {
      return { items: [], dashes: {}, error: e.message };
    }
  }

  if (loadingUser) {
    return (
      <div className="bg-strategy min-h-content flex items-center justify-center">
        <FullPageLoader text="Checking subscription..." />
      </div>
    );
  }

  const isSubscribed =
    user &&
    (user.subscriptionPlan === "basic" || user.subscriptionPlan === "pro");

  if (!isSubscribed) {
    return (
      <div className="bg-strategy min-h-content flex flex-col items-center justify-center p-4 text-center">
        <div className="max-w-md w-full bg-[#15211A] border border-[#1f2b26] rounded-2xl p-8 flex flex-col items-center gap-6">
          <div className="w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center text-red-400">
            <Lock size={32} />
          </div>
          
          <div>
            <h1 className="text-2xl font-bold text-white mb-2">Access Restricted</h1>
            <p className="text-gray-400">
              Strategy details are exclusive to subscribed members.
              Please upgrade your plan to access premium strategies and automation.
            </p>
          </div>

          <Link
            href="/dashboard/pricing"
            className="w-full py-3 rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] text-black font-bold text-lg hover:opacity-90 transition text-center"
          >
            View Pricing Plans
          </Link>
          
          <div className="text-sm text-gray-500">
            Already have a plan? <Link href="/login" className="text-[#B6F26F] hover:underline">Log in</Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-strategy min-h-content">
      <div className="container px-4 py-6 md:py-10 mx-auto">
        <div className="w-full mx-auto lg:w-3/4">
          <div className="mb-6 md:mb-8 text-3xl md:text-5xl font-semibold text-center text-white">
            Strategies
          </div>

          {err && (
            <div className="p-4 text-red-800 bg-red-100 border border-red-300 rounded-lg mb-8">
              Failed loading catalog — {err}
            </div>
          )}

          {loadingData && (
             <div className="p-10 flex justify-center">
                 <Spinner size="lg" />
             </div>
          )}

          {!loadingData && data.length === 0 && !err && (
            <div className="p-4 bg-blue-100 border border-blue-300 rounded-lg">
              No public strategies yet.
            </div>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            {data.map((s) => {
              const dash = dashboards[s._id];

              return (
                <div
                  key={s._id}
                  className="flex flex-col gap-3 p-8 text-white border bg-[#15211A]/40 border-[#E7F26F]/70 rounded-4xl"
                >
                  <div className="text-2xl font-semibold">
                    {s.name || "Untitled Strategy"}
                  </div>

                  <div className="text-sm opacity-80">
                    {s.marketType || "—"} · {s.timeframeLabel || s.timeframe || "—"}
                  </div>

                  <hr className="my-2 border-white/30" />

                  <p className="text-sm opacity-90">
                    {s.description || "—"}
                  </p>

                  {/* ---------------- DASHBOARD METRICS ---------------- */}
                  <div className="grid grid-cols-2 gap-3 mt-3 text-sm">
                    <Metric
                      label="ROI"
                      value={
                        typeof dash?.roi === "number"
                          ? `${dash.roi.toFixed(2)}%`
                          : "—"
                      }
                    />

                    <Metric
                      label="Win Rate"
                      value={
                        typeof dash?.winRate === "number"
                          ? `${dash.winRate.toFixed(2)}%`
                          : "—"
                      }
                    />

                    <Metric
                      label="Total Trades"
                      value={
                        typeof dash?.totalTrades === "number"
                          ? dash.totalTrades
                          : "—"
                      }
                    />

                    <Metric
                      label="Wins"
                      value={
                        typeof dash?.wins === "number"
                          ? dash.wins
                          : "—"
                      }
                    />

                    <Metric
                      label="Total PnL"
                      value={
                        typeof dash?.totalPnl === "number"
                          ? `$${dash.totalPnl.toFixed(2)}`
                          : "—"
                      }
                    />

                    <Metric
                      label="Value Following"
                      value={
                        typeof dash?.totalValueFollowing === "number"
                          ? `$${dash.totalValueFollowing.toLocaleString()}`
                          : "—"
                      }
                    />
                  </div>

                  <Link
                    href={`/bots/new?strategyId=${s._id}`}
                    className="mt-4 btn-primary small w-fit text-center px-6 py-2 rounded-full bg-[#B6F26F] text-black font-semibold hover:opacity-90"
                  >
                    Details
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function Metric({ label, value }) {
  return (
    <div className="flex flex-col p-3 bg-black/20 rounded-xl">
      <span className="text-xs opacity-70">{label}</span>
      <span className="font-mono font-medium">{value}</span>
    </div>
  );
}
