"use client";
import { apiGet, apiPost, apiPatch, apiDelete } from "../lib/api";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FullPageLoader } from "../../src/components/ui/Loader";

// helpers
function robustPair(b) {
  return (
    b.symbol ||
    b.settings?.symbol ||
    b.strategy?.config?.symbol ||
    b.strategy?.symbol ||
    b.market ||
    "-"
  );
}
function prettySymbol(sym) {
  if (!sym) return "-";
  return sym.includes("/")
    ? sym
    : sym.replace("USDT", "/USDT").replace("USD", "/USD");
}
function computeLive(b) {
  return (
    !!b.enabled &&
    (b.strategy?.status === "active" || b.strategy?.running) &&
    (b.exchangeAccount?.enabled ?? true)
  );
}

// Helpers for Mobile Card
function formatNumber(num, decimals = 4) {
  if (!num && num !== 0) return "-";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(num);
}

function Badge({ children, color }) {
  const colors = {
    green: "bg-green-500/10 text-green-400 border-green-500/20",
    red: "bg-red-500/10 text-red-400 border-red-500/20",
    yellow: "bg-yellow-500/10 text-yellow-400 border-yellow-500/20",
    gray: "bg-gray-500/10 text-gray-400 border-gray-500/20",
  };
  return (
    <span
      className={`px-2.5 py-0.5 rounded-full text-xs font-medium border ${
        colors[color] || colors.gray
      }`}
    >
      {children}
    </span>
  );
}

// Mobile Bot Card Component
function MobileBotCard({ b, onToggle, onDelete, router }) {
  const ex = b.exchangeAccount;
  const live = b.live ?? computeLive(b);
  const createdAt = b.createdAt
    ? new Date(b.createdAt).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      }).replace(',', '')
    : "-";

  return (
    <div className="bg-[#15211A] rounded-xl border border-[#1f2b26] p-4 space-y-4">
      {/* Header: Strategy & Status */}
      <div className="flex justify-between items-start">
        <div>
          <h3 className="text-white font-bold text-lg">{b.strategy?.name || b.strategy}</h3>
          <div className="text-xs text-gray-400 mt-1">
            {ex?.label || ex?.venue || "—"} ({ex?.venue}/{ex?.accountType})
          </div>
        </div>
        <Badge color={live ? "green" : "red"}>
          {live ? "LIVE" : "STOPPED"}
        </Badge>
      </div>

      {/* Metrics Grid */}
      <div className="grid grid-cols-2 gap-y-3 gap-x-4 text-sm border-t border-white/5 pt-3">
        <div>
          <div className="text-gray-500 text-xs uppercase tracking-wider">Pair</div>
          <div className="text-white font-mono">{prettySymbol(robustPair(b))}</div>
        </div>
        <div>
          <div className="text-gray-500 text-xs uppercase tracking-wider text-right">Leverage</div>
          <div className="text-white font-mono text-right">{b.leverage ?? "-"}x</div>
        </div>
        <div>
          <div className="text-gray-500 text-xs uppercase tracking-wider">Mode</div>
          <div className="text-white text-xs">{b.accountType}/{b.marginMode}{b.hedgeMode ? "/hedge" : ""}</div>
        </div>
        <div>
          <div className="text-gray-500 text-xs uppercase tracking-wider text-right">Created</div>
          <div className="text-white text-xs text-right">{createdAt}</div>
        </div>
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-2">
        <button
          onClick={() => onToggle(b)}
          className={`flex-1 py-2 rounded-lg text-sm font-bold border transition ${
            b.enabled
              ? "border-red-500/50 text-red-500 hover:bg-red-500/10"
              : "border-[#B6F26F]/50 text-[#B6F26F] hover:bg-[#B6F26F]/10"
          }`}
        >
          {b.enabled ? "Stop" : "Start"}
        </button>
        <button
          onClick={() => router.push(`/bots/${b._id}`)}
          className="flex-1 py-2 rounded-lg text-sm font-bold border border-blue-500/50 text-blue-400 hover:bg-blue-500/10 transition"
        >
          Edit
        </button>
        <button
          onClick={() => onDelete(b)}
          className="flex-1 py-2 rounded-lg text-sm font-bold border border-gray-600 text-gray-400 hover:bg-gray-800 transition"
        >
          Delete
        </button>
      </div>
    </div>
  );
}

export default function MyBots() {
  const router = useRouter();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [showBalanceWarning, setShowBalanceWarning] = useState(false);

  async function refresh() {
    try {
      setLoading(true);
      setErr("");
      const data = await apiGet("/api/followers");
      setRows(
        (Array.isArray(data) ? data : []).map((b) => ({
          ...b,
          _tpDraft: b.tpEngine || "v2", // draft local value
          _tpDirty: false, // whether changed
          _tpSaving: false,
          _tpSaved: false,
        })),
      );
    } catch (e) {
      setErr(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function onToggle(b) {
    // Check balance if enabling
    if (!b.enabled) {
      try {
        const accountId = b.exchangeAccount?._id || b.exchangeAccount;
        if (accountId) {
          // Fetch balance
          const balRes = await apiGet(`/api/exchanges/${accountId}/balance`);
          
          if (balRes) {
            const capital = Number(b.capitalUSD) || 0;
            const free = Number(balRes.free) || 0;
            
            // If capital is 0, we assume it's not set properly or using all balance (legacy), 
            // so we might skip check or warn. For now, only check if capital > 0.
            if (capital > 0 && free < capital) {
              setShowBalanceWarning(true);
              return;
            }
          }
        }
      } catch (e) {
        console.error("Balance check failed:", e);
        // Show error in UI instead of silent fail or alert
        setErr(`Warning: Could not verify exchange balance (${e.message}). Please check your connection or exchange keys.`);
        // We stop here to prevent starting without validation. 
        // If user really wants to force start, they might need to fix the error first.
        return; 
      }
    }

    const old = [...rows];

    setRows(
      rows.map((x) => (x._id === b._id ? { ...x, enabled: !x.enabled } : x)),
    );

    try {
      try {
        await apiPost(`/api/followers/${b._id}/toggle`, {});
      } catch {
        await apiPatch(`/api/followers/${b._id}`, {
          enabled: !b.enabled,
          status: !b.enabled ? "active" : "paused",
        });
      }
    } catch (e) {
      alert(e?.message || "Toggle failed");
      setRows(old);
    }
  }

  // when user changes dropdown, but not yet saved
  function onTpDraftChange(b, next) {
    setRows(
      rows.map((x) =>
        x._id === b._id
          ? { ...x, _tpDraft: next, _tpDirty: true, _tpSaved: false }
          : x,
      ),
    );
  }

  async function onSaveTpEngine(b) {
    setRows(rows.map((x) => (x._id === b._id ? { ...x, _tpSaving: true } : x)));

    try {
      await apiPatch(`/api/followers/${b._id}`, { tpEngine: b._tpDraft });

      setRows(
        rows.map((x) =>
          x._id === b._id
            ? {
                ...x,
                tpEngine: b._tpDraft,
                _tpDirty: false,
                _tpSaving: false,
                _tpSaved: true,
              }
            : x,
        ),
      );
    } catch (e) {
      alert(e?.message || "Failed to update TP Engine");
      setRows(
        rows.map((x) => (x._id === b._id ? { ...x, _tpSaving: false } : x)),
      );
    }
  }

  async function onDelete(b) {
    if (!confirm("Are you sure you want to delete this bot?")) return;
    try {
      await apiDelete(`/api/followers/${b._id}`);
      setRows(rows.filter((r) => r._id !== b._id));
    } catch (e) {
      alert(e?.message || "Delete failed");
    }
  }

  return (
    <div className="bg-exchange min-h-content">
      <div className="container mx-auto px-4 py-10">
        <div className="text-center font-semibold text-5xl text-white mb-8">
          My Bots
        </div>

        {err && (
          <div
            style={{
              background: "#fee",
              border: "1px solid #f99",
              color: "#111",
              padding: 8,
              borderRadius: 8,
              margin: "8px 0",
            }}
          >
            {err}
          </div>
        )}

        {/* Mobile List View */}
        <div className="md:hidden flex flex-col gap-4">
          {loading && <FullPageLoader text="Loading Bots..." />}
          {!loading && rows.length === 0 && (
            <div className="text-center text-gray-500 py-10 border border-dashed border-gray-800 rounded-xl">
              No bots yet
            </div>
          )}
          {!loading && rows.map((b) => (
            <MobileBotCard 
              key={b._id} 
              b={b} 
              onToggle={onToggle} 
              onDelete={onDelete} 
              router={router} 
            />
          ))}
        </div>

        {/* Desktop Table View */}
        <div className="hidden md:block bg-[#15211A] border border-[#1f2b26] rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table
              className="w-full text-sm text-left text-gray-300"
            >
              <thead className="bg-[#1A2922] text-xs uppercase tracking-wider text-gray-400">
                <tr>
                  <th className="px-3 py-3 font-medium">
                    Strategy
                  </th>
                  <th className="px-3 py-3 font-medium">
                    Exchange
                  </th>
                  <th className="px-3 py-3 font-medium">
                    Pair
                  </th>
                  <th className="px-3 py-3 font-medium">
                    Leverage
                  </th>
                  <th className="px-3 py-3 font-medium">
                    Mode
                  </th>
                  <th className="px-3 py-3 font-medium">
                    Live
                  </th>
                  <th className="px-3 py-3 font-medium">
                    Created
                  </th>
                  <th className="px-3 py-3 font-medium text-center">
                    Actions
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-[#1f2b26]">
                {loading && (
                  <tr>
                    <td
                      colSpan={8}
                      className="text-center py-6"
                    >
                      <FullPageLoader text="Loading Bots..." />
                    </td>
                  </tr>
                )}

                {!loading && rows.length === 0 && (
                  <tr>
                    <td
                      colSpan={8}
                      className="text-center text-gray-500 py-6"
                    >
                      No bots yet
                    </td>
                  </tr>
                )}

                {!loading &&
                  rows.map((b) => {
                    const ex = b.exchangeAccount;
                    const live = b.live ?? computeLive(b);

                    return (
                      <tr
                        key={b._id}
                        className="hover:bg-[#1A2922]/50 transition-colors"
                      >
                        <td className="px-3 py-3 text-white font-medium">
                          {b.strategy?.name || b.strategy}
                        </td>

                        <td className="px-3 py-3 text-gray-300">
                          <div className="flex flex-col">
                            <span>{ex?.label || ex?.venue || "—"}</span>
                            <span className="text-xs text-gray-500">
                              ({ex?.venue}/{ex?.accountType})
                            </span>
                          </div>
                        </td>

                        <td className="px-3 py-3 text-gray-300">
                          {prettySymbol(robustPair(b))}
                        </td>

                        <td className="px-3 py-3 text-gray-300">
                          {b.leverage ?? "-"}
                        </td>

                        <td className="px-3 py-3 text-gray-300">
                          {b.accountType}/{b.marginMode}
                          {b.hedgeMode ? "/hedge" : ""}
                        </td>

                        <td
                          className="px-3 py-3 font-bold"
                          style={{ color: live ? "#fff" : "#f87171" }}
                        >
                          {String(live)}
                        </td>

                        <td className="px-3 py-3 text-gray-300 text-sm">
                          {b.createdAt
                            ? new Date(b.createdAt).toLocaleString('en-GB', {
                                day: 'numeric',
                                month: 'numeric',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit'
                              }).replace(',', '')
                            : "-"}
                        </td>

                        <td className="px-3 py-3 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={() => onToggle(b)}
                              className={`rounded-full px-4 py-1 text-xs font-medium border transition ${
                                b.enabled
                                  ? "bg-transparent border-red-500 text-red-500 hover:bg-red-900/20"
                                  : "bg-transparent border-[#B6F26F] text-[#B6F26F] hover:bg-[#B6F26F]/10"
                              }`}
                              title={b.enabled ? "Stop" : "Start"}
                            >
                              {b.enabled ? "Stop" : "Start"}
                            </button>
                            
                            <button
                              onClick={() => router.push(`/bots/${b._id}`)}
                              className="rounded-full px-4 py-1 text-xs font-medium border border-blue-400 text-blue-400 hover:bg-blue-900/20 transition"
                            >
                              Edit
                            </button>

                            <button
                              onClick={() => onDelete(b)}
                              className="rounded-full px-4 py-1 text-xs font-medium border border-gray-500 text-gray-400 hover:bg-gray-800 transition"
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Insufficient Balance Modal */}
      {showBalanceWarning && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4" onClick={(e) => {
          // Close on click outside
          if (e.target === e.currentTarget) setShowBalanceWarning(false);
        }}>
          <div className="bg-[#101010] border border-gray-800 rounded-3xl p-8 max-w-lg w-full text-center relative shadow-2xl">
            <div className="flex justify-center mb-4">
               <svg className="w-8 h-8 text-yellow-500" fill="currentColor" viewBox="0 0 20 20">
                 <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
               </svg>
               <h3 className="text-xl font-bold text-white ml-2">Insufficient Balance</h3>
            </div>
            
            <p className="text-gray-300 mb-8 text-lg leading-relaxed">
              You can't run this strategy because your balance below the minimum required.
              <br /><br />
              Please add more funds first or adjust the strategy.
            </p>
            
            <div className="flex justify-center gap-4">
              <a
                href="/exchanges"
                className="bg-[#3D5C2F] hover:bg-[#324b26] text-white px-6 py-3 rounded-full font-bold transition shadow-[0_0_15px_rgba(61,92,47,0.5)] border border-[#547E3F]"
              >
                Add more funds
              </a>
              <button
                onClick={() => setShowBalanceWarning(false)}
                className="bg-[#1A0F0F] hover:bg-[#2a1515] text-white px-10 py-3 rounded-full font-bold transition border border-red-900/50 shadow-[0_0_15px_rgba(255,0,0,0.1)]"
              >
                Back
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
