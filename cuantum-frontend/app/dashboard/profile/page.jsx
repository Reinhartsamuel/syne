"use client";

import { useEffect, useState } from "react";
import { apiGet } from "../../lib/api";
import { TrendingUp, Wallet, Bot, AlertCircle, Crown, CreditCard, History, Copy, Activity } from "lucide-react";
import Link from "next/link";
import { FullPageLoader } from "../../../src/components/ui/Loader";
import SharePositionModal from "./SharePositionModal";
import SharePnLModal from "./SharePnLModal";
import PositionActionModal from "./PositionActionModal";

function formatNumber(num, decimals = 4) {
  if (!num && num !== 0) return "-";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(num);
}

function formatSymbol(symbol) {
  if (!symbol) return "";
  return symbol.split(":")[0];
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

function MobilePositionCard({ o, referralCode, userName, onRefresh }) {
    const isBuy = o.side?.toLowerCase() === "buy" || o.side?.toLowerCase() === "long";
    
    // Explicitly show venue name (e.g. Binance) AND label if exists
    const exchangeName = o.venue || 'Unknown';
    const accountLabel = o.label ? `(${o.label})` : '';
    const displayVenue = `${exchangeName} ${accountLabel}`.trim();

    // Use values from backend (live exchange data)
    const entryPrice = o.entryPrice || o.price || 0;
    const size = o.size || o.qty || 0;
    const leverage = o.leverage || o.follower?.leverage || 1;
    const margin = o.margin || ((entryPrice * size) / leverage);
    const pnl = o.pnl || 0;
    const pnlClass = pnl >= 0 ? "text-green-400" : "text-red-400";
    
    // Calculate TP Target if available
    let tpPrice = null;
    if (o.follower?.takeProfitPct && entryPrice) {
        const pct = o.follower.takeProfitPct / 100;
        tpPrice = isBuy ? entryPrice * (1 + pct) : entryPrice * (1 - pct);
    }

    return (
        <div className="bg-[#15211A]/40 rounded-xl border border-[#E7F26F]/70 p-4 space-y-3 relative overflow-hidden">
            <div className="absolute top-4 right-4 z-10">
                 {/* Positioned absolutely or integrated in flex */}
            </div>
            <div className="flex justify-between items-start">
                <div className="flex flex-col">
                    <div className="flex items-center gap-2">
                        <span className="font-bold text-white text-lg">{formatSymbol(o.symbol)}</span>
                        <Badge color={isBuy ? "green" : "red"}>{isBuy ? "LONG" : "SHORT"}</Badge>
                    </div>
                    <span className="text-xs text-gray-400 uppercase">{displayVenue}</span>
                </div>
                <div className="flex flex-col items-end gap-1">
                    <div className="flex items-center gap-2 mb-1">
                        <PositionActionModal position={o} onSuccess={onRefresh} />
                        <SharePositionModal position={o} referralCode={referralCode} userName={userName} />
                    </div>
                    <span className={`font-mono font-bold text-lg ${pnlClass}`}>
                        {pnl >= 0 ? '+' : ''}{formatNumber(pnl, 4)}
                    </span>
                    <span className="text-[10px] text-gray-500 uppercase">PnL (USDT)</span>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-y-2 text-sm">
                <div>
                    <div className="text-gray-500 text-xs">Entry Price</div>
                    <div className="text-white font-mono">{formatNumber(entryPrice)}</div>
                </div>
                <div className="text-right">
                    <div className="text-gray-500 text-xs">Size</div>
                    <div className="text-white font-mono">{formatNumber(size, 6)}</div>
                </div>
                <div>
                    <div className="text-gray-500 text-xs">Margin</div>
                    <div className="text-gray-300 font-mono">{margin ? `$${formatNumber(margin, 2)}` : '-'}</div>
                </div>
                 <div className="text-right">
                    <div className="text-gray-500 text-xs">TP Target</div>
                    <div className="text-[#B6F26F] font-mono">{tpPrice ? formatNumber(tpPrice) : '-'}</div>
                </div>
            </div>
            
            {o.markPrice && (
                <div className="pt-2 border-t border-[#1f2b26] flex justify-between items-center text-xs text-gray-500">
                    <div>Mark: {formatNumber(o.markPrice)}</div>
                    <div>Lev: {leverage}x</div>
                </div>
            )}
        </div>
    );
}

export default function ProfilePage() {
  const [data, setData] = useState(null);
  const [stats, setStats] = useState({ todayPnl: 0, totalPnl: 0 }); // New state for PnL stats from orders
  const [activePositions, setActivePositions] = useState([]);
  const [positionsLoading, setPositionsLoading] = useState(true); // New state for positions
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  
  // Separate state for lazy-loaded balances
  const [exchangeBalances, setExchangeBalances] = useState([]);
  const [balancesLoading, setBalancesLoading] = useState(true);

  useEffect(() => {
    fetchData();
  }, []);

  useEffect(() => {
    if (!data?.exchanges?.length) return;
    if (typeof EventSource === "undefined") {
      fetchPositions();
      return;
    }

    let es;
    let stopped = false;

    const connect = () => {
      const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
      const base = process.env.NEXT_PUBLIC_API_BASE || '';
      const url = `${base}/api/orders/positions/stream${token ? `?token=${encodeURIComponent(token)}` : ''}`;
      es = new EventSource(url);
      es.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data || "{}");
          if (Array.isArray(payload.positions)) {
            setActivePositions(payload.positions);
          }
        } catch (_) {}
        setPositionsLoading(false);
      };
      es.onerror = () => {
        if (stopped) return;
        try { es.close(); } catch (_) {}
        fetchPositions();
        setTimeout(() => {
          if (!stopped) connect();
        }, 4000);
      };
    };

    connect();
    return () => {
      stopped = true;
      if (es) es.close();
    };
  }, [data?.exchanges?.length]);

  const fetchData = async () => {
    try {
      // Fetch profile ONLY (fast)
      const profileRes = await apiGet("/api/dashboard/profile");

      if (profileRes.ok) {
        setData(profileRes.data);
        
        // Immediately unblock main UI
        setLoading(false);

        // Fetch PnL Stats independently
        fetchPnlStats();

        // Trigger lazy loads
        if (profileRes.data.exchanges?.length > 0) {
           fetchBalances();
        } else {
           setBalancesLoading(false);
           setPositionsLoading(false);
        }
      } else {
        setError(profileRes.error || "Failed to load profile");
        setLoading(false);
      }

    } catch (e) {
      setError(e.message);
      setLoading(false);
    }
  };

  const fetchPnlStats = async () => {
      try {
          const res = await apiGet("/api/orders/stats");
          if (res) {
              setStats(res);
          }
      } catch (e) {
          console.error("Failed to fetch PnL stats", e);
      }
  };
  
  const fetchPositions = async () => {
      try {
          const positionsRes = await apiGet("/api/orders/positions");
          if (Array.isArray(positionsRes)) {
             setActivePositions(positionsRes);
          }
      } catch (e) {
          console.error("Failed to fetch positions", e);
      } finally {
          setPositionsLoading(false);
      }
  };
  
  const fetchBalances = async () => {
    try {
        const res = await apiGet('/api/dashboard/balances');
        if (res.ok) {
            setExchangeBalances(res.data);
        }
    } catch (e) {
        console.error("Failed to fetch balances", e);
    } finally {
        setBalancesLoading(false);
    }
  };

  const copyLink = () => {
    if (data?.referral?.code) {
      const link = `${window.location.origin}/register?ref=${data.referral.code}`;
      navigator.clipboard.writeText(link);
      alert("Referral link copied!");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-strategy text-white">
        <FullPageLoader text="Loading Profile..." />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-strategy text-white">
        <div className="text-center">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
          <h2 className="text-xl font-bold mb-2">Error Loading Profile</h2>
          <p className="text-gray-400">{error}</p>
        </div>
      </div>
    );
  }

  const { creditBalance, bots, ads, exchanges, subscription, subscriptionHistory } = data;
  const { todayPnl, totalPnl: cumulativePnl } = stats; // Use stats from /api/orders/stats
  
  // Merge loaded balances with exchange metadata
  const displayExchanges = exchanges.map(ex => {
      const balanceData = exchangeBalances.find(b => b.id === ex.id);
      return {
          ...ex,
          ...balanceData, // Overwrite with fresh data if available
          assets: balanceData?.assets || null,
          error: balanceData?.error || null
      };
  });
  const userName = data.email?.split('@')[0] || "Trader";
  const referralCode = data.referral?.code;

  return (
    <div className="min-h-content bg-strategy text-white p-4 md:p-8">
      <div className="max-w-6xl mx-auto space-y-8">
        
        {/* Header */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <h1 className="text-3xl font-bold bg-gradient-to-r from-green-400 to-blue-500 bg-clip-text text-transparent">
            Dashboard
          </h1>
          <div className="flex flex-wrap items-center gap-3">
            {/* Subscription Badge */}
            <Link 
              href="/dashboard/pricing"
              className={`flex items-center gap-2 border px-4 py-2 rounded-full transition-colors ${
                subscription?.status === 'active' 
                  ? 'bg-gradient-to-r from-[#B6F26F]/20 to-green-900/20 border-[#B6F26F]/30 hover:border-[#B6F26F]/50' 
                  : 'bg-red-900/20 border-red-500/30 hover:border-red-500/50'
              }`}
            >
              {subscription?.status === 'active' ? (
                <>
                  <Crown className="w-4 h-4 text-[#B6F26F]" />
                  <div className="flex flex-col text-left">
                    <span className="font-mono font-bold text-[#B6F26F] uppercase text-xs leading-tight">{subscription.plan} PLAN</span>
                    {subscription.expiry && (
                      <span className="text-[10px] text-[#B6F26F]/70 leading-tight">
                        Exp: {new Date(subscription.expiry).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <CreditCard className="w-4 h-4 text-red-400" />
                  <span className="font-mono font-bold text-red-400">NO PLAN</span>
                  <span className="text-xs text-gray-400 hidden sm:inline-block ml-1">→ Upgrade</span>
                </>
              )}
            </Link>

            <div className="flex items-center gap-2">
              <Link 
                href="/wallet" 
                className="flex items-center gap-2 bg-[#15211A] border border-green-500/30 px-4 py-2 rounded-l-full hover:bg-green-900/20 transition-colors"
              >
                <Wallet className="w-4 h-4 text-green-500" />
                <span className="font-mono font-bold">${creditBalance.toFixed(2)}</span>
                <span className="text-xs text-gray-400">Credits</span>
              </Link>
              <Link
                href="/wallet?tab=withdraw"
                className="flex items-center justify-center bg-[#15211A] border-y border-r border-green-500/30 px-3 py-2.5 rounded-r-full hover:bg-green-900/20 transition-colors text-xs font-bold uppercase tracking-wider text-green-500"
              >
                Withdraw
              </Link>
            </div>
          </div>
        </div>

        {/* PnL Stats */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 p-6 rounded-4xl relative overflow-hidden">
            <div className="absolute top-0 right-0 p-4 opacity-10">
              <TrendingUp className="w-24 h-24" />
            </div>
            <p className="text-gray-400 text-sm font-medium uppercase tracking-wider mb-2">Today's PnL</p>
            <div className={`text-4xl font-bold font-mono ${todayPnl >= 0 ? 'text-green-500' : 'text-red-500'}`}>
              {todayPnl >= 0 ? '+' : ''}{todayPnl.toFixed(4)} <span className="text-lg text-gray-500">USD</span>
            </div>
            <SharePnLModal title="Today's PnL" pnl={todayPnl} referralCode={referralCode} userName={userName} />
          </div>

          <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 p-6 rounded-4xl relative overflow-hidden">
            <div className="absolute top-0 right-0 p-4 opacity-10">
              <Wallet className="w-24 h-24" />
            </div>
            <p className="text-gray-400 text-sm font-medium uppercase tracking-wider mb-2">Cumulative PnL</p>
            <div className={`text-4xl font-bold font-mono ${cumulativePnl >= 0 ? 'text-green-500' : 'text-red-500'}`}>
              {cumulativePnl >= 0 ? '+' : ''}{cumulativePnl.toFixed(4)} <span className="text-lg text-gray-500">USD</span>
            </div>
            <SharePnLModal title="Cumulative PnL" pnl={cumulativePnl} referralCode={referralCode} userName={userName} />
          </div>
        </div>

        {/* Referral Section */}
        {data.referral && (
          <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 p-6 rounded-4xl relative overflow-hidden">
             <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
               <div>
                  <p className="text-gray-400 text-sm font-medium uppercase tracking-wider mb-2">My Referral Code</p>
                  <div className="flex items-center gap-4">
                    <div className="text-3xl font-bold font-mono text-[#B6F26F] tracking-widest">{data.referral.code || '---'}</div>
                    {data.referral.code && (
                      <button 
                        onClick={copyLink}
                        className="flex items-center gap-2 bg-[#B6F26F]/10 hover:bg-[#B6F26F]/20 text-[#B6F26F] px-4 py-2 rounded-full transition-colors text-sm font-bold"
                      >
                        <Copy className="w-4 h-4" />
                        Copy Link
                      </button>
                    )}
                  </div>
               </div>
               {data.referral.referrer && (
                  <div className="text-left sm:text-right">
                    <p className="text-gray-400 text-sm font-medium uppercase tracking-wider mb-1">Referred By</p>
                    <div className="text-white font-mono">User ...{data.referral.referrer.slice(-6)}</div>
                  </div>
               )}
             </div>
             <p className="mt-4 text-xs text-gray-500">
               Share this code to earn rewards from your friends' profit fees.
             </p>
          </div>
        )}

        {/* Sidebar Ads & Content Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          
          {/* Main Content: Active Bots */}
          <div className="lg:col-span-2 space-y-8">
            
            {/* Connected Exchanges */}
            {displayExchanges && displayExchanges.length > 0 && (
              <div className="space-y-4">
                <h2 className="text-xl font-bold flex items-center gap-2">
                  <Wallet className="w-5 h-5 text-purple-400" />
                  Connected Exchanges
                </h2>
                <div className="grid gap-4">
                  {displayExchanges.map((ex) => (
                    <div key={ex.id} className="bg-[#15211A]/40 border border-[#E7F26F]/70 p-6 rounded-4xl relative overflow-hidden">
                      <div className="flex justify-between items-start mb-4">
                        <div>
                          <h3 className="font-bold text-lg capitalize">{ex.venue}</h3>
                          {ex.label && <p className="text-sm text-gray-400">{ex.label}</p>}
                        </div>
                        {ex.error ? (
                          <span className="text-red-500 text-xs bg-red-500/10 px-2 py-1 rounded">Error</span>
                        ) : (
                          <span className="text-green-500 text-xs bg-green-500/10 px-2 py-1 rounded">Connected</span>
                        )}
                      </div>
                      
                      {ex.error ? (
                         <p className="text-red-400 text-sm">{ex.error}</p>
                      ) : (
                        <div className="grid grid-cols-3 gap-4">
                          <div className="bg-black/20 p-3 rounded-xl">
                            <p className="text-xs text-gray-500 mb-1">USDT</p>
                            <p className="font-mono font-bold text-lg">{ex.assets?.USDT?.toFixed(2) || '0.00'}</p>
                          </div>
                          <div className="bg-black/20 p-3 rounded-xl">
                            <p className="text-xs text-gray-500 mb-1">ETH</p>
                            <p className="font-mono font-bold text-lg">{ex.assets?.ETH?.toFixed(4) || '0.0000'}</p>
                          </div>
                          <div className="bg-black/20 p-3 rounded-xl">
                            <p className="text-xs text-gray-500 mb-1">BTC</p>
                            <p className="font-mono font-bold text-lg">{ex.assets?.BTC?.toFixed(5) || '0.00000'}</p>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Subscription History */}
            {subscriptionHistory && subscriptionHistory.length > 0 && (
              <div className="space-y-4">
                 <h2 className="text-xl font-bold flex items-center gap-2">
                  <History className="w-5 h-5 text-gray-400" />
                  Subscription History
                </h2>
                <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm text-gray-300">
                      <thead className="bg-[#1A2922] text-xs uppercase tracking-wider text-gray-400">
                        <tr>
                          <th className="px-3 py-3 font-medium">Date</th>
                          <th className="px-3 py-3 font-medium">Plan</th>
                          <th className="px-3 py-3 font-medium">Amount</th>
                          <th className="px-3 py-3 font-medium">Active Period</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1f2b26]">
                        {subscriptionHistory.map((txn) => {
                           const startDate = new Date(txn.createdAt);
                           const endDate = new Date(startDate);
                           endDate.setDate(startDate.getDate() + 30);
                           
                           return (
                            <tr key={txn._id} className="hover:bg-[#1A2922]/50 transition-colors">
                              <td className="px-3 py-3 text-gray-300">
                                {startDate.toLocaleDateString()}
                              </td>
                              <td className="px-3 py-3 font-bold text-white">
                                {txn.meta?.description?.replace('Subscription to ', '').replace(' plan', '').toUpperCase() || 'SUBSCRIPTION'}
                              </td>
                              <td className="px-3 py-3 font-mono text-red-400">
                                {txn.amount.toFixed(2)} USD
                              </td>
                              <td className="px-3 py-3 text-gray-400 text-xs">
                                {startDate.toLocaleDateString()} - {endDate.toLocaleDateString()}
                              </td>
                            </tr>
                           );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* Running Positions */}
            <div className="space-y-4">
               <h2 className="text-xl font-bold flex items-center gap-2">
                <Activity className="w-5 h-5 text-[#B6F26F]" />
                Running Positions
              </h2>

              {positionsLoading ? (
                 <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl p-8 flex justify-center items-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#B6F26F]"></div>
                    <span className="ml-3 text-gray-400">Loading live positions...</span>
                 </div>
              ) : activePositions.length === 0 ? (
                 <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl p-8 text-center">
                    <p className="text-gray-400">No active positions at the moment.</p>
                 </div>
              ) : (
                <>
                  {/* Desktop Table */}
                  <div className="hidden md:block bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm text-gray-300">
                        <thead className="bg-[#1A2922] text-xs uppercase tracking-wider text-gray-400">
                          <tr>
                            <th className="px-3 py-3 font-medium">Symbol</th>
                            <th className="px-3 py-3 font-medium">Venue</th>
                            <th className="px-3 py-3 font-medium text-right">Entry / Mark</th>
                            <th className="px-3 py-3 font-medium text-right">Size / Margin</th>
                            <th className="px-3 py-3 font-medium text-right">PnL (USDT)</th>
                            <th className="px-3 py-3 font-medium text-right">TP Target</th>
                            <th className="px-3 py-3 font-medium text-right">Time</th>
                            <th className="px-3 py-3 font-medium w-10"></th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1f2b26]">
                          {activePositions.map((o) => {
                             const isBuy = o.side?.toLowerCase() === "buy" || o.side?.toLowerCase() === "long";
                             
                             // Explicitly show venue name + label
                             const exchangeName = o.venue || 'Unknown';
                             const accountLabel = o.label ? `(${o.label})` : '';
                             const displayVenue = `${exchangeName} ${accountLabel}`.trim();

                             // Use values from backend (live exchange data)
                             const entryPrice = o.entryPrice || o.price || 0;
                             const markPrice = o.markPrice || 0;
                             const size = o.size || o.qty || 0;
                             const leverage = o.leverage || o.follower?.leverage || 1;
                             const margin = o.margin || ((entryPrice * size) / leverage);
                             const pnl = o.pnl || 0;
                             const timestamp = o.timestamp || o.createdAt || Date.now();
                             
                             let tpPrice = null;
                             if (o.follower?.takeProfitPct && entryPrice) {
                                 const pct = o.follower.takeProfitPct / 100;
                                 tpPrice = isBuy ? entryPrice * (1 + pct) : entryPrice * (1 - pct);
                             }

                             return (
                              <tr key={o._id} className="hover:bg-[#1A2922]/50 transition-colors">
                                <td className="px-3 py-3">
                                  <div className="flex flex-col gap-1">
                                    <div className="flex items-center gap-2">
                                        <span className="font-bold text-white text-base">{formatSymbol(o.symbol)}</span>
                                        <Badge color={isBuy ? "green" : "red"}>{isBuy ? "LONG" : "SHORT"}</Badge>
                                    </div>
                                    <span className="text-xs text-gray-500 bg-[#1A2922] px-2 py-0.5 rounded w-fit">
                                        {leverage}x Leverage
                                    </span>
                                  </div>
                                </td>
                                <td className="px-3 py-3 text-gray-400 uppercase font-medium">{displayVenue}</td>
                                <td className="px-3 py-3 text-right">
                                    <div className="flex flex-col">
                                        <span className="text-white font-mono">{formatNumber(entryPrice)}</span>
                                        <span className="text-xs text-gray-500">Mark: {formatNumber(markPrice)}</span>
                                    </div>
                                </td>
                                <td className="px-3 py-3 text-right">
                                    <div className="flex flex-col">
                                        <span className="text-white font-mono">{formatNumber(size, 6)}</span>
                                        <span className="text-xs text-gray-500">Mrg: ${formatNumber(margin, 2)}</span>
                                    </div>
                                </td>
                                <td className="px-3 py-3 text-right">
                                    <span className={`font-mono font-bold text-lg ${pnl >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                                        {pnl >= 0 ? '+' : ''}{formatNumber(pnl, 4)}
                                    </span>
                                </td>
                                <td className="px-3 py-3 text-right font-mono text-[#B6F26F]">{tpPrice ? formatNumber(tpPrice) : '-'}</td>
                                <td className="px-3 py-3 text-right text-gray-500 text-xs">
                                  {new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </td>
                                <td className="px-3 py-3">
                                  <div className="flex items-center gap-2 justify-end">
                                    <PositionActionModal position={o} onSuccess={fetchData} />
                                    <SharePositionModal position={o} referralCode={referralCode} userName={userName} />
                                  </div>
                                </td>
                              </tr>
                             );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Mobile Cards */}
                  <div className="md:hidden space-y-4">
                    {activePositions.map((o) => (
                      <MobilePositionCard 
                        key={o._id} 
                        o={o} 
                        referralCode={referralCode}
                        userName={userName}
                        onRefresh={fetchData}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold flex items-center gap-2">
                <Bot className="w-5 h-5 text-blue-400" />
                Active Bots
              </h2>
              <Link href="/strategies" className="text-sm text-green-500 hover:underline">
                Browse Strategies &rarr;
              </Link>
            </div>

            {bots.length === 0 ? (
              <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl p-8 text-center">
                <p className="text-gray-400 mb-4">You are not copying any strategies yet.</p>
                <Link href="/strategies" className="bg-green-600 hover:bg-green-700 text-white px-6 py-2 rounded-full font-bold transition-colors">
                  Start Copying
                </Link>
              </div>
            ) : (
              <div className="grid gap-4">
                {bots.map((bot) => (
                  <div key={bot._id} className="bg-[#15211A]/40 border border-[#E7F26F]/70 p-6 rounded-4xl hover:border-green-500/50 transition-colors">
                    <div className="flex justify-between items-start mb-4">
                      <div>
                        <h3 className="font-bold text-lg">{bot.strategy?.name || 'Unknown Strategy'}</h3>
                        <p className="text-sm text-gray-400 line-clamp-1">{bot.strategy?.description}</p>
                      </div>
                      <div className={`px-3 py-1 rounded-full text-xs font-bold ${bot.status === 'active' ? 'bg-green-500/20 text-green-500' : 'bg-yellow-500/20 text-yellow-500'}`}>
                        {bot.status.toUpperCase()}
                      </div>
                    </div>
                    <div className="flex items-center gap-4 text-sm">

                      <Link href={`/bots/${bot._id}`} className="text-green-400 hover:underline">
                        Manage Bot &rarr;
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
            </div>
          </div>

          {/* Right Sidebar: Ads */}
          <div className="space-y-8">
            <h2 className="text-xl font-bold flex items-center gap-2">
              <span className="text-yellow-400">★</span>
              Sponsored
            </h2>
            {ads.length === 0 ? (
               <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl p-6 text-center">
                  <p className="text-gray-500 text-sm">No active offers.</p>
               </div>
            ) : (
              <div className="space-y-4">
                {ads.map((ad, i) => (
                  <a 
                    key={i} 
                    href={ad.link} 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="block group"
                  >
                    <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl overflow-hidden transition-transform group-hover:scale-[1.02]">
                      <div className="h-32 bg-gray-800 relative">
                        {ad.imageUrl ? (
                            <img src={ad.imageUrl} alt={ad.title} className="w-full h-full object-cover" />
                        ) : (
                            <div className="w-full h-full flex items-center justify-center text-gray-600">No Image</div>
                        )}
                        <div className="absolute top-2 right-2 bg-black/60 px-2 py-0.5 rounded text-[10px] text-white uppercase">Ad</div>
                      </div>
                      <div className="p-4">
                        <h3 className="font-bold text-white group-hover:text-green-400 transition-colors">{ad.title}</h3>
                        <p className="text-sm text-gray-400 mt-1">{ad.description}</p>
                      </div>
                    </div>
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
