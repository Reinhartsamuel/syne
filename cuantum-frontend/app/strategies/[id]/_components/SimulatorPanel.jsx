"use client";

import { useEffect, useState, useMemo } from "react";
import { apiGet, apiPost } from "../../../../lib/api";
import GridLadder from "./GridLadder";

export default function SimulatorPanel({ strategyId }) {
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(false);
  const [params, setParams] = useState({
    atrMult: 1,
    gridLevels: 4,
    tpAtrMult: 1,
    slAtrMult: 0,
    gridMode: "long",
  });
  const [baseParams, setBaseParams] = useState(null);

  // Load base grid state to get current params and base/atr
  useEffect(() => {
    if (!strategyId) return;
    apiGet(`/api/strategy/${strategyId}/grid-state`)
      .then((res) => {
        if (res.data) {
          setView(res.data);
          // Initialize simulator params from current grid state
          setParams({
            atrMult: res.data.atrFrac ? Math.round((res.data.atrFrac * res.data.base) / res.data.atr * 100) / 100 || 1 : 1,
            gridLevels: res.data.levels.length / (res.data.gridMode === "neutral" ? 2 : 1) || 4,
            tpAtrMult: res.data.tpFrac ? Math.round((res.data.tpFrac * res.data.base) / res.data.atr * 100) / 100 || 1 : 1,
            slAtrMult: res.data.slFrac ? Math.round((res.data.slFrac * res.data.base) / res.data.atr * 100) / 100 || 0 : 0,
            gridMode: res.data.gridMode || "long",
          });
        }
      })
      .catch(() => {});
  }, [strategyId]);

  const debouncedSimulate = useMemo(
    () => {
      let timeout;
      return (newParams) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => {
          runSimulation(newParams);
        }, 300);
      };
    },
    [strategyId]
  );

  const runSimulation = async (newParams) => {
    if (!strategyId) return;
    setLoading(true);
    try {
      const res = await apiPost(`/api/strategy/${strategyId}/grid-simulate`, newParams);
      if (res.data) {
        // Convert simulation result to GridLadder-compatible view format
        const simView = {
          venue: "sim",
          mode: "preview",
          gridMode: res.data.cfg.gridMode,
          active: true,
          base: view?.base || 0,
          atr: view?.atr || 0,
          atrFrac: res.data.spacingFrac,
          tpFrac: res.data.cfg.tpAtrMult * res.data.spacingFrac,
          slFrac: res.data.cfg.slAtrMult * res.data.spacingFrac,
          atrTf: view?.atrTf || "4h",
          maxRecenters: view?.maxRecenters || 12,
          recentersDay: 0,
          laidBarTs: 0,
          lastBarTs: 0,
          lastPrice: view?.lastPrice || 0,
          heartbeatAt: null,
          levels: res.data.levels,
        };
        setView(simView);
      }
    } catch (e) {
      console.error("Simulation failed:", e);
    } finally {
      setLoading(false);
    }
  };

  const handleParamChange = (key, value) => {
    const numValue = typeof value === "number" ? value : Number(value);
    const newParams = { ...params, [key]: numValue };
    setParams(newParams);
    debouncedSimulate(newParams);
  };

  if (!view || !view.levels?.length) {
    return (
      <details className="mt-6">
        <summary className="flex items-center gap-2 cursor-pointer text-sm font-medium text-gray-300 hover:text-white select-none">
          <span className="text-[11px] transform transition group-open:rotate-90">▸</span>
          Try different settings (preview only — nothing is traded)
        </summary>
        <div className="mt-3 p-4 text-sm text-gray-500 text-center">
          No grid laid yet — cannot simulate.
        </div>
      </details>
    );
  }

  return (
    <details className="mt-6">
      <summary className="flex items-center gap-2 cursor-pointer text-sm font-medium text-gray-300 hover:text-white select-none">
        <span className="text-[11px] transform transition group-open:rotate-90">▸</span>
        Try different settings (preview only — nothing is traded)
      </summary>
      <div className="mt-4 space-y-4 p-4 bg-[#15211A] border border-[#1f2b26] rounded-xl">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* atrMult */}
          <div>
            <label className="block text-xs text-gray-400 mb-1">ATR Multiplier (spacing)</label>
            <input
              type="range"
              min="0.25"
              max="5"
              step="0.25"
              value={params.atrMult}
              onChange={(e) => handleParamChange("atrMult", Number(e.target.value))}
              className="w-full accent-[#B6F26F]"
            />
            <div className="text-xs font-mono text-[#B6F26F] text-right">{params.atrMult.toFixed(2)}×</div>
          </div>

          {/* gridLevels */}
          <div>
            <label className="block text-xs text-gray-400 mb-1">Grid Levels (per side)</label>
            <input
              type="range"
              min="2"
              max="8"
              step="1"
              value={params.gridLevels}
              onChange={(e) => handleParamChange("gridLevels", Number(e.target.value))}
              className="w-full accent-[#B6F26F]"
            />
            <div className="text-xs font-mono text-[#B6F26F] text-right">{params.gridLevels}</div>
          </div>

          {/* tpAtrMult */}
          <div>
            <label className="block text-xs text-gray-400 mb-1">TP (ATR mult)</label>
            <input
              type="range"
              min="0.5"
              max="3"
              step="0.25"
              value={params.tpAtrMult}
              onChange={(e) => handleParamChange("tpAtrMult", Number(e.target.value))}
              className="w-full accent-emerald-400"
            />
            <div className="text-xs font-mono text-emerald-400 text-right">{params.tpAtrMult.toFixed(2)}×</div>
          </div>

          {/* slAtrMult */}
          <div>
            <label className="block text-xs text-gray-400 mb-1">SL (ATR mult, 0=off)</label>
            <input
              type="range"
              min="0"
              max="5"
              step="0.25"
              value={params.slAtrMult}
              onChange={(e) => handleParamChange("slAtrMult", Number(e.target.value))}
              className="w-full accent-red-400"
            />
            <div className="text-xs font-mono text-red-400 text-right">
              {params.slAtrMult === 0 ? "Off" : params.slAtrMult.toFixed(2) + "×"}
            </div>
          </div>

          {/* gridMode */}
          <div>
            <label className="block text-xs text-gray-400 mb-1">Grid Mode</label>
            <select
              value={params.gridMode}
              onChange={(e) => handleParamChange("gridMode", e.target.value)}
              className="w-full p-2 bg-[#1A2922] border border-[#B6F26F] rounded-lg text-white text-xs"
            >
              <option value="long">Long</option>
              <option value="short">Short</option>
              <option value="neutral">Neutral</option>
            </select>
          </div>
        </div>

        {loading && (
          <div className="text-center text-xs text-gray-500 py-2">Simulating…</div>
        )}

        <GridLadder view={view} title="simulated" />
      </div>
    </details>
  );
}