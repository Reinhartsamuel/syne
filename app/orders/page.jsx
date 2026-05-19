"use client";
import { apiGet } from "../lib/api";
import { useEffect, useState } from "react";
import { FullPageLoader } from "../../src/components/ui/Loader";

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

function normalizeQtyForVenue(venue, entryQty, tpQty) {
  const v = String(venue || "").toLowerCase();
  if (v !== "okx") return tpQty || entryQty || null;
  if (!entryQty) return tpQty || null;
  if (!tpQty) return entryQty;
  if (tpQty >= 1 && entryQty < 1) return entryQty;
  return tpQty;
}

function calcPnl({ side, entryPrice, exitPrice, qty }) {
  if (!entryPrice || !exitPrice || !qty) return null;
  const isBuy = String(side || "").toLowerCase() === "buy";
  return isBuy ? (exitPrice - entryPrice) * qty : (entryPrice - exitPrice) * qty;
}

function formatDateTime(value) {
  if (!value) return { date: "-", time: "-" };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return { date: "-", time: "-" };
  return {
    date: d.toLocaleDateString(),
    time: d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  };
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

function MobileOrderCard({ o, showClosedTimes }) {
    const isBuy = o.side?.toLowerCase() === "buy";
    const sideLabel = isBuy ? "LONG" : "SHORT";
    const isEntry = o.tag?.includes("entry");
    const venue = o.follower?.exchangeAccount?.label || o.follower?.exchangeAccount?.venue || '-';
    const cexName = o.follower?.exchangeAccount?.venue || '-';
    // Use historical leverage if available, otherwise fallback to current setting
    const leverage = o.leverage || o.follower?.leverage || 1;
    
    let tpPrice = null;
    if (isEntry) {
        if (o.linkedTp && (o.linkedTp.price || o.linkedTp.filledPrice)) {
            tpPrice = o.linkedTp.price || o.linkedTp.filledPrice;
        } else if (o.follower?.takeProfitPct && (o.price || o.filledPrice)) {
            const entryPx = o.filledPrice || o.price;
            const pct = o.follower.takeProfitPct / 100;
            tpPrice = isBuy ? entryPx * (1 + pct) : entryPx * (1 - pct);
        }
    } else if (o.tag?.includes("tp") && o.price) {
        tpPrice = o.price;
    }

    // PnL & Fee Logic
    let pnlToShow = o.realizedPnl;
    let feeToShow = o.feeCharged;

    if (o.linkedTp) {
        if (o.linkedTp.realizedPnl != null) pnlToShow = o.linkedTp.realizedPnl;
        if (o.linkedTp.feeCharged != null) feeToShow = o.linkedTp.feeCharged;
    }
    
    // Fallback for fee (legacy)
    if (feeToShow == null) {
        if (o.tag?.includes('tp')) {
            feeToShow = o.profitFee || o.fee;
        } else if (o.linkedTp && (o.linkedTp.profitFee || o.linkedTp.fee)) {
            feeToShow = o.linkedTp.profitFee || o.linkedTp.fee;
        }
    }
    
    const margin = o.initialMargin || ((o.price && o.qty && leverage) ? (o.price * o.qty) / leverage : 0);
    
    const isTpClosed = o.linkedTp && ['filled', 'closed'].includes(o.linkedTp.status);
    const hasPnl = pnlToShow != null;
    const status = (isTpClosed || hasPnl) ? 'closed' : o.status;
    if (pnlToShow == null && status === 'closed' && isTpClosed) {
        const entryPx = o.filledPrice || o.price || o.linkedTp?.meta?.entryPrice;
        const exitPx = o.linkedTp?.filledPrice || o.linkedTp?.price || o.filledPrice;
        const venueId = o.follower?.exchangeAccount?.venue;
        const rawQty = o.linkedTp?.filledQty || o.filledQty || o.qty;
        const qty = normalizeQtyForVenue(venueId, o.qty, rawQty);
        const derived = calcPnl({ side: o.side, entryPrice: entryPx, exitPrice: exitPx, qty });
        if (derived != null) pnlToShow = derived;
    }
    if (feeToShow == null && status === 'closed') {
        feeToShow = 0;
    }
    const closedAt = isTpClosed
      ? (o.linkedTp.updatedAt || o.linkedTp.createdAt)
      : (hasPnl ? (o.updatedAt || o.createdAt) : (o.status === 'closed' ? (o.updatedAt || o.createdAt) : null));
    const openDt = formatDateTime(o.createdAt);
    const closeDt = formatDateTime(closedAt);

    return (
        <div className="bg-[#15211A] rounded-xl border border-[#1f2b26] p-4 space-y-3">
            <div className="flex justify-between items-start">
                <div className="flex flex-col">
                    <div className="flex items-center gap-2">
                        <span className="font-bold text-white text-lg">{formatSymbol(o.symbol)}</span>
                        <Badge color={isBuy ? "green" : "red"}>{sideLabel}</Badge>
                    </div>
                    <span className="text-xs text-gray-400 uppercase">{cexName} • {venue}</span>
                </div>
                 <Badge
                    color={
                        status === 'closed'
                        ? "gray"
                        : o.status === "filled"
                        ? "green"
                        : o.status === "canceled"
                        ? "red"
                        : "yellow"
                    }
                >
                    {status}
                </Badge>
            </div>

            <div className="grid grid-cols-2 gap-y-2 text-sm">
                <div>
                    <div className="text-gray-500 text-xs">Price</div>
                    <div className="text-white font-mono">{formatNumber(o.price, 2)}</div>
                </div>
                <div className="text-right">
                    <div className="text-gray-500 text-xs">Qty</div>
                    <div className="text-white font-mono">{formatNumber(o.qty, 6)}</div>
                </div>
                <div>
                    <div className="text-gray-500 text-xs">Margin</div>
                    <div className="text-gray-300 font-mono">{margin ? `$${formatNumber(margin, 2)}` : '-'}</div>
                </div>

                 <div>
                    <div className="text-gray-500 text-xs">TP Target</div>
                    <div className="text-[#B6F26F] font-mono">{tpPrice ? formatNumber(tpPrice, 2) : '-'}</div>
                </div>
                <div className="text-right">
                    <div className="text-gray-500 text-xs">PnL</div>
                    <div className={`font-mono ${pnlToShow > 0 ? 'text-green-400' : pnlToShow < 0 ? 'text-red-400' : 'text-gray-300'}`}>
                        {pnlToShow != null ? `$${formatNumber(pnlToShow, 4)}` : '-'}
                    </div>
                </div>
                <div>
                    {/* Spacer or additional info */}
                </div>
                <div className="text-right">
                    <div className="text-gray-500 text-xs">Fee</div>
                    <div className="text-red-400 font-mono">{feeToShow != null ? `-$${formatNumber(feeToShow, 4)}` : '-'}</div>
                </div>
            </div>

            <div className="pt-2 border-t border-[#1f2b26] flex justify-between items-center text-xs text-gray-500">
                 <div>{o.tag === 'entry' ? 'Entry' : o.tag?.includes('tp') ? 'TP' : o.tag || '-'}</div>
                 {showClosedTimes ? (
                    <div className="text-right space-y-1">
                        <div>Open: {openDt.date} {openDt.time}</div>
                        <div>Close: {closeDt.date} {closeDt.time}</div>
                    </div>
                 ) : (
                    <div>
                        {openDt.date} {openDt.time}
                    </div>
                 )}
            </div>
        </div>
    );
}

export default function Orders() {
  const [allRows, setAllRows] = useState([]); // Store all fetched data
  const [rows, setRows] = useState([]);       // Store filtered data
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all"); // all, 24h, 7d, 30d
  const [statusFilter, setStatusFilter] = useState("all"); // all, submitted, filled, closed
  const [sortConfig, setSortConfig] = useState({ key: "createdAt", direction: "desc" });
  const [stats, setStats] = useState({ todayPnl: 0, totalPnl: 0 }); // New state for PnL stats

  const handleSort = (key) => {
    let direction = "asc";
    if (sortConfig.key === key && sortConfig.direction === "asc") {
      direction = "desc";
    }
    setSortConfig({ key, direction });
  };

  const getValue = (item, key) => {
    if (key === "createdAt") return new Date(item.createdAt).getTime();
    if (key === "venue")
      return (
        item.follower?.exchangeAccount?.label ||
        item.follower?.exchangeAccount?.venue ||
        ""
      );
    if (key === "cex") return item.follower?.exchangeAccount?.venue || "";
    if (key === "margin") {
      // Use historical leverage if available, otherwise fallback to current setting
      const leverage = item.leverage || item.follower?.leverage || 1;
      return item.initialMargin || (item.price && item.qty ? (item.price * item.qty) / leverage : 0);
    }
    if (key === "status") {
      if (item.linkedTp && ['filled', 'closed'].includes(item.linkedTp.status)) return 'closed';
      return item.status;
    }
    return item[key];
  };

  useEffect(() => {
    Promise.all([
      apiGet("/api/orders"),
      apiGet("/api/orders/profit-logs").catch(() => []),
      apiGet("/api/orders/stats").catch(() => ({ todayPnl: 0, totalPnl: 0 }))
    ])
      .then(([ordersData, logsData, statsData]) => {
        setStats(statsData);
        const processed = [...ordersData].sort(
          (a, b) =>
            new Date(a.createdAt) - new Date(b.createdAt) ||
            a._id.localeCompare(b._id)
        );
        const entryMap = {};
        const links = {};
        const hiddenTpIds = new Set();
        
        const findFee = (order) => {
           if (!logsData || !logsData.length) return null;
           if (order.status !== 'filled') return null;
           const orderTime = new Date(order.updatedAt || order.createdAt).getTime();
           const fid = order.follower?._id || order.follower;
           
           let best = null;
           let minDiff = Infinity;
           
           for (const log of logsData) {
             const logFid = log.follower?._id || log.follower;
             if (logFid !== fid) continue;
             
             const logTime = new Date(log.createdAt).getTime();
             const diff = Math.abs(logTime - orderTime);
             
             if (diff < 10 * 60 * 1000) {
                if (diff < minDiff) {
                  minDiff = diff;
                  best = log;
                }
             }
           }
           return best ? best.feeCharged : null;
        };

        for (const order of processed) {
          const fid = order.follower?._id || order.follower;
          const key = `${fid}:${order.symbol}`;
          const isEntry = order.tag?.includes('entry');
          const isTp = order.tag?.includes('tp');
          
          if (isEntry) {
            entryMap[key] = order;
          } else if (isTp && entryMap[key]) {
            links[entryMap[key]._id] = order;
            hiddenTpIds.add(order._id);
          }
          
          if (isTp && order.status === 'filled') {
             order.fee = findFee(order);
          }
        }

        const final = processed
          .filter(r => !hiddenTpIds.has(r._id))
          .map(r => ({
            ...r,
            linkedTp: r.linkedTp || links[r._id]
          }))
          .reverse();
        
        setAllRows(final);
        setRows(final);
      })
      .catch((e) => alert(e))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!allRows.length) return;

    const now = Date.now();
    let result = [...allRows];

    if (filter === "24h") {
      const cutoff = now - 24 * 60 * 60 * 1000;
      result = result.filter((r) => new Date(r.createdAt).getTime() > cutoff);
    } else if (filter === "7d") {
      const cutoff = now - 7 * 24 * 60 * 60 * 1000;
      result = result.filter((r) => new Date(r.createdAt).getTime() > cutoff);
    } else if (filter === "30d") {
      const cutoff = now - 30 * 24 * 60 * 60 * 1000;
      result = result.filter((r) => new Date(r.createdAt).getTime() > cutoff);
    }

    if (statusFilter !== "all") {
      result = result.filter((r) => {
        const hasPnl = r.realizedPnl != null || (r.linkedTp && r.linkedTp.realizedPnl != null);
        const isTpClosed = r.linkedTp && ['filled', 'closed'].includes(r.linkedTp.status);
        const isClosed = isTpClosed || hasPnl || r.status === 'closed';
        const isFilled = r.status === "filled";
        
        if (statusFilter === "submitted") {
          return r.status === "submitted" || r.status === "open";
        }
        if (statusFilter === "filled") {
          return isFilled && !isClosed;
        }
        if (statusFilter === "closed") {
          return isClosed;
        }
        if (statusFilter === "canceled") {
          return r.status === "canceled";
        }
        return true;
      });
    }

    result.sort((a, b) => {
      const aVal = getValue(a, sortConfig.key);
      const bVal = getValue(b, sortConfig.key);

      if (aVal < bVal) return sortConfig.direction === "asc" ? -1 : 1;
      if (aVal > bVal) return sortConfig.direction === "asc" ? 1 : -1;
      return 0;
    });

    setRows(result);
  }, [filter, statusFilter, allRows, sortConfig]);

  return (
    <div className="bg-general min-h-content">
      <div className="container mx-auto px-4 py-10">
        
        {/* PnL Stats Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-10">
            {/* Today's PnL */}
            <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl p-8 relative overflow-hidden">
                <div className="absolute top-0 right-0 w-48 h-48 bg-[#B6F26F] opacity-[0.05] blur-[60px] rounded-full pointer-events-none"></div>
                <div className="relative z-10 flex justify-between items-end">
                    <div>
                        <div className="text-gray-400 text-sm font-semibold tracking-wider uppercase mb-2">Today's PnL</div>
                        <div className={`text-4xl font-bold font-mono ${stats.todayPnl >= 0 ? 'text-[#B6F26F]' : 'text-red-400'}`}>
                            {stats.todayPnl >= 0 ? '+' : ''}{formatNumber(stats.todayPnl, 4)} <span className="text-xl text-gray-500 font-normal">USD</span>
                        </div>
                    </div>
                    <div className="text-[#B6F26F]/20">
                        <svg className="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
                        </svg>
                    </div>
                </div>
            </div>

            {/* Cumulative PnL */}
            <div className="bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl p-8 relative overflow-hidden">
                <div className="absolute bottom-0 left-0 w-48 h-48 bg-[#0F493D] opacity-[0.1] blur-[60px] rounded-full pointer-events-none"></div>
                <div className="relative z-10 flex justify-between items-end">
                    <div>
                        <div className="text-gray-400 text-sm font-semibold tracking-wider uppercase mb-2">Cumulative PnL</div>
                        <div className={`text-4xl font-bold font-mono ${stats.totalPnl >= 0 ? 'text-[#B6F26F]' : 'text-red-400'}`}>
                            {stats.totalPnl >= 0 ? '+' : ''}{formatNumber(stats.totalPnl, 4)} <span className="text-xl text-gray-500 font-normal">USD</span>
                        </div>
                    </div>
                    <div className="text-[#B6F26F]/20">
                         <svg className="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                        </svg>
                    </div>
                </div>
            </div>
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between mb-8 gap-4">
          <div className="text-3xl font-bold text-white">Order History</div>
          
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 w-full md:w-auto">
            <div className="flex space-x-2 bg-[#15211A] p-1 rounded-lg border border-[#1f2b26] w-full sm:w-auto overflow-x-auto">
              {['all', 'submitted', 'filled', 'closed', 'canceled'].map(f => (
                <button
                  key={f}
                  onClick={() => setStatusFilter(f)}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                    statusFilter === f 
                      ? 'bg-[#B6F26F] text-black' 
                      : 'text-gray-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  {f === 'all' ? 'All Status' : f.charAt(0).toUpperCase() + f.slice(1)}
                </button>
              ))}
            </div>

            <div className="flex space-x-2 bg-[#15211A] p-1 rounded-lg border border-[#1f2b26] w-full sm:w-auto overflow-x-auto">
              {['all', '24h', '7d', '30d'].map(f => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                    filter === f 
                      ? 'bg-[#B6F26F] text-black' 
                      : 'text-gray-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  {f === 'all' ? 'All Time' : f.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>

        {loading ? (
            <div className="min-h-[50vh] flex items-center justify-center">
                <FullPageLoader text="Loading orders..." />
            </div>
        ) : rows.length === 0 ? (
            <div className="p-10 text-center text-gray-400 bg-[#15211A] rounded-2xl border border-[#1f2b26]">No orders found</div>
        ) : (
            <>
                {/* Desktop View */}
                <div className="hidden md:block w-full overflow-hidden rounded-2xl border border-[#1f2b26] bg-[#15211A]">
                    <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left text-gray-300">
                        <thead className="bg-[#1A2922] text-xs uppercase tracking-wider text-gray-400">
                        <tr>
                            <th
                            className="px-3 py-3 font-medium cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("cex")}
                            >
                            EXCHANGE{" "}
                            {sortConfig.key === "cex" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th
                            className="px-3 py-3 font-medium cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("createdAt")}
                            >
                            Time{" "}
                            {sortConfig.key === "createdAt" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th
                            className="px-3 py-3 font-medium cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("venue")}
                            >
                            Venue{" "}
                            {sortConfig.key === "venue" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th
                            className="px-3 py-3 font-medium cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("symbol")}
                            >
                            Symbol{" "}
                            {sortConfig.key === "symbol" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th
                            className="px-3 py-3 font-medium cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("side")}
                            >
                            Side{" "}
                            {sortConfig.key === "side" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th
                            className="px-3 py-3 font-medium cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("tag")}
                            >
                            Type{" "}
                            {sortConfig.key === "tag" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th
                            className="px-3 py-3 font-medium text-right cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("price")}
                            >
                            Price{" "}
                            {sortConfig.key === "price" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th
                            className="px-3 py-3 font-medium text-right cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("qty")}
                            >
                            Qty{" "}
                            {sortConfig.key === "qty" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th
                            className="px-3 py-3 font-medium text-right cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("margin")}
                            >
                            Margin{" "}
                            {sortConfig.key === "margin" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                            <th className="px-3 py-3 font-medium text-right">TP</th>
                            <th className="px-3 py-3 font-medium text-right">PnL</th>
                            <th className="px-3 py-3 font-medium text-right">Fee</th>
                            <th
                            className="px-3 py-3 font-medium cursor-pointer hover:text-white select-none"
                            onClick={() => handleSort("status")}
                            >
                            State{" "}
                            {sortConfig.key === "status" &&
                                (sortConfig.direction === "asc" ? "↑" : "↓")}
                            </th>
                        </tr>
                        </thead>

                        <tbody className="divide-y divide-[#1f2b26]">
                        {rows.map((o) => {
                            const isBuy = o.side?.toLowerCase() === "buy";
                            const sideLabel = isBuy ? "LONG" : "SHORT";
                            const isEntry = o.tag?.includes("entry");
                            const venue = o.follower?.exchangeAccount?.label || o.follower?.exchangeAccount?.venue || '-';
                            const cexName = o.follower?.exchangeAccount?.venue || '-';
                            const leverage = o.leverage || o.follower?.leverage || 1;
                            const isClosedView = statusFilter === "closed";
                            
                            let pnlToShow = o.realizedPnl;
                            let feeToShow = o.feeCharged;

                            if (o.linkedTp) {
                                if (o.linkedTp.realizedPnl != null) pnlToShow = o.linkedTp.realizedPnl;
                                if (o.linkedTp.feeCharged != null) feeToShow = o.linkedTp.feeCharged;
                            }

                            // Fallback for fee (legacy)
                            if (feeToShow == null) {
                                if (o.tag?.includes('tp')) {
                                    feeToShow = o.profitFee || o.fee;
                                } else if (o.linkedTp && (o.linkedTp.profitFee || o.linkedTp.fee)) {
                                    feeToShow = o.linkedTp.profitFee || o.linkedTp.fee;
                                }
                            }

                            const isTpClosed = o.linkedTp && ['filled', 'closed'].includes(o.linkedTp.status);
                            const hasPnl = pnlToShow != null;
                            const effectiveStatus = (isTpClosed || hasPnl || o.status === 'closed') ? 'closed' : o.status;
                            if (pnlToShow == null && effectiveStatus === 'closed' && isTpClosed) {
                                const entryPx = o.filledPrice || o.price || o.linkedTp?.meta?.entryPrice;
                                const exitPx = o.linkedTp?.filledPrice || o.linkedTp?.price || o.filledPrice;
                                const venueId = o.follower?.exchangeAccount?.venue;
                                const rawQty = o.linkedTp?.filledQty || o.filledQty || o.qty;
                                const qty = normalizeQtyForVenue(venueId, o.qty, rawQty);
                                const derived = calcPnl({ side: o.side, entryPrice: entryPx, exitPrice: exitPx, qty });
                                if (derived != null) pnlToShow = derived;
                            }
                            if (feeToShow == null && effectiveStatus === 'closed') {
                                feeToShow = 0;
                            }
                            const closedAt = isTpClosed
                              ? (o.linkedTp.updatedAt || o.linkedTp.createdAt)
                              : (hasPnl ? (o.updatedAt || o.createdAt) : (o.status === 'closed' ? (o.updatedAt || o.createdAt) : null));
                            const openDt = formatDateTime(o.createdAt);
                            const closeDt = formatDateTime(closedAt);

                            let tpPrice = null;
                            if (isEntry) {
                                if (o.linkedTp && (o.linkedTp.price || o.linkedTp.filledPrice)) {
                                    tpPrice = o.linkedTp.price || o.linkedTp.filledPrice;
                                } else if (o.price || o.filledPrice) {
                                    // Fallback: meta.tpOffsetPct > follower.takeProfitPct > default 0.002 (0.2%)
                                    let pct = 0.002;
                                    if (o.meta?.tpOffsetPct != null) {
                                        pct = o.meta.tpOffsetPct;
                                    } else if (o.follower?.takeProfitPct != null) {
                                        pct = o.follower.takeProfitPct / 100;
                                    }
                                    const entryPx = o.filledPrice || o.price;
                                    tpPrice = isBuy ? entryPx * (1 + pct) : entryPx * (1 - pct);
                                }
                            } else if (o.tag?.includes("tp") && o.price) {
                                tpPrice = o.price;
                            }

                            const margin = o.initialMargin || ((o.price && o.qty && leverage) ? (o.price * o.qty) / leverage : 0);

                            return (
                            <tr
                                key={o._id}
                                className="hover:bg-[#1A2922]/50 transition-colors"
                            >
                                <td className="px-3 py-3 font-medium text-white uppercase">
                                {cexName}
                                </td>
                                <td className="px-3 py-3 whitespace-nowrap">
                                {isClosedView ? (
                                    <div className="space-y-1">
                                        <div>
                                            <div className="text-gray-500 text-[10px]">Open</div>
                                            <div className="text-white">{openDt.time}</div>
                                            <div className="text-xs text-gray-500">{openDt.date}</div>
                                        </div>
                                        <div>
                                            <div className="text-gray-500 text-[10px]">Close</div>
                                            <div className="text-white">{closeDt.time}</div>
                                            <div className="text-xs text-gray-500">{closeDt.date}</div>
                                        </div>
                                    </div>
                                ) : (
                                    <>
                                        <div className="text-white">{openDt.time}</div>
                                        <div className="text-xs text-gray-500">{openDt.date}</div>
                                    </>
                                )}
                                </td>

                                <td className="px-3 py-3 font-medium text-gray-400 uppercase">
                                {venue}
                                </td>

                                <td className="px-3 py-3 font-medium text-white">
                                {formatSymbol(o.symbol)}
                                </td>

                                <td className="px-3 py-3">
                                <Badge color={isBuy ? "green" : "red"}>
                                    {sideLabel}
                                </Badge>
                                </td>

                                <td className="px-3 py-3 capitalize text-gray-400">
                                {o.tag === 'entry' ? 'Entry' : 
                                    o.tag?.includes('tp') ? 'TP' : 
                                    o.tag?.includes('sl') ? 'SL' : 
                                    o.tag || '-'}
                                </td>

                                <td className="px-3 py-3 text-right font-mono text-white">
                                {formatNumber(o.price, 2)}
                                </td>

                                <td className="px-3 py-3 text-right font-mono text-gray-300">
                                {formatNumber(o.qty, 6)}
                                </td>

                                <td className="px-3 py-3 text-right font-mono text-gray-300">
                                {margin ? `$${formatNumber(margin, 2)}` : '-'}
                                </td>
                                

                                <td className="px-3 py-3 text-right font-mono text-[#B6F26F]">
                                {tpPrice ? formatNumber(tpPrice, 2) : '-'}
                                </td>

                                <td className="px-3 py-3 text-right font-mono">
                                    <span className={pnlToShow > 0 ? 'text-green-400' : pnlToShow < 0 ? 'text-red-400' : 'text-gray-500'}>
                                        {pnlToShow != null ? `$${formatNumber(pnlToShow, 4)}` : '-'}
                                    </span>
                                </td>

                                <td className="px-3 py-3 text-right font-mono text-gray-300">
                                {feeToShow != null ? (
                                    <span className="text-red-400">-${formatNumber(feeToShow, 4)}</span>
                                ) : (
                                    '-'
                                )}
                                </td>

                                <td className="px-3 py-3">
                                <Badge
                                    color={
                                    effectiveStatus === 'closed'
                                        ? "gray"
                                        : o.status === "filled"
                                        ? "green"
                                        : o.status === "canceled"
                                        ? "red"
                                        : "yellow"
                                    }
                                >
                                    {effectiveStatus}
                                </Badge>
                                </td>
                            </tr>
                            );
                        })}
                        </tbody>
                    </table>
                    </div>
                </div>

                {/* Mobile View */}
                <div className="md:hidden flex flex-col gap-4">
                    {rows.map(o => <MobileOrderCard key={o._id} o={o} showClosedTimes={statusFilter === "closed"} />)}
                </div>
            </>
        )}
      </div>
    </div>
  );
}
