"use client";

import { useEffect, useMemo, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { apiGet, apiPost } from "../lib/api";
import { QRCodeCanvas } from "qrcode.react";
import { FullPageLoader, Spinner } from "../../src/components/ui/Loader";

const depositMethods = [
  { id: "USDT", label: "Crypto (USDT)" },
  { id: "BANK", label: "Bank Transfer" },
];

const networks = ["BEP20"];

function MobileTransactionCard({ tx, type }) {
  const isDeposit = type === 'deposit';
  return (
    <div className="bg-[#15211A]/40 rounded-xl border border-[#E7F26F]/70 p-4 space-y-3">
      <div className="flex justify-between items-start">
        <div className="flex flex-col">
          <span className="font-bold text-white text-lg">
            {Number(tx.amount || 0).toFixed(2)} <span className="text-xs font-normal text-gray-500">{isDeposit ? tx.currency : 'USD'}</span>
          </span>
          <span className="text-xs text-gray-500 mt-1">
            {new Date(tx.createdAt).toLocaleDateString()} {new Date(tx.createdAt).toLocaleTimeString()}
          </span>
        </div>
        <span className={`px-2 py-1 rounded-full text-xs font-bold ${
          tx.status === 'approved' ? 'bg-green-500/20 text-green-400' : 
          tx.status === 'pending' ? 'bg-yellow-500/20 text-yellow-400' : 
          'bg-red-500/20 text-red-400'
        }`}>
          {tx.status}
        </span>
      </div>
      {isDeposit && (
        <div className="flex justify-between items-center text-sm border-t border-white/5 pt-3">
          <span className="text-gray-400">Method</span>
          <span className="text-white font-medium">{tx.method}</span>
        </div>
      )}
    </div>
  );
}

function WalletContent() {
  const searchParams = useSearchParams();
  const [activeTab, setActiveTab] = useState("deposit"); // 'deposit' | 'withdraw'

  useEffect(() => {
    const tab = searchParams.get('tab');
    if (tab === 'withdraw') {
      setActiveTab('withdraw');
    }
  }, [searchParams]);

  const [loading, setLoading] = useState(true);
  const [credits, setCredits] = useState(0);
  const [currency, setCurrency] = useState("USD");
  const [exchangeRate, setExchangeRate] = useState(16000);

  // Deposit State
  const [method, setMethod] = useState("USDT");
  const [depositCurrency, setDepositCurrency] = useState("USD"); // 'USD' | 'IDR'
  const [network, setNetwork] = useState("BEP20");
  const [depositAddress, setDepositAddress] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [bankRef, setBankRef] = useState("");

  // Withdraw State
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [withdrawAddress, setWithdrawAddress] = useState("");
  const [withdrawNetwork, setWithdrawNetwork] = useState("BEP20");

  const [submitting, setSubmitting] = useState(false);
  const [okMsg, setOkMsg] = useState("");
  const [errMsg, setErrMsg] = useState("");

  const [myDeposits, setMyDeposits] = useState([]);
  const [myWithdrawals, setMyWithdrawals] = useState([]);
  const [feeHistory, setFeeHistory] = useState([]);
  const [reloadingList, setReloadingList] = useState(false);
  const [feeFilter, setFeeFilter] = useState('all'); // 'all', 'daily', 'weekly', 'monthly'

  const filteredFeeHistory = useMemo(() => {
    if (feeFilter === 'all') return feeHistory;
    const now = new Date();
    const msDay = 24 * 60 * 60 * 1000;
    return feeHistory.filter(f => {
      const d = new Date(f.createdAt);
      const diff = now - d;
      if (feeFilter === 'daily') return diff < msDay;
      if (feeFilter === 'weekly') return diff < msDay * 7;
      if (feeFilter === 'monthly') return diff < msDay * 30;
      return true;
    });
  }, [feeHistory, feeFilter]);

  /* ---------------- load wallet ---------------- */
  useEffect(() => {
    (async () => {
      try {
        const [me, config] = await Promise.all([
            apiGet("/api/wallet/me"),
            apiGet("/api/wallet/config").catch(() => ({}))
        ]);
        setCredits(me?.credits ?? 0);
        setCurrency(me?.currency ?? "USD");
        if (config?.idrRate) setExchangeRate(config.idrRate);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  /* ---------------- load deposit address ---------------- */
  useEffect(() => {
    if (activeTab !== "deposit" || method !== "USDT") return;
    (async () => {
      try {
        const res = await apiGet(`/api/wallet/deposit-address?network=${network}`);
        setDepositAddress(res?.address || "");
      } catch {
        setDepositAddress("");
      }
    })();
  }, [activeTab, method, network]);

  /* ---------------- lists ---------------- */
  async function reloadList() {
    setReloadingList(true);
    try {
      // Always fetch fees as the history table is always visible
      const feesPromise = apiGet("/api/wallet/transactions?type=fee");
      
      if (activeTab === 'deposit') {
          const [deposits, fees] = await Promise.all([
            apiGet("/api/wallet/deposits/mine"),
            feesPromise
          ]);
          setMyDeposits(Array.isArray(deposits) ? deposits : []);
          setFeeHistory(Array.isArray(fees) ? fees : []);
      } else {
          const [rows, fees] = await Promise.all([
             apiGet("/api/wallet/withdrawals/mine"),
             feesPromise
          ]);
          setMyWithdrawals(Array.isArray(rows) ? rows : []);
          setFeeHistory(Array.isArray(fees) ? fees : []);
      }
    } finally {
      setReloadingList(false);
    }
  }

  useEffect(() => {
    reloadList();
  }, [activeTab]);

  /* ---------------- submit deposit (BANK only) ---------------- */
  const canSubmitBank = useMemo(() => {
    if (method !== "BANK") return false;
    if (!amount || Number(amount) <= 0) return false;
    // For IDR (Duitku), bankRef is not required
    if (depositCurrency === 'IDR') return true;
    return !!bankRef;
  }, [method, amount, bankRef, depositCurrency]);

  async function onDepositSubmit(e) {
    e.preventDefault();
    if (method !== "BANK") return;
    setSubmitting(true);
    setErrMsg("");
    setOkMsg("");
    try {
      const res = await apiPost("/api/wallet/deposits", {
        method: "BANK",
        amount: Number(amount),
        currency: depositCurrency,
        meta: { bankRef, note },
      });

      if (res.paymentUrl) {
          window.location.href = res.paymentUrl;
          return;
      }

      setOkMsg("Deposit submitted. Waiting for admin verification.");
      setAmount("");
      setBankRef("");
      setNote("");
      reloadList();
    } catch (e) {
      setErrMsg(e.message || "Failed to submit deposit");
    } finally {
      setSubmitting(false);
    }
  }

  /* ---------------- submit withdraw ---------------- */
  async function onWithdrawSubmit(e) {
      e.preventDefault();
      setSubmitting(true);
      setErrMsg("");
      setOkMsg("");
      try {
          await apiPost("/api/wallet/withdraw", {
              amount: Number(withdrawAmount),
              address: withdrawAddress,
              network: withdrawNetwork
          });
          setOkMsg("Withdrawal request submitted.");
          setWithdrawAmount("");
          setWithdrawAddress("");
          // Refresh balance too
          const me = await apiGet("/api/wallet/me");
          setCredits(me?.credits ?? 0);
          reloadList();
      } catch (e) {
          setErrMsg(e.message || "Failed to submit withdrawal");
      } finally {
          setSubmitting(false);
      }
  }

  /* ---------------- UI ---------------- */
  return (
    <div className="bg-strategy min-h-content text-white relative overflow-hidden">
      {/* Background Elements */}
      <div className="absolute inset-0 bg-grid-pattern opacity-[0.02] bg-repeat pointer-events-none"></div>
      <div className="absolute top-[-10%] left-[-10%] w-[500px] h-[500px] bg-[#B6F26F] opacity-[0.05] blur-[150px] rounded-full pointer-events-none"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-[400px] h-[400px] bg-[#0F493D] opacity-[0.1] blur-[120px] rounded-full pointer-events-none"></div>

      <div className="container px-4 py-10 mx-auto max-w-5xl relative z-10">
        <h1 className="mb-10 text-4xl font-bold text-center">Wallet</h1>

        {/* Balance Card */}
        <div className="p-8 mb-8 bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl relative overflow-hidden shadow-[0_0_30px_rgba(182,242,111,0.05)] hover:border-[#B6F26F]/30 transition duration-500">
            <div className="absolute top-0 right-0 w-64 h-64 bg-[#B6F26F] opacity-[0.08] blur-[80px] rounded-full pointer-events-none"></div>
          <h3 className="text-xl font-bold mb-4 text-gray-300">Credit Balance</h3>
          {loading ? (
            <div className="animate-pulse h-10 w-32 bg-white/10 rounded"></div>
          ) : (
            <>
              <div className="text-5xl font-bold text-white mb-2 drop-shadow-[0_0_10px_rgba(182,242,111,0.2)]">
                {credits.toFixed(2)} <span className="text-2xl text-[#B6F26F]">credits</span>
              </div>
              <div className="text-sm text-gray-400">
                1 USD = 1 {currency}
              </div>
            </>
          )}
        </div>

        {/* Main Content Grid */}
        <div className="grid gap-8 lg:grid-cols-2">
            
            {/* LEFT COLUMN: Actions (Deposit/Withdraw) */}
            <div className="p-6 md:p-8 bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl h-fit hover:border-white/10 transition duration-300">
                
                {/* Tabs */}
                <div className="flex gap-4 mb-8 border-b border-white/10 pb-4">
                    <button 
                        onClick={() => { setActiveTab('deposit'); setErrMsg(''); setOkMsg(''); }}
                        className={`text-xl font-bold pb-2 border-b-2 transition ${activeTab === 'deposit' ? 'border-[#B6F26F] text-white' : 'border-transparent text-gray-500 hover:text-gray-300'}`}
                    >
                        Deposit
                    </button>
                    <button 
                        onClick={() => { setActiveTab('withdraw'); setErrMsg(''); setOkMsg(''); }}
                        className={`text-xl font-bold pb-2 border-b-2 transition ${activeTab === 'withdraw' ? 'border-[#B6F26F] text-white' : 'border-transparent text-gray-500 hover:text-gray-300'}`}
                    >
                        Withdraw
                    </button>
                </div>

                {/* DEPOSIT FORM */}
                {activeTab === 'deposit' && (
                    <div className="flex flex-col gap-6">
                        <label className="flex flex-col gap-2">
                            <span className="text-sm font-semibold text-gray-300">Method</span>
                            <div className="relative">
                                <select 
                                    value={method} 
                                    onChange={e => setMethod(e.target.value)}
                                    className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-white appearance-none focus:outline-none focus:border-[#B6F26F] transition cursor-pointer"
                                >
                                    {depositMethods.map(m => (
                                        <option key={m.id} value={m.id}>{m.label}</option>
                                    ))}
                                </select>
                                <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400">▼</div>
                            </div>
                        </label>

                        {method === "USDT" && (
                            <>
                                <label className="flex flex-col gap-2">
                                    <span className="text-sm font-semibold text-gray-300">Network</span>
                                    <div className="relative">
                                        <select 
                                            value={network} 
                                            onChange={e => setNetwork(e.target.value)}
                                            className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-white appearance-none focus:outline-none focus:border-[#B6F26F] transition cursor-pointer"
                                        >
                                            {networks.map(n => <option key={n} value={n}>{n}</option>)}
                                        </select>
                                        <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400">▼</div>
                                    </div>
                                </label>
                                {depositAddress ? (
                                    <div className="flex flex-col gap-6 mt-2">
                                        <div className="flex flex-col items-center gap-4 p-6 bg-white rounded-2xl w-fit mx-auto">
                                            <QRCodeCanvas value={depositAddress} size={180} bgColor="#ffffff" fgColor="#000000" level="M" includeMargin={false} />
                                        </div>
                                        <div className="flex flex-col gap-2">
                                            <label className="text-sm font-semibold text-gray-300">Your Deposit Address</label>
                                            <div className="flex gap-2">
                                                <input value={depositAddress} readOnly className="flex-1 bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-sm font-mono text-gray-300 focus:outline-none" onClick={(e) => e.target.select()} />
                                                <button type="button" onClick={() => navigator.clipboard.writeText(depositAddress)} className="px-6 py-3 rounded-xl bg-[#B6F26F] text-black font-bold hover:opacity-90 transition">Copy</button>
                                            </div>
                                        </div>
                                        <div className="p-4 bg-[#2A3F35]/30 border border-[#2A3F35] rounded-xl text-sm text-gray-400">
                                            Send <b className="text-white">USDT</b> on <b className="text-white">{network}</b> network to this address.<br />
                                            Credits will be added automatically after blockchain confirmation.
                                        </div>
                                    </div>
                                ) : (
                                    <div className="p-8 flex justify-center items-center border border-dashed border-[#2A3F35] rounded-xl">
                                        <Spinner size="lg" />
                                    </div>
                                )}
                            </>
                        )}

                        {method === "BANK" && (
                            <form onSubmit={onDepositSubmit} className="flex flex-col gap-6">
                                {/* Currency Toggle */}
                                <div className="flex flex-col gap-2">
                                    <span className="text-sm font-semibold text-gray-300">Deposit Currency</span>
                                    <div className="flex bg-[#0b1210] p-1 rounded-xl border border-[#2A3F35] w-fit">
                                        <button
                                            type="button"
                                            onClick={() => setDepositCurrency("USD")}
                                            className={`px-6 py-2 rounded-lg text-sm font-bold transition ${depositCurrency === 'USD' ? 'bg-[#B6F26F] text-black' : 'text-gray-400 hover:text-white'}`}
                                        >
                                            USD
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setDepositCurrency("IDR")}
                                            className={`px-6 py-2 rounded-lg text-sm font-bold transition ${depositCurrency === 'IDR' ? 'bg-[#B6F26F] text-black' : 'text-gray-400 hover:text-white'}`}
                                        >
                                            IDR
                                        </button>
                                    </div>
                                </div>

                                <label className="flex flex-col gap-2">
                                    <span className="text-sm font-semibold text-gray-300">Amount ({depositCurrency})</span>
                                    <input 
                                        type="number" 
                                        min={depositCurrency === 'IDR' ? 10000 : 1} 
                                        step={depositCurrency === 'IDR' ? 1 : 0.01} 
                                        value={amount} 
                                        onChange={e => setAmount(e.target.value)} 
                                        className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-white focus:outline-none focus:border-[#B6F26F] transition" 
                                        placeholder={depositCurrency === 'IDR' ? "e.g. 1500000" : "e.g. 1000"} 
                                    />
                                    {depositCurrency === 'IDR' && amount > 0 && (
                                        <div className="p-3 bg-[#B6F26F]/10 border border-[#B6F26F]/30 rounded-lg text-sm text-[#B6F26F] flex flex-col gap-1">
                                            <span className="font-bold">≈ ${(amount / exchangeRate).toFixed(2)} USD</span>
                                            <span className="text-xs opacity-70">Exchange Rate: 1 USD = Rp {exchangeRate.toLocaleString()} (Live)</span>
                                        </div>
                                    )}
                                </label>
                                
                                {depositCurrency === 'USD' ? (
                                    <>
                                        <label className="flex flex-col gap-2">
                                            <span className="text-sm font-semibold text-gray-300">Bank Reference</span>
                                            <input value={bankRef} onChange={e => setBankRef(e.target.value)} className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-white focus:outline-none focus:border-[#B6F26F] transition" placeholder="Transaction ID / Reference Number" />
                                        </label>
                                        <label className="flex flex-col gap-2">
                                            <span className="text-sm font-semibold text-gray-300">Note (optional)</span>
                                            <input value={note} onChange={e => setNote(e.target.value)} className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-white focus:outline-none focus:border-[#B6F26F] transition" placeholder="Additional details..." />
                                        </label>
                                    </>
                                ) : (
                                    <div className="p-4 bg-[#2A3F35]/30 border border-[#2A3F35] rounded-xl text-sm text-gray-400">
                                        You will be redirected to complete your payment securely via Bank Transfer / E-Wallet.
                                    </div>
                                )}
                                
                                {errMsg && <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-sm">{errMsg}</div>}
                                {okMsg && <div className="p-3 rounded-xl bg-green-500/10 border border-green-500/30 text-green-400 text-sm">{okMsg}</div>}
                                <button disabled={!canSubmitBank || submitting} type="submit" className="w-full py-3 rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] text-black font-bold text-lg hover:opacity-90 transition disabled:opacity-50 disabled:cursor-not-allowed mt-2">
                                    {submitting ? "Submitting…" : "Submit Deposit"}
                                </button>
                            </form>
                        )}
                    </div>
                )}

                {/* WITHDRAW FORM */}
                {activeTab === 'withdraw' && (
                    <form onSubmit={onWithdrawSubmit} className="flex flex-col gap-6">
                         <div className="p-4 bg-[#2A3F35]/30 border border-[#2A3F35] rounded-xl text-sm text-gray-400">
                            Withdrawals are processed manually by admin. <br/> Minimum withdrawal: $30. Only USDT BEP20 supported.
                        </div>

                        <label className="flex flex-col gap-2">
                            <span className="text-sm font-semibold text-gray-300">Amount (USD)</span>
                            <input type="number" min="30" step="0.01" value={withdrawAmount} onChange={e => setWithdrawAmount(e.target.value)} className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-white focus:outline-none focus:border-[#B6F26F] transition" placeholder="e.g. 100" />
                        </label>

                        <label className="flex flex-col gap-2">
                            <span className="text-sm font-semibold text-gray-300">Network</span>
                            <div className="relative">
                                <select 
                                    value={withdrawNetwork} 
                                    onChange={e => setWithdrawNetwork(e.target.value)}
                                    className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-white appearance-none focus:outline-none focus:border-[#B6F26F] transition cursor-pointer"
                                >
                                    <option value="BEP20">BEP20</option>
                                </select>
                                <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-gray-400">▼</div>
                            </div>
                        </label>

                        <label className="flex flex-col gap-2">
                            <span className="text-sm font-semibold text-gray-300">Wallet Address</span>
                            <input value={withdrawAddress} onChange={e => setWithdrawAddress(e.target.value)} className="w-full bg-[#0b1210] border border-[#2A3F35] rounded-xl px-4 py-3 text-white focus:outline-none focus:border-[#B6F26F] transition" placeholder="0x..." />
                        </label>

                        {errMsg && <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-sm">{errMsg}</div>}
                        {okMsg && <div className="p-3 rounded-xl bg-green-500/10 border border-green-500/30 text-green-400 text-sm">{okMsg}</div>}

                        <button disabled={submitting || !withdrawAmount || !withdrawAddress} type="submit" className="w-full py-3 rounded-full bg-gradient-to-r from-[#B6F26F] to-[#D5F26F] text-black font-bold text-lg hover:opacity-90 transition disabled:opacity-50 disabled:cursor-not-allowed mt-2">
                            {submitting ? "Submitting…" : "Request Withdrawal"}
                        </button>
                    </form>
                )}

            </div>

            {/* RIGHT COLUMN: History */}
            <div className="p-6 md:p-8 bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl h-fit hover:border-white/10 transition duration-300">
                <div className="flex items-center justify-between mb-6">
                    <h3 className="text-2xl font-bold">
                        {activeTab === 'deposit' ? 'My Deposits' : 'My Withdrawals'}
                    </h3>
                    <button onClick={reloadList} disabled={reloadingList} className="text-sm text-[#B6F26F] hover:text-white transition flex items-center gap-2">
                        {reloadingList ? <span className="animate-spin">↻</span> : <span>↻</span>}
                        {reloadingList ? "Refreshing..." : "Refresh"}
                    </button>
                </div>

                {/* Mobile List View */}
                <div className="md:hidden flex flex-col gap-4">
                  {activeTab === 'deposit' ? (
                      myDeposits.length > 0 ? myDeposits.map(d => (
                        <MobileTransactionCard key={d._id} tx={d} type="deposit" />
                      )) : <div className="text-center text-gray-500 py-8 border border-dashed border-gray-800 rounded-xl">No deposits found</div>
                  ) : (
                      myWithdrawals.length > 0 ? myWithdrawals.map(w => (
                        <MobileTransactionCard key={w._id} tx={w} type="withdrawal" />
                      )) : <div className="text-center text-gray-500 py-8 border border-dashed border-gray-800 rounded-xl">No withdrawals found</div>
                  )}
                </div>

                {/* Desktop Table View */}
                <div className="hidden md:block bg-[#15211A] border border-[#1f2b26] rounded-2xl overflow-hidden">
                    <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm text-gray-300">
                        <thead className="bg-[#1A2922] text-xs uppercase tracking-wider text-gray-400">
                            <tr>
                                <th className="px-3 py-3 font-medium">Created</th>
                                {activeTab === 'deposit' && <th className="px-3 py-3 font-medium">Method</th>}
                                <th className="px-3 py-3 font-medium">Amount</th>
                                <th className="px-3 py-3 font-medium text-right">Status</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1f2b26]">
                            {activeTab === 'deposit' ? (
                                myDeposits.length > 0 ? myDeposits.map(d => (
                                    <tr key={d._id} className="hover:bg-[#1A2922]/50 transition-colors">
                                        <td className="px-3 py-3 text-gray-300">{new Date(d.createdAt).toLocaleDateString()} <span className="text-gray-500 text-xs">{new Date(d.createdAt).toLocaleTimeString()}</span></td>
                                        <td className="px-3 py-3 font-medium">{d.method}</td>
                                        <td className="px-3 py-3 text-white font-bold">{Number(d.amount || 0).toFixed(2)} <span className="text-xs font-normal text-gray-500">{d.currency}</span></td>
                                        <td className="px-3 py-3 text-right">
                                            <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${d.status === 'approved' ? 'bg-green-500/20 text-green-400' : d.status === 'pending' ? 'bg-yellow-500/20 text-yellow-400' : 'bg-red-500/20 text-red-400'}`}>
                                                {d.status}
                                            </span>
                                        </td>
                                    </tr>
                                )) : <tr><td colSpan={4} className="px-3 py-8 text-center text-gray-500">No deposits found</td></tr>
                            ) : (
                                myWithdrawals.length > 0 ? myWithdrawals.map(w => (
                                    <tr key={w._id} className="hover:bg-[#1A2922]/50 transition-colors">
                                        <td className="px-3 py-3 text-gray-300">{new Date(w.createdAt).toLocaleDateString()} <span className="text-gray-500 text-xs">{new Date(w.createdAt).toLocaleTimeString()}</span></td>
                                        <td className="px-3 py-3 text-white font-bold">{Number(w.amount || 0).toFixed(2)} <span className="text-xs font-normal text-gray-500">USD</span></td>
                                        <td className="px-3 py-3 text-right">
                                            <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${w.status === 'approved' ? 'bg-green-500/20 text-green-400' : w.status === 'pending' ? 'bg-yellow-500/20 text-yellow-400' : 'bg-red-500/20 text-red-400'}`}>
                                                {w.status}
                                            </span>
                                        </td>
                                    </tr>
                                )) : <tr><td colSpan={3} className="px-3 py-8 text-center text-gray-500">No withdrawals found</td></tr>
                            )}
                        </tbody>
                    </table>
                    </div>
                </div>

            </div>
        </div>

        {/* PROFIT SHARE FEE HISTORY (Bottom Full Width) - Always Visible */}
        <div className="mt-8 p-6 md:p-8 bg-[#15211A]/40 border border-[#E7F26F]/70 rounded-4xl h-fit hover:border-white/10 transition duration-300">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
                <div className="flex items-center gap-4">
                    <h3 className="text-xl font-bold text-gray-300">Profit Share Fee History</h3>
                    <button onClick={reloadList} disabled={reloadingList} className="p-2 hover:bg-white/10 rounded-full transition text-gray-400">
                        <svg className={`w-5 h-5 ${reloadingList ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                    </button>
                </div>
                
                {/* Filters */}
                <div className="flex bg-[#0b1210] p-1 rounded-lg border border-white/5">
                    {['all', 'daily', 'weekly', 'monthly'].map(filter => (
                        <button
                            key={filter}
                            onClick={() => setFeeFilter(filter)}
                            className={`px-4 py-1.5 rounded-md text-sm font-medium transition ${
                                feeFilter === filter 
                                ? 'bg-[#B6F26F] text-black shadow-lg' 
                                : 'text-gray-400 hover:text-white hover:bg-white/5'
                            }`}
                        >
                            {filter.charAt(0).toUpperCase() + filter.slice(1)}
                        </button>
                    ))}
                </div>
            </div>

            {/* Mobile View (Cards) */}
            <div className="md:hidden space-y-3">
                {filteredFeeHistory.length > 0 ? filteredFeeHistory.map(f => (
                    <div key={f._id} className="bg-[#1A2922]/30 p-4 rounded-2xl border border-white/5 flex flex-col gap-3">
                        <div className="flex justify-between items-start gap-4">
                            <div className="flex flex-col gap-1 min-w-0 flex-1">
                                <span className="text-[10px] text-gray-500 uppercase tracking-wider font-bold">Strategy</span>
                                {f.strategyName ? (
                                    <span className="text-white font-semibold text-sm truncate">{f.strategyName}</span>
                                ) : (
                                    <span className="text-yellow-400/80 font-medium text-xs">Purchase Monthly/Yearly Plan</span>
                                )}
                            </div>
                            <div className="flex flex-col gap-1 items-end whitespace-nowrap">
                                <span className="text-[10px] text-gray-500 uppercase tracking-wider font-bold">Fee Deducted</span>
                                <span className="text-red-400 font-bold text-sm">{Number(f.amount || 0).toFixed(4)}</span>
                            </div>
                        </div>

                        <div className="flex justify-between items-center gap-4 border-t border-white/5 pt-3">
                            <div className="flex flex-col gap-1">
                                <span className="text-[10px] text-gray-500 uppercase tracking-wider font-bold">Exchange</span>
                                <span className="text-gray-300 font-mono text-xs uppercase bg-white/5 px-2 py-1 rounded w-fit">
                                    {f.exchangeName || '-'}
                                </span>
                            </div>
                            <div className="flex flex-col gap-1 items-end">
                                <span className="text-[10px] text-gray-500 uppercase tracking-wider font-bold">Profit</span>
                                <span className="text-green-400 font-bold text-sm">
                                    {f.meta?.profitUsd ? `+$${Number(f.meta.profitUsd).toFixed(4)}` : '-'}
                                </span>
                            </div>
                        </div>

                        <div className="text-[10px] text-gray-600 text-right">
                            {new Date(f.createdAt).toLocaleDateString()} {new Date(f.createdAt).toLocaleTimeString()}
                        </div>
                    </div>
                )) : (
                    <div className="text-center text-gray-500 py-8">No profit share fees found</div>
                )}
            </div>

            {/* Desktop View (Table) */}
            <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                    <thead>
                        <tr className="text-xs text-gray-500 border-b border-white/10">
                            <th className="py-3 font-medium">Date</th>
                            <th className="py-3 font-medium">Strategy</th>
                            <th className="py-3 font-medium">Exchange</th>
                            <th className="py-3 font-medium">Profit</th>
                            <th className="py-3 font-medium text-right">Fee Deducted</th>
                        </tr>
                    </thead>
                    <tbody className="text-sm">
                        {filteredFeeHistory.length > 0 ? filteredFeeHistory.map(f => (
                            <tr key={f._id} className="border-b border-white/5 last:border-0 hover:bg-white/5 transition">
                                <td className="py-4 text-gray-300">{new Date(f.createdAt).toLocaleDateString()} <span className="text-gray-500 text-xs">{new Date(f.createdAt).toLocaleTimeString()}</span></td>
                                <td className="py-4 text-gray-300 font-mono text-xs">
                                    {f.strategyName ? (
                                        <span className="text-white font-semibold">{f.strategyName}</span>
                                    ) : (
                                        <span className="text-yellow-400/80 font-medium">Purchase Monthly/Yearly Plan</span>
                                    )}
                                </td>
                                <td className="py-4 text-gray-400 font-mono text-xs uppercase">
                                    {f.exchangeName || '-'}
                                </td>
                                <td className="py-4 text-green-400 font-bold">
                                    {f.meta?.profitUsd ? `+$${Number(f.meta.profitUsd).toFixed(4)}` : '-'}
                                </td>
                                <td className="py-4 text-right text-red-400 font-bold">
                                    {Number(f.amount || 0).toFixed(4)}
                                </td>
                            </tr>
                        )) : <tr><td colSpan={5} className="py-8 text-center text-gray-500">No profit share fees found</td></tr>}
                    </tbody>
                </table>
            </div>
          </div>
      </div>
    </div>
  );
}

export default function WalletPage() {
  return (
    <Suspense fallback={<FullPageLoader text="Loading Wallet..." />}>
      <WalletContent />
    </Suspense>
  );
}
