"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";

const API_BASE =
  typeof window === "undefined"
    ? process.env.NEXT_PUBLIC_API_BASE || ""
    : window.__API_BASE__ || process.env.NEXT_PUBLIC_API_BASE || "";

const MIN_NOTIONAL_MAP = {
  binance: 100,
  binanceusdm: 100,
  bitget: 5,
  bybit: 20,
  okx: 10,
  default: 20,
};

const SUPPORTED_PAIRS = [
  "BTC/USDT",
  "ETH/USDT",
];

function normalizePairKey(value) {
  return String(value || "").replace(/[^A-Z0-9]/gi, "").toUpperCase();
}

function toDisplayPair(value) {
  const key = normalizePairKey(value);
  if (!key) return "";
  if (key.endsWith("USDT") && key.length > 4) {
    return `${key.slice(0, -4)}/USDT`;
  }
  return key;
}

function normalizeTimeframe(value) {
  return String(value || "").trim().toUpperCase();
}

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

const PARAM_GLOSS = {
  'Direction': "Which side the grid trades: buys below price (long), sells above (short), or both.",
  'Grid levels': "How many rungs per side of the ladder. More levels = more fill chances, more margin.",
  'Leg spacing': "Distance between rungs = this × ATR. Smaller = denser ladder, tinier per-leg profit.",
  'Take profit': "Profit target per filled leg, in ATR multiples.",
  'Stop loss': "Per-leg stop (ATR multiple). 'Off' means a filled leg rides to TP or the drawdown limit.",
  'Trend filter': "Only lays a grid while price respects this EMA. 'Off' lays regardless.",
  'Recenter threshold': "If price drifts this many ATR from the grid center, the ladder is re-laid around the new price.",
  'Idle recenter': "If nothing fills for this many candles, the grid re-lays closer to price.",
  'Max recenters / day': "Hard cap on re-lays per UTC day (whipsaw protection).",
  'Max grid notional': "Total money the whole ladder may commit.",
  'Per-leg notional': "Cap per single rung. 'Auto' = grid budget ÷ levels.",
  'ATR timeframe': "Candle size ATR is measured on — the rhythm of every decision.",
  'ATR period': "How many candles the volatility average looks back over.",
};

export default function BotForm({ botId, initialStrategyId }) {
  const router = useRouter();
  const [strategyId, setStrategyId] = useState(initialStrategyId || "");
  const [loading, setLoading] = useState(!!botId); // Loading if editing
  const [strategy, setStrategy] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [accountId, setAccountId] = useState("");
  const [capitalUSD, setCapitalUSD] = useState(25);
  const [leverage, setLeverage] = useState(3);
  const [maxDrawdownPercent, setMaxDrawdownPercent] = useState(0); // 0 = disabled
  const [accountType, setAccountType] = useState("futures"); // futures|spot
  const [marginMode, setMarginMode] = useState("cross"); // cross|isolated
  const [hedgeMode, setHedgeMode] = useState(false);
  const [symbol, setSymbol] = useState("BTC/USDT"); // Default pair
  const [balance, setBalance] = useState(null);
  const [error, setError] = useState("");
  const [okMsg, setOkMsg] = useState("");
  const [token, setToken] = useState(null);
  const [subscription, setSubscription] = useState(null);
  const [loadingSubscription, setLoadingSubscription] = useState(false);
  const [strategyCatalog, setStrategyCatalog] = useState([]);
  const [showWarning, setShowWarning] = useState(false);
  const [activeRecommendation, setActiveRecommendation] = useState(null);
  const [marketInfo, setMarketInfo] = useState(null);

  const familyStrategies = useMemo(() => {
    if (!strategy || strategyCatalog.length === 0) return [];
    const key = strategyFamilyKey(strategy);
    return strategyCatalog.filter((s) => strategyFamilyKey(s) === key);
  }, [strategy, strategyCatalog]);

  const availableTimeframes = useMemo(() => {
    if (!strategy) return [];
    const values = familyStrategies
      .map((s) => normalizeTimeframe(s.timeframe))
      .filter(Boolean);
    const own = normalizeTimeframe(strategy.timeframe);
    if (own) values.push(own);
    return [...new Set(values)];
  }, [familyStrategies, strategy]);

  const displayStrategyName = useMemo(() => {
    if (!strategy?.name) return "Untitled Strategy";
    return (
      String(strategy.name)
        .replace(/\s+/g, " ")
        .replace(/\s+(M|H|D|W)\d+$/i, "")
        .trim() || "Untitled Strategy"
    );
  }, [strategy]);

  // Determine allowed pairs based on strategy family
  const availablePairs = useMemo(() => {
    if (!strategy) return ["BTC/USDT"];

    const pairs = familyStrategies
      .map((s) => toDisplayPair(s.symbol || s.config?.symbol || s.config?.tvSymbol))
      .filter(Boolean);

    const selfPair = toDisplayPair(strategy.symbol);
    if (selfPair) pairs.push(selfPair);

    const current = toDisplayPair(symbol);
    if (current) pairs.push(current);

    const unique = [...new Set(pairs)];
    return unique.length > 0 ? unique : ["BTC/USDT"];
  }, [strategy, familyStrategies, symbol]);

  // Reset symbol if not in available pairs
  useEffect(() => {
    if (availablePairs.length > 0 && !availablePairs.includes(symbol)) {
      setSymbol(availablePairs[0]);
    }
  }, [availablePairs, symbol]);

  // Read token on mount
  useEffect(() => {
    if (typeof window !== "undefined") {
      setToken(localStorage.getItem("token") || null);
    }

    // Fetch catalog for "same-name" switching logic
    fetch(`${API_BASE}/api/strategies/catalog`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) setStrategyCatalog(data);
      })
      .catch(() => {});
  }, []);

  // If editing, load existing follower data
  useEffect(() => {
    if (!botId || !token) return;
    (async () => {
      try {
        setLoading(true);
        const res = await fetch(`${API_BASE}/api/followers/${botId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error("Failed to load bot details");
        const f = await res.json();
        
        // Populate state
        if (f.strategy) setStrategyId(f.strategy._id || f.strategy);
        if (f.exchangeAccount) setAccountId(f.exchangeAccount._id || f.exchangeAccount);
        setCapitalUSD(f.capitalUSD || 0);
        setLeverage(f.leverage || 1);
        setAccountType(f.accountType || "futures");
        setMarginMode(f.marginMode || "cross");
        setHedgeMode(!!f.hedgeMode);
        setSymbol(f.symbolOverride || f.symbol || "BTC/USDT");
        setMaxDrawdownPercent(f.maxDrawdownPercent || 0);
      } catch (e) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    })();
  }, [botId, token]);

  // Load strategy + accounts
  useEffect(() => {
    let alive = true;
    (async () => {
      if (!strategyId) {
        if (!botId) setLoading(false); // Only stop loading if not editing (edit mode handles its own loading)
        return;
      }
      try {
        // Only set loading if not already loading bot details
        if (!botId) setLoading(true);
        setError("");

        const sRes = await fetch(`${API_BASE}/api/strategies/${strategyId}`, {
          cache: "no-store",
        });
        if (!sRes.ok) throw new Error(`Strategy HTTP ${sRes.status}`);
        const s = await sRes.json();
        if (!alive) return;
        setStrategy(s);

        if (token) {
          const r = await fetch(`${API_BASE}/api/exchanges`, {
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            cache: "no-store",
          });
          const accs = r.ok ? await r.json() : [];
          const list = Array.isArray(accs) ? accs : accs?.accounts || [];
          if (!alive) return;
          setAccounts(list);
          
          // Only default select account if not editing (edit mode pre-selects)
          if (!botId && list.length && !accountId) {
             setAccountId(list[0]._id || list[0].id);
          }

          // Fetch subscription status
          setLoadingSubscription(true);
          const pRes = await fetch(`${API_BASE}/api/dashboard/profile`, {
             headers: { Authorization: `Bearer ${token}` },
             cache: "no-store"
          });
          if (pRes.ok) {
             const pData = await pRes.json();
             if (pData.data?.subscription) {
                setSubscription(pData.data.subscription);
             }
          }
          setLoadingSubscription(false);

        } else {
          setAccounts([]);
        }
      } catch (e) {
        if (!alive) return;
        setError(e.message || "Failed to load");
      } finally {
        if (alive && !botId) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [strategyId, token, botId]); // Added botId to deps to control logic

  // Load balance when account changes
  useEffect(() => {
    let alive = true;
    (async () => {
      setBalance(null);
      if (!accountId || !token) return;
      try {
        const res = await fetch(
          `${API_BASE}/api/exchanges/${accountId}/balance`,
          {
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            cache: "no-store",
          }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (!alive) return;
        setBalance(json);
        // Only auto-adjust capital if not editing
        if (!botId && json?.free && Number(capitalUSD) > Number(json.free)) {
          setCapitalUSD(Math.floor(Number(json.free)));
        }
      } catch {
        setBalance(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [accountId, token, botId]);

  // Fetch market info for dynamic min margin
  useEffect(() => {
    let alive = true;
    setMarketInfo(null);
    
    if (!accountId || !symbol || !token) return;
    
    const acc = accounts.find((a) => (a._id || a.id) === accountId);
    if (!acc) return;
    const v = acc.venue?.toLowerCase();

    (async () => {
       try {
         const url = `${API_BASE}/api/exchanges/info?venue=${v}&symbol=${encodeURIComponent(symbol)}&accountType=${accountType}`;
         const res = await fetch(url, {
            headers: { Authorization: `Bearer ${token}` }
         });
         if (res.ok) {
            const data = await res.json();
            if (alive) setMarketInfo(data);
         }
       } catch (e) {
         console.error("Market info fetch error:", e);
       }
    })();

    return () => { alive = false; };
  }, [accountId, symbol, accountType, token, accounts]);

  const selectedAccount = accounts.find((a) => (a._id || a.id) === accountId);
  const venue = selectedAccount?.venue?.toLowerCase() || "";
  
  const minNotional = useMemo(() => {
    // If we have dynamic info, use it
    if (marketInfo) {
      const mc = Number(marketInfo.minCost) || 0;
      const ma = Number(marketInfo.minAmount) || 0;
      const px = Number(marketInfo.price) || 0;
      
      // Calculate notional from amount if price is known
      let amtNotional = 0;
      if (px > 0) {
        amtNotional = ma * px;
      }
      
      // Use the stricter constraint
      // For some exchanges minCost is 5 but minAmount*price is 5.2, so we need 5.2
      // For others minAmount*price is tiny but minCost is 5.
      const val = Math.max(mc, amtNotional);
      if (val > 0) return val;
    }
    
    return MIN_NOTIONAL_MAP[venue] || MIN_NOTIONAL_MAP.default;
  }, [marketInfo, venue]);

  const minCapitalRequiredRaw = minNotional / (Number(leverage) || 1);
  const minCapitalRequired = Math.ceil(minCapitalRequiredRaw * 100) / 100;

  function handleFormSubmit(e) {
    e.preventDefault();
    setError("");
    setOkMsg("");

    try {
      if (!strategyId) throw new Error("Missing strategyId");
      if (!accountId) throw new Error("Select an exchange account");
      if (!token) throw new Error("Please login first");

      if (Number(capitalUSD) < minCapitalRequired) {
        throw new Error(
          `Capital too low. ${
            venue ? venue.toUpperCase() : "Exchange"
          } requires min notional $${minNotional}. With ${leverage}x leverage, min capital is $${minCapitalRequired.toFixed(
            2
          )}`
        );
      }

      // Balance check
      if (balance && Number(capitalUSD) > Number(balance.free)) {
        throw new Error(
          `Capital exceeds available balance (${Number(balance.free).toFixed(
            2
          )} ${balance.currency})`
        );
      }

      if (!symbol) throw new Error("Please select a trading pair");

      // Show warning modal instead of submitting directly
      setShowWarning(true);
    } catch (e) {
      setError(e.message);
    }
  }

  async function confirmSubmit() {
    setShowWarning(false);
    setError("");
    setOkMsg("");
    
    try {
      const body = {
        strategyId,
        exchangeAccountId: accountId,
        capitalUSD: Number(capitalUSD),
        accountType,
        marginMode,
        hedgeMode: accountType === "futures" ? hedgeMode : false,
        leverage: Number(leverage),
        maxDrawdownPercent: Number(maxDrawdownPercent),
        symbol: symbol.trim().toUpperCase(),
        enabled: true,
      };

      const url = botId ? `${API_BASE}/api/followers/${botId}` : `${API_BASE}/api/followers`;
      const method = botId ? "PATCH" : "POST";

      const r = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        let msg = `HTTP ${r.status}`;
        try {
          const j = await r.json();
          if (j?.error) msg = j.error;
        } catch {}
        throw new Error(msg);
      }

      setOkMsg(botId ? "Bot updated successfully!" : "Copy bot created!");
      
      // Optional: Redirect after short delay
      setTimeout(() => {
        router.push("/bots");
      }, 1500);

    } catch (e) {
      setError(e.message || "Failed to save follower");
    }
  }

  function handleSymbolChange(e) {
    const val = e.target.value.toUpperCase();
    setSymbol(val);

    if (strategy && familyStrategies.length > 0) {
      const cleanSym = normalizePairKey(val); // e.g. BTC/USDT -> BTCUSDT
      const currentTf = normalizeTimeframe(strategy.timeframe);

      const candidates = familyStrategies.filter((s) => {
        const key = normalizePairKey(s.symbol || s.config?.symbol || s.config?.tvSymbol);
        return key === cleanSym;
      });
      const match =
        candidates.find((s) => normalizeTimeframe(s.timeframe) === currentTf) ||
        candidates[0];

      if (match && match._id !== strategyId) {
        setStrategyId(match._id);
      }
    }
  }

  function handleTimeframeChange(e) {
    const targetTf = normalizeTimeframe(e.target.value);
    if (!targetTf || !strategy || familyStrategies.length === 0) return;

    const currentSym = normalizePairKey(symbol);
    const candidates = familyStrategies.filter(
      (s) => normalizeTimeframe(s.timeframe) === targetTf,
    );
    const match =
      candidates.find(
        (s) =>
          normalizePairKey(s.symbol || s.config?.symbol || s.config?.tvSymbol) ===
          currentSym,
      ) || candidates[0];

    if (match && match._id !== strategyId) {
      setStrategyId(match._id);
    }
  }

  function applyRecommendation(type) {
    // Default values
    let cap = capitalUSD;
    let lev = accountType === "spot" ? 1 : 1; // Default 1
    let mode = accountType === "spot" ? "cross" : "isolated";
    let dd = 0;

    const free = balance ? Number(balance.free) : 0;

    switch (type) {
      case "slow":
        // 1% capital, 2x leverage (if futures), isolated, 10% DD
        cap = Math.floor(free * 0.01);
        lev = accountType === "spot" ? 1 : 2;
        mode = "isolated";
        dd = 10;
        break;
      case "medium":
        // 2.5% capital, 5x leverage (if futures), cross, 20% DD
        cap = Math.floor(free * 0.025);
        lev = accountType === "spot" ? 1 : 5;
        mode = "isolated";
        dd = 20;
        break;
      case "aggressive":
        // 4% capital, 10x leverage (if futures), cross, 40% DD
        cap = Math.floor(free * 0.04);
        lev = accountType === "spot" ? 1 : 10;
        mode = "isolated";
        dd = 40;
        break;
    }

    // Ensure min capital requirements
    const venue = selectedAccount?.venue?.toLowerCase() || "";
    const minNotional = MIN_NOTIONAL_MAP[venue] || MIN_NOTIONAL_MAP.default;
    const minCap = minNotional / lev;

    if (free > 0 && cap < minCap) {
      // If calculated capital is too low, try to set to minimum required
      if (free >= minCap) {
        cap = Math.ceil(minCap);
      } else {
        cap = free; // Not enough, but set to max available
      }
    }

    // Apply
    // setAccountType("futures"); // Don't force futures
    setCapitalUSD(cap);
    setLeverage(lev);
    setMarginMode(mode);
    setMaxDrawdownPercent(dd);
    setActiveRecommendation(type);
  }

  // Update leverage to 1 when switching to spot
  useEffect(() => {
    if (accountType === "spot") {
      setLeverage(1);
      setHedgeMode(false);
    }
  }, [accountType]);

  return (
    <div className="bg-exchange min-h-content">
      <div className="container px-4 py-10 mx-auto">
        <a href="/bots" className="text-lg text-white hover:text-[#B6F26F] transition mb-8 inline-block">
          &larr; Back to My Bots
        </a>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 text-white max-w-[1200px] mx-auto">
          {/* Left Column: Form */}
          <div className="lg:col-span-2">
            <div className="mb-6 text-3xl font-bold">
              {botId ? "Edit Bot" : "Copy Strategy"}
            </div>

            {loading && <div>Loading…</div>}
            {error && (
              <div className="text-black"
                style={{
                  background: "#fee",
                  border: "1px solid #f99",
                  padding: 12,
                  borderRadius: 8,
                  marginBottom: 16,
                }}
              >
                {error}
              </div>
            )}
            {okMsg && (
              <div className="text-black"
                style={{
                  background: "#E5FF5180",
                  border: "1px solid #34d399",
                  padding: 12,
                  borderRadius: 8,
                  marginBottom: 16,
                }}
              >
                {okMsg}
              </div>
            )}

            {strategy && (
              <div className="bg-[#15211A] border border-[#B6F26F] rounded-2xl p-6 mb-6 text-white relative overflow-hidden">
                <div style={{ fontSize: 18, fontWeight: 700 }}>
                  {displayStrategyName}
                </div>
                <div style={{ fontSize: 12, opacity: 0.7, marginTop: 4 }}>
                  {strategy.marketType || "—"} · {strategy.timeframe || "—"}
                </div>
                <p style={{ fontSize: 14, marginTop: 8 }}>
                  {strategy.description || "—"}
                </p>
              </div>
            )}

            {!token && (
              <div className="bg-[#15211A] border border-[#B6F26F] rounded-2xl p-4 mb-6 text-white text-center">
                You&apos;re not logged in. Please <a href="/login" className="underline hover:text-[#B6F26F]">login</a> to
                see your exchange accounts.
              </div>
            )}

            {token && !loadingSubscription && subscription && subscription.status !== 'active' && (
              <div className="p-6 mb-6 text-center text-white rounded-2xl border border-red-500 bg-red-900/20">
                <h3 className="mb-2 text-xl font-bold">Subscription Required</h3>
                <p className="mb-4">You need an active subscription to create copy bots.</p>
                <a href="/dashboard/pricing" className="inline-block px-6 py-2 font-bold text-white bg-red-600 rounded-full transition-colors hover:bg-red-700">
                  Upgrade Plan
                </a>
              </div>
            )}

            {token && (!subscription || subscription.status === 'active') && (
            <form onSubmit={handleFormSubmit} className="grid gap-4">
              <div>
                <label className="block mb-2 text-sm text-white">
                  Exchange account
                </label>
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  required
                  disabled={!token || !!botId}
                  className={`w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F] ${
                    botId ? "opacity-50 cursor-not-allowed" : ""
                  }`}
                >
                  {!token && <option value="">— Login required —</option>}
                  {token && accounts.length === 0 && (
                    <option value="">— No accounts found —</option>
                  )}
                  {token &&
                    accounts.map((acc) => (
                      <option key={acc._id || acc.id} value={acc._id || acc.id}>
                        {acc.label || acc.name || acc.venue || "Account"} —{" "}
                        {(acc.venue || "").toUpperCase()}{" "}
                        {acc.accountType ? `(${acc.accountType})` : ""}
                      </option>
                    ))}
                </select>
                <div className="mt-2 text-xs text-white opacity-70">
                  Don’t have an account linked?{" "}
                  <a href="/exchanges" className="underline hover:text-[#B6F26F]">Connect an exchange</a>.
                </div>
              </div>

              <div>
                <label className="block mb-2 text-sm text-white">
                  Position Mode
                </label>
                <select
                  value={hedgeMode ? "hedge" : "one_way"}
                  onChange={(e) => setHedgeMode(e.target.value === "hedge")}
                  disabled={accountType !== "futures"}
                  className="w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F] disabled:opacity-50"
                >
                  <option value="one_way">One-way Mode</option>
                  <option value="hedge">Hedge Mode</option>
                </select>
                <div className="mt-2 text-xs text-white opacity-70">
                  {accountType === "futures"
                    ? "Choose whether this bot runs in one-way or hedge position mode."
                    : "Position mode is available for futures only."}
                </div>
              </div>

              {/* Symbol Selection */}
              <div>
                <label className="block mb-2 text-sm text-white">
                  Trading Pair
                </label>
                <div className="relative">
                  {availablePairs.length > 1 ? (
                    <select
                      value={symbol}
                      onChange={handleSymbolChange}
                      disabled={!!botId}
                      className={`w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F] ${
                        botId ? "opacity-50 cursor-not-allowed" : ""
                      }`}
                    >
                      {availablePairs.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white">
                      {availablePairs[0] || symbol}
                    </div>
                  )}
                  <div className="mt-2 text-xs text-white opacity-70">
                    {botId 
                      ? "Trading pair cannot be changed for an existing bot. Create a new bot instead."
                      : availablePairs.length <= 1
                      ? "This strategy supports one trading pair only."
                      : "Select the symbol you want to trade. Ensure it exists on your exchange."}
                  </div>
                </div>
              </div>

              {availableTimeframes.length > 1 && (
                <div>
                  <label className="block mb-2 text-sm text-white">
                    Timeframe
                  </label>
                  <select
                    value={normalizeTimeframe(strategy?.timeframe)}
                    onChange={handleTimeframeChange}
                    disabled={!!botId}
                    className={`w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F] ${
                      botId ? "opacity-50 cursor-not-allowed" : ""
                    }`}
                  >
                    {availableTimeframes.map((tf) => (
                      <option key={tf} value={tf}>
                        {tf}
                      </option>
                    ))}
                  </select>
                  <div className="mt-2 text-xs text-white opacity-70">
                    {botId
                      ? "Timeframe cannot be changed for an existing bot."
                      : "Select timeframe. Strategy ID and secret follow selected timeframe."}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                <div className="col-span-2">
                  <label className="block mb-2 text-sm text-white">Recommended Settings</label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => applyRecommendation("slow")}
                      className="flex-1 py-2 px-3 rounded-xl border border-[#B6F26F] text-[#B6F26F] hover:bg-[#B6F26F] hover:text-[#15211A] transition text-sm font-medium"
                    >
                      Slow (Safe)
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRecommendation("medium")}
                      className="flex-1 py-2 px-3 rounded-xl border border-yellow-500 text-yellow-500 hover:bg-yellow-500 hover:text-[#15211A] transition text-sm font-medium"
                    >
                      Medium
                    </button>
                    <button
                      type="button"
                      onClick={() => applyRecommendation("aggressive")}
                      className="flex-1 px-3 py-2 text-sm font-medium text-red-500 rounded-xl border border-red-500 transition hover:bg-red-500 hover:text-white"
                    >
                      Aggressive
                    </button>
                  </div>
                </div>

                <div className="col-span-2 mt-2 text-xs text-gray-400">
                  Presets fill capital, leverage, margin mode and drawdown limit for you — or set them manually.
                </div>

                <div>
                  <label className="block mb-2 text-sm text-white">
                    Capital to use (USD)
                  </label>
                  <input
                    type="number"
                    min={minCapitalRequired}
                    step="0.01"
                    value={capitalUSD}
                    onChange={(e) => {
                      setCapitalUSD(e.target.value);
                      setActiveRecommendation(null);
                    }}
                    max={
                      balance?.free ? Math.floor(Number(balance.free)) : undefined
                    }
                    className="w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F]"
                    required
                  />
                  <div className="mt-2 text-xs text-white opacity-70">
                    Available:{" "}
                    {balance
                      ? `${Number(balance.free).toFixed(2)} ${balance.currency}`
                      : "—"}
                    {accountId && (
                      <div
                        className={`mt-1 ${
                          Number(capitalUSD) < minCapitalRequired
                            ? "text-red-400"
                            : "text-gray-400"
                        }`}
                      >
                        Min required: ${minCapitalRequired.toFixed(2)} (Notional: $
                        {minNotional})
                      </div>
                    )}
                    <div className="mt-2">
                      Notional the bot may commit; each grid leg uses a slice of this.
                    </div>
                  </div>
                </div>
                {accountType === "futures" && (
                  <div>
                    <label className="block mb-2 text-sm text-white">
                      Leverage
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="125"
                      step="1"
                      value={leverage}
                      onChange={(e) => {
                        setLeverage(e.target.value);
                        setActiveRecommendation(null);
                      }}
                      className="w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F]"
                    />
                    <div className="mt-2 text-xs text-white opacity-70">
                      Margin efficiency. Higher leverage = smaller margin per leg, faster liquidation if wrong.
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block mb-2 text-sm text-white">
                    Account Type
                  </label>
                  <select
                    value={accountType}
                    onChange={(e) => {
                      setAccountType(e.target.value);
                      setActiveRecommendation(null);
                    }}
                    className="w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F]"
                  >
                    <option value="futures">Futures</option>
                    <option value="spot">Spot</option>
                  </select>
                </div>
                <div>
                  <label className="block mb-2 text-sm text-white">
                    Margin Mode
                  </label>
                  <select
                    value={marginMode}
                    onChange={(e) => {
                      setMarginMode(e.target.value);
                      setActiveRecommendation(null);
                    }}
                    className="w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F]"
                    disabled={accountType !== "futures"}
                  >
                    <option value="cross">Cross</option>
                    <option value="isolated">Isolated</option>
                  </select>
                </div>
              </div>

              {/* Drawdown Setting */}
              <div>
                <label className="block mb-2 text-sm text-white">
                  Max Drawdown Limit (%)
                </label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  value={maxDrawdownPercent}
                  onChange={(e) => {
                    setMaxDrawdownPercent(e.target.value);
                    setActiveRecommendation(null);
                  }}
                  placeholder="e.g. 10 (0 to disable)"
                  className="w-full p-3 !bg-[#1A2922] !border-[#B6F26F] rounded-xl !text-white focus:outline-none focus:ring-1 focus:ring-[#B6F26F]"
                />
                <div className="mt-2 text-xs text-white opacity-70">
                  Bot stops for you if total balance drops by this % (0 = disabled).
                </div>
              </div>

              <div className="mt-4">
                <button
                  type="submit"
                  className="bg-[#638C48] hover:bg-[#52753a] text-white rounded-xl py-3 px-8 font-semibold w-fit transition disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={!strategyId || !accountId || !token}
                >
                  {botId ? "Update Bot" : "Create Copy Bot"}
                </button>
              </div>
            </form>
            )}
          </div>

          {/* Right Column: Recommendation Details */}
          <div className="mt-8 lg:col-span-1 lg:mt-0">
            <div className="lg:sticky lg:top-24 bg-[#15211A] border border-[#B6F26F] rounded-2xl p-6 text-white shadow-xl">
               <h3 className="text-xl font-bold mb-4 text-[#B6F26F]">Recommendation Details</h3>
               
               <div className="space-y-4">
                  <div className={`p-4 rounded-xl transition border ${
                    activeRecommendation === 'slow' 
                      ? 'bg-[#B6F26F]/10 border-[#B6F26F] ring-1 ring-[#B6F26F]' 
                      : 'bg-white/5 border-white/10 hover:border-[#B6F26F]/50'
                  }`}>
                     <div className="flex gap-2 items-center mb-2">
                        <div className="w-3 h-3 rounded-full bg-[#B6F26F]"></div>
                        <span className="font-bold text-[#B6F26F]">Slow (Safe)</span>
                     </div>
                     <ul className="pl-4 space-y-1 text-sm list-disc text-gray-300">
                        <li>Uses <span className="font-semibold text-white">1%</span> of free capital</li>
                        <li><span className="font-semibold text-white">{accountType === 'spot' ? '1x' : '2x'}</span> Leverage</li>
                        <li><span className="font-semibold text-white">Isolated</span> Margin</li>
                        <li><span className="font-semibold text-white">10%</span> Drawdown Limit</li>
                     </ul>
                  </div>

                  <div className={`p-4 rounded-xl transition border ${
                    activeRecommendation === 'medium'
                      ? 'bg-yellow-500/10 border-yellow-500 ring-1 ring-yellow-500'
                      : 'bg-white/5 border-white/10 hover:border-yellow-500/50'
                  }`}>
                     <div className="flex gap-2 items-center mb-2">
                        <div className="w-3 h-3 bg-yellow-500 rounded-full"></div>
                        <span className="font-bold text-yellow-500">Medium</span>
                     </div>
                     <ul className="pl-4 space-y-1 text-sm list-disc text-gray-300">
                        <li>Uses <span className="font-semibold text-white">2.5%</span> of free capital</li>
                        <li><span className="font-semibold text-white">{accountType === 'spot' ? '1x' : '5x'}</span> Leverage</li>
                        <li><span className="font-semibold text-white">Isolated</span> Margin</li>
                        <li><span className="font-semibold text-white">20%</span> Drawdown Limit</li>
                     </ul>
                  </div>

                  <div className={`p-4 rounded-xl transition border ${
                    activeRecommendation === 'aggressive'
                      ? 'bg-red-500/10 border-red-500 ring-1 ring-red-500'
                      : 'bg-white/5 border-white/10 hover:border-red-500/50'
                  }`}>
                     <div className="flex gap-2 items-center mb-2">
                        <div className="w-3 h-3 bg-red-500 rounded-full"></div>
                        <span className="font-bold text-red-500">Aggressive</span>
                     </div>
                     <ul className="pl-4 space-y-1 text-sm list-disc text-gray-300">
                        <li>Uses <span className="font-semibold text-white">4%</span> of free capital</li>
                        <li><span className="font-semibold text-white">{accountType === 'spot' ? '1x' : '10x'}</span> Leverage</li>
                        <li><span className="font-semibold text-white">Isolated</span> Margin</li>
                        <li><span className="font-semibold text-white">40%</span> Drawdown Limit</li>
                     </ul>
                  </div>
               </div>
               
               <div className="mt-6 text-xs text-center text-gray-400">
                  * Recommendations are based on standard risk management practices. Adjust capital manually if needed.
               </div>
            </div>
          </div>

        </div>
      </div>

      {/* Advanced Grid Parameters Accordion */}
      {strategy?.params && strategy.params.length > 0 && (
        <div className="mt-8 lg:col-span-1 lg:mt-0">
          <div className="lg:sticky lg:top-24 bg-[#15211A] border border-[#B6F26F] rounded-2xl p-6 text-white shadow-xl">
            <details className="group">
              <summary className="flex items-center gap-2 cursor-pointer text-lg font-bold text-[#B6F26F] hover:text-white select-none">
                <span className="text-[11px] transform transition group-open:rotate-90">▸</span>
                How this grid is configured (advanced)
              </summary>
              <div className="mt-4 space-y-3 text-sm">
                {strategy.params.map((p) => (
                  <div key={p.label} className="p-3 bg-black/20 rounded-xl border border-white/5">
                    <div className="flex items-baseline gap-2">
                      <span className="font-medium text-white">{p.label}</span>
                      <span className="font-mono text-[#B6F26F]">{p.value}</span>
                    </div>
                    {PARAM_GLOSS[p.label] && (
                      <p className="mt-2 text-xs text-gray-400 leading-relaxed">
                        {PARAM_GLOSS[p.label]}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </details>
          </div>
        </div>
      )}

      {/* Warning Modal */}
      {showWarning && (
        <div className="flex fixed inset-0 z-50 justify-center items-center p-4 backdrop-blur-sm bg-black/70">
          <div className="bg-[#15211A] border border-[#B6F26F] rounded-2xl p-6 max-w-md w-full shadow-2xl relative">
            <h3 className="mb-4 text-xl font-bold text-white">Terms Acknowledgement</h3>
            
            <p className="mb-6 text-gray-300">
              By using this Bot, you acknowledge our{" "}
              <a href="/legal/terms" target="_blank" className="text-[#B6F26F] hover:underline">
                Terms & Conditions
              </a>{" "}
              and agree to them.
            </p>
            
            <div className="flex gap-3 justify-end">
              <button
                type="button"
                onClick={() => setShowWarning(false)}
                className="px-4 py-2 text-gray-300 rounded-xl transition hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmSubmit}
                className="bg-[#638C48] hover:bg-[#52753a] text-white px-6 py-2 rounded-xl font-semibold transition"
              >
                Agree & Create
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
