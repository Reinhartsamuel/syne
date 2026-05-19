'use client';
import { useEffect, useState } from 'react';
import { apiGet, apiPost } from '../../lib/api';
import { Copy } from 'lucide-react';
import { FullPageLoader } from '../../../src/components/ui/Loader';

export default function ReferralPage() {
  const [stats, setStats] = useState(null);
  const [referrals, setReferrals] = useState([]);
  const [pagination, setPagination] = useState({});
  const [loading, setLoading] = useState(true);
  
  // Withdrawal Form
  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawAddress, setWithdrawAddress] = useState('');
  const [withdrawNetwork, setWithdrawNetwork] = useState('BEP20');
  const [withdrawMsg, setWithdrawMsg] = useState('');

  const fetchStats = async () => {
    try {
      const res = await apiGet('/api/referral/stats');
      if (res.ok) setStats(res);
    } catch (e) {
      console.error(e);
    }
  };

  const fetchReferrals = async (page = 1) => {
    try {
      const res = await apiGet(`/api/referral/list?page=${page}`);
      if (res.ok) {
        setReferrals(res.data);
        setPagination(res.pagination);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    Promise.all([fetchStats(), fetchReferrals()]).finally(() => setLoading(false));
  }, []);

  const copyLink = () => {
    if (stats?.referralCode) {
      const link = `${window.location.origin}/register?ref=${stats.referralCode}`;
      navigator.clipboard.writeText(link);
      alert("Referral link copied!");
    }
  };

  const handleWithdraw = async (e) => {
    e.preventDefault();
    setWithdrawMsg('');
    try {
      const res = await apiPost('/api/referral/withdraw', {
        amount: Number(withdrawAmount),
        address: withdrawAddress,
        network: withdrawNetwork
      });
      
      if (res.ok) {
        setWithdrawMsg('Withdrawal requested successfully!');
        setWithdrawAmount('');
        fetchStats(); // Refresh balance
      } else {
        setWithdrawMsg(`Error: ${res.error}`);
      }
    } catch (e) {
      setWithdrawMsg(`Error: ${e.message}`);
    }
  };

  if (loading) return (
      <div className="min-h-screen flex items-center justify-center bg-strategy text-white">
        <FullPageLoader text="Loading Referral Data..." />
      </div>
  );

  return (
    <div className="min-h-content bg-strategy text-white">
      <div className="max-w-6xl mx-auto p-4 sm:p-8 space-y-8">
        <h1 className="text-3xl font-bold text-white mb-6">Referral Program</h1>
        
        {/* Stats Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="bg-[#15211A]/40 p-6 rounded-4xl border border-[#E7F26F]/70">
            <p className="text-gray-400 text-sm uppercase tracking-wider">My Code</p>
            <div className="flex flex-col gap-2 mt-2">
              {stats?.referralCode ? (
                <>
                  <p className="text-2xl font-mono font-bold text-[#B6F26F]">{stats.referralCode}</p>
                  <button 
                    onClick={copyLink}
                    className="flex items-center gap-2 text-xs text-gray-400 hover:text-[#B6F26F] transition-colors"
                  >
                    <Copy className="w-3 h-3" />
                    Copy Link
                  </button>
                </>
              ) : (
                <div className="flex flex-col items-start gap-1">
                   <p className="text-lg font-bold text-gray-500">Locked</p>
                   <a href="/dashboard/pricing" className="text-xs text-[#B6F26F] hover:text-white transition-colors border border-[#B6F26F]/30 px-2 py-1 rounded-lg bg-[#B6F26F]/10">
                      Upgrade to Pro
                   </a>
                </div>
              )}
            </div>
          </div>
          <div className="bg-[#15211A]/40 p-6 rounded-4xl border border-[#E7F26F]/70">
            <p className="text-gray-400 text-sm uppercase tracking-wider">Total Referred</p>
            <p className="text-2xl font-bold text-white mt-2">{stats?.referredCount || 0}</p>
          </div>
          <div className="bg-[#15211A]/40 p-6 rounded-4xl border border-[#E7F26F]/70">
            <p className="text-gray-400 text-sm uppercase tracking-wider">Total Earned</p>
            <p className="text-2xl font-bold text-[#B6F26F] mt-2">${Number(stats?.totalEarned || 0).toFixed(2)}</p>
          </div>
          <div className="bg-[#15211A]/40 p-6 rounded-4xl border border-[#E7F26F]/70">
            <p className="text-gray-400 text-sm uppercase tracking-wider">Earning Bal.</p>
            <p className="text-2xl font-bold text-white mt-2">${Number(stats?.referralBalance || 0).toFixed(2)}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Withdrawal Form */}
          <div className="lg:col-span-1 bg-[#15211A]/40 p-6 rounded-4xl border border-[#E7F26F]/70 h-fit">
            <h2 className="text-xl font-bold text-white mb-4">Withdraw Earnings</h2>
            <form onSubmit={handleWithdraw} className="space-y-4">
              <div>
                <label className="text-xs text-gray-400 block mb-1">Amount (Min ${stats?.minWithdrawal || 30})</label>
                <input 
                  type="number" 
                  className="w-full bg-black/30 border border-gray-700 rounded-xl p-3 text-white focus:border-[#B6F26F] outline-none"
                  value={withdrawAmount}
                  onChange={e => setWithdrawAmount(e.target.value)}
                  placeholder="0.00"
                  min={stats?.minWithdrawal || 30}
                />
              </div>
              <div>
                <label className="text-xs text-gray-400 block mb-1">Network</label>
                <select 
                  className="w-full bg-black/30 border border-gray-700 rounded-xl p-3 text-white focus:border-[#B6F26F] outline-none"
                  value={withdrawNetwork}
                  onChange={e => setWithdrawNetwork(e.target.value)}
                >
                  <option value="BEP20">USDT (BEP20)</option>
                </select>
              </div>
              <div>
                <label className="text-xs text-gray-400 block mb-1">Wallet Address</label>
                <input 
                  type="text" 
                  className="w-full bg-black/30 border border-gray-700 rounded-xl p-3 text-white focus:border-[#B6F26F] outline-none"
                  value={withdrawAddress}
                  onChange={e => setWithdrawAddress(e.target.value)}
                  placeholder="Enter address"
                />
              </div>
              
              {withdrawMsg && (
                <p className={`text-sm ${withdrawMsg.includes('Error') ? 'text-red-400' : 'text-green-400'}`}>
                  {withdrawMsg}
                </p>
              )}

              <button 
                type="submit"
                className="w-full bg-[#B6F26F] text-black font-bold py-3 rounded-xl hover:bg-[#a3d962] transition disabled:opacity-50"
                disabled={!withdrawAmount || !withdrawAddress}
              >
                Request Withdrawal
              </button>
              <p className="text-xs text-gray-500 mt-2">
                * Withdrawals are processed manually within 24 hours.
              </p>
            </form>
          </div>

          {/* Referral List */}
          <div className="lg:col-span-2 bg-[#15211A]/40 p-4 md:p-6 rounded-4xl border border-[#E7F26F]/70">
            <h2 className="text-xl font-bold text-white mb-4">Referred Users</h2>
            
            {/* Mobile Card View */}
            <div className="md:hidden flex flex-col gap-3">
              {referrals.length === 0 ? (
                <div className="text-center text-gray-500 py-8 border border-dashed border-gray-800 rounded-xl">
                  No referrals yet. Share your code!
                </div>
              ) : (
                referrals.map((ref, i) => <MobileReferralCard key={i} refUser={ref} />)
              )}
            </div>

            {/* Desktop Table View */}
            <div className="hidden md:block bg-[#15211A] border border-[#1f2b26] rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left text-gray-300">
                  <thead className="bg-[#1A2922] text-xs uppercase tracking-wider text-gray-400">
                    <tr>
                      <th className="px-3 py-3 font-medium">User</th>
                      <th className="px-3 py-3 font-medium">Joined</th>
                      <th className="px-3 py-3 font-medium">Plan</th>
                      <th className="px-3 py-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1f2b26]">
                    {referrals.length === 0 ? (
                      <tr>
                        <td colSpan="4" className="px-3 py-8 text-center text-gray-500">
                          No referrals yet. Share your code!
                        </td>
                      </tr>
                    ) : (
                      referrals.map((ref, i) => (
                        <tr key={i} className="hover:bg-[#1A2922]/50 transition-colors">
                          <td className="px-3 py-3 text-white font-mono">{ref.email}</td>
                          <td className="px-3 py-3">{new Date(ref.createdAt).toLocaleDateString()}</td>
                          <td className="px-3 py-3 capitalize">{ref.subscriptionPlan || 'None'}</td>
                          <td className="px-3 py-3">
                            <span className={`px-2 py-1 rounded text-xs ${ref.status === 'active' ? 'bg-green-900/50 text-green-400' : 'bg-red-900/50 text-red-400'}`}>
                              {ref.status}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            
            {/* Pagination */}
            {pagination.total > pagination.limit && (
               <div className="flex justify-center gap-2 mt-4">
                 <button 
                   disabled={pagination.page === 1}
                   onClick={() => fetchReferrals(pagination.page - 1)}
                   className="px-3 py-1 bg-black/30 rounded text-xs hover:bg-white/10 disabled:opacity-30"
                 >
                   Prev
                 </button>
                 <span className="text-xs self-center">Page {pagination.page}</span>
                 <button 
                   disabled={pagination.page * pagination.limit >= pagination.total}
                   onClick={() => fetchReferrals(pagination.page + 1)}
                   className="px-3 py-1 bg-black/30 rounded text-xs hover:bg-white/10 disabled:opacity-30"
                 >
                   Next
                 </button>
               </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function MobileReferralCard({ refUser }) {
  return (
    <div className="bg-[#15211A]/40 p-4 rounded-xl border border-[#E7F26F]/70">
      <div className="flex justify-between items-center mb-3">
        <span className="text-white font-mono text-sm truncate">{refUser.email}</span>
        <span className={`px-2 py-1 rounded text-xs ${refUser.status === 'active' ? 'bg-green-900/50 text-green-400' : 'bg-red-900/50 text-red-400'}`}>
          {refUser.status}
        </span>
      </div>
      <div className="flex justify-between text-xs text-gray-400">
        <div>
          <p className="text-gray-500 mb-1">Joined</p>
          <p>{new Date(refUser.createdAt).toLocaleDateString()}</p>
        </div>
        <div className="text-right">
          <p className="text-gray-500 mb-1">Plan</p>
          <p className="capitalize text-white">{refUser.subscriptionPlan || 'None'}</p>
        </div>
      </div>
    </div>
  );
}
