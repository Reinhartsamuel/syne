'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiGet, apiPost, apiPut } from '../lib/api';

export default function AdminDashboard() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState('config');
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState(null);

  useEffect(() => {
    apiGet('/api/auth/me')
      .then(user => {
        if (!user || user.role !== 'admin') {
          router.replace('/');
        } else {
          setMe(user);
          setLoading(false);
        }
      })
      .catch(() => router.replace('/'));
  }, [router]);

  if (loading) return <div className="p-8 text-white">Loading Admin...</div>;

  return (
    <div className="max-w-6xl mx-auto p-4 md:p-6 text-white">
      <h1 className="text-xl md:text-2xl font-bold mb-6">Admin Dashboard</h1>
      
      <div className="flex gap-2 md:gap-4 mb-6 border-b border-gray-700 pb-2 overflow-x-auto whitespace-nowrap scrollbar-hide">
        {['config', 'wallet', 'users', 'strategies', 'deposits', 'withdrawals'].map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-3 py-1.5 md:px-4 md:py-2 rounded capitalize text-sm md:text-base ${
              activeTab === tab 
                ? 'bg-emerald-600 text-white' 
                : 'bg-gray-800 text-gray-400 hover:bg-gray-700'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      <div className="bg-gray-900 p-4 md:p-6 rounded border border-gray-800">
        {activeTab === 'config' && <ConfigTab />}
        {activeTab === 'wallet' && <WalletTab />}
        {activeTab === 'users' && <UsersTab />}
        {activeTab === 'strategies' && <StrategiesTab />}
        {activeTab === 'deposits' && <DepositsTab />}
        {activeTab === 'withdrawals' && <WithdrawalsTab />}
      </div>
    </div>
  );
}

function WithdrawalsTab() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadItems();
  }, []);

  async function loadItems() {
    try {
      const res = await apiGet('/api/admin/withdrawals?status=pending'); // or all
      if (res.ok) setItems(res.data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  async function handleApprove(id) {
    const txHash = prompt('Enter Transaction Hash:');
    if (!txHash) return;
    try {
      await apiPost(`/api/admin/withdrawals/${id}/approve`, { txHash });
      loadItems();
    } catch (e) {
      alert(e.message);
    }
  }

  async function handleReject(id) {
    const reason = prompt('Enter Rejection Reason:');
    if (!reason) return;
    try {
      await apiPost(`/api/admin/withdrawals/${id}/reject`, { note: reason });
      loadItems();
    } catch (e) {
      alert(e.message);
    }
  }

  if (loading) return <div>Loading...</div>;

  return (
    <div>
      <h2 className="text-xl mb-4">Pending Withdrawals</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left text-gray-400">
          <thead className="bg-black/20 uppercase text-xs">
            <tr>
              <th className="px-4 py-2">User</th>
              <th className="px-4 py-2">Amount</th>
              <th className="px-4 py-2">Address</th>
              <th className="px-4 py-2">Date</th>
              <th className="px-4 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map(item => (
              <tr key={item._id} className="border-b border-gray-800">
                <td className="px-4 py-2">{item.user?.email}</td>
                <td className="px-4 py-2 text-green-400">${item.amount}</td>
                <td className="px-4 py-2 font-mono text-xs">
                  {item.network}: {item.address}
                </td>
                <td className="px-4 py-2">{new Date(item.createdAt).toLocaleString()}</td>
                <td className="px-4 py-2 space-x-2">
                  <button onClick={() => handleApprove(item._id)} className="text-green-400 hover:underline">Approve</button>
                  <button onClick={() => handleReject(item._id)} className="text-red-400 hover:underline">Reject</button>
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr><td colSpan="5" className="p-4 text-center">No pending withdrawals</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ConfigTab() {
  const [config, setConfig] = useState({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadConfig();
  }, []);

  async function loadConfig() {
    const res = await apiGet('/api/admin/config');
    if (res.ok) {
      // Transform decimals to percentages for display (0.25 -> 25)
      const data = { ...res.data };
      if (data.basicFeePct) data.basicFeePct = data.basicFeePct * 100;
      if (data.proFeePct) data.proFeePct = data.proFeePct * 100;
      if (data.referralRewardPct) data.referralRewardPct = data.referralRewardPct * 100;
      
      // Ensure arrays/objects
      if (!data.ads) data.ads = [];
      if (!data.pricing) data.pricing = {};
      
      setConfig(data);
    }
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    try {
      // Transform percentages back to decimals (25 -> 0.25)
      const payload = { ...config };
      if (payload.basicFeePct) payload.basicFeePct = Number(payload.basicFeePct) / 100;
      if (payload.proFeePct) payload.proFeePct = Number(payload.proFeePct) / 100;
      if (payload.referralRewardPct) payload.referralRewardPct = Number(payload.referralRewardPct) / 100;

      await apiPost('/api/admin/config', payload);
      alert('Saved successfully');
    } catch (err) {
      alert('Error saving: ' + err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSave} className="space-y-8">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div>
          <label className="block text-sm text-gray-400 mb-1">Basic User Fee (%)</label>
          <div className="relative">
            <input
              type="number" step="0.1"
              value={config.basicFeePct || ''}
              onChange={e => setConfig({ ...config, basicFeePct: e.target.value })}
              className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white pr-8"
              placeholder="25"
            />
            <span className="absolute right-3 top-2 text-gray-500">%</span>
          </div>
        </div>
        <div>
          <label className="block text-sm text-gray-400 mb-1">Pro User Fee (%)</label>
          <div className="relative">
            <input
              type="number" step="0.1"
              value={config.proFeePct || ''}
              onChange={e => setConfig({ ...config, proFeePct: e.target.value })}
              className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white pr-8"
              placeholder="15"
            />
            <span className="absolute right-3 top-2 text-gray-500">%</span>
          </div>
        </div>
        <div>
           <label className="block text-sm text-gray-400 mb-1">Referral Reward (% of fee)</label>
           <div className="relative">
             <input
               type="number" step="0.1"
               value={config.referralRewardPct || ''}
               onChange={e => setConfig({ ...config, referralRewardPct: e.target.value })}
               className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white pr-8"
               placeholder="1"
             />
             <span className="absolute right-3 top-2 text-gray-500">%</span>
           </div>
        </div>
        <div>
           <label className="block text-sm text-gray-400 mb-1">Min Withdrawal ($)</label>
           <div className="relative">
             <input
               type="number"
               value={config.minWithdrawalAmount || ''}
               onChange={e => setConfig({ ...config, minWithdrawalAmount: e.target.value })}
               className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white pr-8"
               placeholder="10"
             />
             <span className="absolute right-3 top-2 text-gray-500">$</span>
           </div>
        </div>
        <div>
           <label className="block text-sm text-gray-400 mb-1">IDR Rate (1 USD = ? IDR)</label>
           <div className="relative">
             <input
               type="number"
               value={config.idrRate || ''}
               onChange={e => setConfig({ ...config, idrRate: e.target.value })}
               className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white pr-8"
               placeholder="16000"
             />
             <span className="absolute right-3 top-2 text-gray-500">Rp</span>
           </div>
        </div>
      </div>

      <div className="border-t border-gray-800 pt-6">
        <h3 className="text-lg font-bold mb-4">Duitku Payment Gateway</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
           <div>
              <label className="block text-sm text-gray-400 mb-1">Merchant Code</label>
              <input
                type="text"
                value={config.duitkuMerchantCode || ''}
                onChange={e => setConfig({ ...config, duitkuMerchantCode: e.target.value })}
                className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white"
                placeholder="DXXXX"
              />
           </div>
           <div>
              <label className="block text-sm text-gray-400 mb-1">API Key</label>
              <input
                type="password"
                value={config.duitkuApiKey || ''}
                onChange={e => setConfig({ ...config, duitkuApiKey: e.target.value })}
                className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white"
                placeholder="API Key"
              />
           </div>
           <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.duitkuEnabled || false}
                    onChange={e => setConfig({ ...config, duitkuEnabled: e.target.checked })}
                    className="w-4 h-4 rounded bg-gray-800 border-gray-700"
                  />
                  <span className="text-sm text-gray-300">Enable Duitku</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={config.duitkuSandbox || false}
                    onChange={e => setConfig({ ...config, duitkuSandbox: e.target.checked })}
                    className="w-4 h-4 rounded bg-gray-800 border-gray-700"
                  />
                  <span className="text-sm text-gray-300">Sandbox Mode</span>
              </label>
           </div>
        </div>
      </div>

      <div className="border-t border-gray-800 pt-6">
        <h3 className="text-lg font-bold mb-4">Ads Configuration</h3>
        <AdsEditor 
          ads={config.ads} 
          onChange={val => setConfig({ ...config, ads: val })} 
        />
      </div>

      <div className="border-t border-gray-800 pt-6">
        <h3 className="text-lg font-bold mb-4">Pricing Plans</h3>
        <PricingEditor 
          pricing={config.pricing} 
          onChange={val => setConfig({ ...config, pricing: val })} 
        />
      </div>

      <button
        type="submit"
        disabled={saving}
        className="px-6 py-2 bg-emerald-600 hover:bg-emerald-500 rounded text-white font-medium w-full md:w-auto"
      >
        {saving ? 'Saving...' : 'Save Configuration'}
      </button>
    </form>
  );
}

function AdsEditor({ ads, onChange }) {
  const list = Array.isArray(ads) ? ads : [];

  const addAd = () => {
    onChange([...list, { id: 'ad_' + Date.now(), title: '', imageUrl: '', link: '', position: 'bottom', active: true }]);
  };

  const updateAd = (index, field, val) => {
    const next = [...list];
    next[index] = { ...next[index], [field]: val };
    onChange(next);
  };

  const removeAd = (index) => {
    const next = [...list];
    next.splice(index, 1);
    onChange(next);
  };

  return (
    <div className="space-y-4">
      {list.map((ad, i) => (
        <div key={i} className="bg-gray-800/50 p-4 rounded border border-gray-700 flex flex-col gap-3">
          <div className="flex flex-col md:flex-row gap-4">
             <div className="flex-1">
               <label className="text-xs text-gray-500">Title</label>
               <input 
                 className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                 value={ad.title || ''} onChange={e => updateAd(i, 'title', e.target.value)} 
               />
             </div>
             <div className="flex-1">
               <label className="text-xs text-gray-500">Position</label>
               <select 
                  className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                  value={ad.position || 'bottom'} onChange={e => updateAd(i, 'position', e.target.value)}
               >
                 <option value="bottom">Bottom Banner</option>
                 <option value="sidebar">Sidebar</option>
                 <option value="top">Top Banner</option>
               </select>
             </div>
             <div className="w-full md:w-24">
               <label className="text-xs text-gray-500">Active</label>
               <select 
                  className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                  value={ad.active ? 'yes' : 'no'} onChange={e => updateAd(i, 'active', e.target.value === 'yes')}
               >
                 <option value="yes">Yes</option>
                 <option value="no">No</option>
               </select>
             </div>
          </div>
          <div className="flex flex-col md:flex-row gap-4">
             <div className="flex-1">
               <label className="text-xs text-gray-500">Image URL</label>
               <input 
                 className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                 value={ad.imageUrl || ''} onChange={e => updateAd(i, 'imageUrl', e.target.value)} 
               />
             </div>
             <div className="flex-1">
               <label className="text-xs text-gray-500">Link URL</label>
               <input 
                 className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                 value={ad.link || ''} onChange={e => updateAd(i, 'link', e.target.value)} 
               />
             </div>
          </div>
          <button type="button" onClick={() => removeAd(i)} className="text-red-400 text-xs hover:underline self-end">
            Remove Ad
          </button>
        </div>
      ))}
      <button type="button" onClick={addAd} className="bg-gray-800 hover:bg-gray-700 border border-gray-600 text-sm px-4 py-2 rounded">
        + Add New Ad
      </button>
    </div>
  );
}

function PricingEditor({ pricing, onChange }) {
  // Ensure pricing structure
  const plans = Array.isArray(pricing?.plans) ? pricing.plans : (Array.isArray(pricing) ? pricing : []);
  // Fees might be stored in pricing object too, but we mainly care about plans array here
  
  const updatePlans = (newPlans) => {
    // Preserve other keys if pricing is object
    if (!Array.isArray(pricing) && typeof pricing === 'object') {
      onChange({ ...pricing, plans: newPlans });
    } else {
      onChange({ plans: newPlans }); // default structure
    }
  };

  const addPlan = () => {
    updatePlans([...plans, { 
      id: 'plan_' + Date.now(), 
      name: 'New Plan', 
      price: 10, 
      interval: 'month', 
      features: [], 
      cta: 'Subscribe' 
    }]);
  };

  const updatePlan = (index, field, val) => {
    const next = [...plans];
    next[index] = { ...next[index], [field]: val };
    updatePlans(next);
  };

  const removePlan = (index) => {
    const next = [...plans];
    next.splice(index, 1);
    updatePlans(next);
  };

  const updateFeatures = (planIndex, features) => {
    updatePlan(planIndex, 'features', features);
  };

  return (
    <div className="space-y-6">
      {plans.map((plan, i) => (
        <div key={i} className="bg-gray-800/50 p-4 rounded border border-gray-700 flex flex-col gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
             <div className="col-span-1">
               <label className="text-xs text-gray-500">Plan Name</label>
               <input 
                 className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                 value={plan.name || ''} onChange={e => updatePlan(i, 'name', e.target.value)} 
               />
             </div>
             <div className="col-span-1">
               <label className="text-xs text-gray-500">ID (slug)</label>
               <input 
                 className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                 value={plan.id || ''} onChange={e => updatePlan(i, 'id', e.target.value)} 
               />
             </div>
             <div className="col-span-1">
               <label className="text-xs text-gray-500">Price ($)</label>
               <input 
                 type="number"
                 className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                 value={plan.price || 0} onChange={e => updatePlan(i, 'price', Number(e.target.value))} 
               />
             </div>
             <div className="col-span-1">
               <label className="text-xs text-gray-500">Interval</label>
               <select 
                  className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
                  value={plan.interval || 'month'} onChange={e => updatePlan(i, 'interval', e.target.value)}
               >
                 <option value="month">Month</option>
                 <option value="year">Year</option>
               </select>
             </div>
          </div>
          
          <div>
            <label className="text-xs text-gray-500">Description</label>
            <input 
               className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
               value={plan.description || ''} onChange={e => updatePlan(i, 'description', e.target.value)} 
            />
          </div>

          <div>
            <label className="text-xs text-gray-500">Button Text (CTA)</label>
            <input 
               className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm"
               value={plan.cta || ''} onChange={e => updatePlan(i, 'cta', e.target.value)} 
               placeholder="Subscribe Now"
            />
          </div>

          <div>
            <label className="text-xs text-gray-500 mb-2 block">Features (one per line)</label>
            <textarea
               rows={4}
               className="w-full bg-gray-900 border border-gray-700 rounded p-2 text-sm font-mono"
               value={(plan.features || []).join('\n')}
               onChange={e => updateFeatures(i, e.target.value.split('\n'))}
               placeholder="Feature 1&#10;Feature 2&#10;Feature 3"
            />
          </div>

          <button type="button" onClick={() => removePlan(i)} className="text-red-400 text-xs hover:underline self-end">
            Remove Plan
          </button>
        </div>
      ))}
      <button type="button" onClick={addPlan} className="bg-gray-800 hover:bg-gray-700 border border-gray-600 text-sm px-4 py-2 rounded">
        + Add New Plan
      </button>
    </div>
  );
}

function UsersTab() {
  const [users, setUsers] = useState([]);
  const [search, setSearch] = useState('');

  useEffect(() => {
    loadUsers();
  }, [search]);

  async function loadUsers() {
    const res = await apiGet(`/api/admin/users?search=${search}`);
    if (res.ok) setUsers(res.data);
  }

  async function toggleBan(id) {
    if (!confirm('Are you sure?')) return;
    await apiPost(`/api/admin/users/${id}/ban`, {});
    loadUsers();
  }

  return (
    <div>
      <input
        type="text"
        placeholder="Search by email..."
        value={search}
        onChange={e => setSearch(e.target.value)}
        className="mb-4 w-full bg-gray-800 border border-gray-700 rounded p-2 text-white"
      />
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm text-gray-300">
          <thead className="bg-gray-800 text-gray-400">
            <tr>
              <th className="p-3">Email</th>
              <th className="p-3">Role</th>
              <th className="p-3">Status</th>
              <th className="p-3">Plan</th>
              <th className="p-3">Credits</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.map(u => (
              <tr key={u._id} className="border-b border-gray-800 hover:bg-gray-800/50">
                <td className="p-3">{u.email}</td>
                <td className="p-3">{u.role}</td>
                <td className="p-3">
                  <span className={`px-2 py-1 rounded text-xs ${u.status === 'banned' ? 'bg-red-900 text-red-200' : 'bg-emerald-900 text-emerald-200'}`}>
                    {u.status}
                  </span>
                </td>
                <td className="p-3">{u.subscriptionPlan}</td>
                <td className="p-3">{u.credits}</td>
                <td className="p-3">
                  <button
                    onClick={() => toggleBan(u._id)}
                    className="text-red-400 hover:text-red-300"
                  >
                    {u.status === 'banned' ? 'Unban' : 'Ban'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}


function ConfigEditor({ value, onChange }) {
  const config = value || {};
  const common = ['leverage', 'entryAmount', 'tpOffsetPct', 'slOffsetPct', 'maxPositions', 'tvSymbol'];

  const update = (k, v) => {
    const next = { ...config };
    if (v === '' || v === null) delete next[k];
    else next[k] = v;
    onChange(next);
  };

  const updateNum = (k, v) => {
    if (v === '') {
       const next = { ...config };
       delete next[k];
       onChange(next);
       return;
    }
    const n = parseFloat(v);
    if (!isNaN(n)) {
      const next = { ...config };
      next[k] = n;
      onChange(next);
    } else {
      update(k, v);
    }
  };

  return (
    <div className="border border-gray-700 rounded p-3 bg-gray-900/30">
       <label className="block text-xs font-bold mb-2 text-gray-400">Configuration</label>
       <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className="text-[10px] text-gray-500 uppercase">Leverage</label>
            <input type="number" className="w-full bg-gray-800 border border-gray-700 rounded p-1 text-sm"
              value={config.leverage ?? ''} onChange={e => updateNum('leverage', e.target.value)} placeholder="e.g. 10" />
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase">Entry Amount (USD)</label>
            <input type="number" className="w-full bg-gray-800 border border-gray-700 rounded p-1 text-sm"
              value={config.entryAmount ?? ''} onChange={e => updateNum('entryAmount', e.target.value)} placeholder="e.g. 100" />
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase">TP Offset (0.01 = 1%)</label>
            <input type="number" step="0.0001" className="w-full bg-gray-800 border border-gray-700 rounded p-1 text-sm"
              value={config.tpOffsetPct ?? ''} onChange={e => updateNum('tpOffsetPct', e.target.value)} placeholder="e.g. 0.002" />
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase">SL Offset (0.01 = 1%)</label>
            <input type="number" step="0.0001" className="w-full bg-gray-800 border border-gray-700 rounded p-1 text-sm"
              value={config.slOffsetPct ?? ''} onChange={e => updateNum('slOffsetPct', e.target.value)} placeholder="e.g. 0.01" />
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase">Max Positions</label>
            <input type="number" className="w-full bg-gray-800 border border-gray-700 rounded p-1 text-sm"
              value={config.maxPositions ?? ''} onChange={e => updateNum('maxPositions', e.target.value)} placeholder="e.g. 3" />
          </div>
          <div>
            <label className="text-[10px] text-gray-500 uppercase">TV Symbol Override</label>
            <input type="text" className="w-full bg-gray-800 border border-gray-700 rounded p-1 text-sm"
              value={config.tvSymbol ?? ''} onChange={e => update('tvSymbol', e.target.value)} placeholder="e.g. BTCUSDT" />
          </div>
       </div>

       <div className="border-t border-gray-700 pt-2">
         <label className="block text-[10px] text-gray-500 uppercase mb-2">Custom Parameters</label>
         {Object.entries(config).filter(([k]) => !common.includes(k)).map(([k, v]) => (
            <div key={k} className="flex gap-2 mb-2 items-center">
              <span className="text-xs bg-gray-800 px-2 py-1 rounded text-gray-400 w-1/3 truncate" title={k}>{k}</span>
              <input className="bg-gray-800 border border-gray-700 rounded p-1 text-sm flex-1 w-full"
                value={v} onChange={e => update(k, e.target.value)} />
              <button type="button" onClick={() => update(k, null)} className="text-red-400 hover:text-red-300 px-2">x</button>
            </div>
         ))}
         
         <div className="flex gap-2 mt-2">
           <input id="newKey" placeholder="New Parameter Name" className="bg-gray-800 border border-gray-700 rounded p-1 text-sm flex-1" />
           <button type="button" onClick={() => {
              const el = document.getElementById('newKey');
              if (el && el.value) {
                update(el.value, '');
                el.value = '';
              }
           }} className="bg-blue-600 hover:bg-blue-500 text-white text-xs px-3 rounded">Add</button>
         </div>
       </div>
    </div>
  );
}

function StrategiesTab() {
  const [strategies, setStrategies] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({});

  useEffect(() => {
    loadStrategies();
  }, []);

  async function loadStrategies() {
    const res = await apiGet('/api/admin/strategies');
    if (res.ok) setStrategies(res.data);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    try {
      const payload = { ...form };
      if (typeof payload.config === 'string') {
        try {
          payload.config = JSON.parse(payload.config);
        } catch (err) {
          throw new Error('Invalid JSON in Config');
        }
      }

      if (form._id) {
        await apiPut(`/api/admin/strategies/${form._id}`, payload);
      } else {
        await apiPost('/api/admin/strategies', payload);
      }
      setShowForm(false);
      setForm({});
      loadStrategies();
    } catch (err) {
      alert(err.message);
    }
  }

  return (
    <div>
      {!showForm ? (
        <>
          <button
            onClick={() => { setForm({}); setShowForm(true); }}
            className="mb-4 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 rounded text-white"
          >
            + Add Strategy
          </button>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm text-gray-300">
              <thead className="bg-gray-800 text-gray-400">
                <tr>
                  <th className="p-3">Name</th>
                  <th className="p-3">Source</th>
                  <th className="p-3">ROI</th>
                  <th className="p-3">Subs</th>
                  <th className="p-3">Public</th>
                  <th className="p-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {strategies.map(s => (
                  <tr key={s._id} className="border-b border-gray-800 hover:bg-gray-800/50">
                    <td className="p-3 font-medium text-white">{s.name}</td>
                    <td className="p-3">{s.source}</td>
                    <td className="p-3">{s.roi24m}%</td>
                    <td className="p-3">{s.subscribers}</td>
                    <td className="p-3">{s.isPublic ? 'Yes' : 'No'}</td>
                    <td className="p-3">
                      <button
                        onClick={() => { setForm(s); setShowForm(true); }}
                        className="text-blue-400 hover:text-blue-300"
                      >
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4 max-w-2xl">
          <h3 className="text-lg font-bold">{form._id ? 'Edit Strategy' : 'New Strategy'}</h3>
          
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs mb-1">Name</label>
              <input required value={form.name || ''} onChange={e => setForm({...form, name: e.target.value})} className="w-full bg-gray-800 border border-gray-700 rounded p-2"/>
            </div>
            <div>
              <label className="block text-xs mb-1">Source (e.g. tv_webhook)</label>
              <input required value={form.source || ''} onChange={e => setForm({...form, source: e.target.value})} className="w-full bg-gray-800 border border-gray-700 rounded p-2"/>
            </div>
          </div>

          <div>
            <label className="block text-xs mb-1">Description</label>
            <textarea value={form.description || ''} onChange={e => setForm({...form, description: e.target.value})} className="w-full bg-gray-800 border border-gray-700 rounded p-2" rows={3}/>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
             <div>
              <label className="block text-xs mb-1">Timeframe</label>
              <input value={form.timeframe || ''} onChange={e => setForm({...form, timeframe: e.target.value})} className="w-full bg-gray-800 border border-gray-700 rounded p-2"/>
            </div>
            <div>
              <label className="block text-xs mb-1">Market Type</label>
              <input value={form.marketType || 'Futures'} onChange={e => setForm({...form, marketType: e.target.value})} className="w-full bg-gray-800 border border-gray-700 rounded p-2"/>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
             <div>
              <label className="block text-xs mb-1">Secret (Optional)</label>
              <input value={form.secret || ''} onChange={e => setForm({...form, secret: e.target.value})} className="w-full bg-gray-800 border border-gray-700 rounded p-2"/>
            </div>
            <div className="flex items-center mt-6">
              <input type="checkbox" checked={!!form.isPublic} onChange={e => setForm({...form, isPublic: e.target.checked})} className="mr-2"/>
              <label>Publicly Visible</label>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
             <div>
              <label className="block text-xs mb-1">TP Rules</label>
              <input value={form.tp_rules || ''} onChange={e => setForm({...form, tp_rules: e.target.value})} className="w-full bg-gray-800 border border-gray-700 rounded p-2" placeholder="per_entry"/>
            </div>
             <div>
              <label className="block text-xs mb-1">Status</label>
               <select value={form.status || 'active'} onChange={e => setForm({...form, status: e.target.value})} className="w-full bg-gray-800 border border-gray-700 rounded p-2">
                 <option value="active">Active</option>
                 <option value="paused">Paused</option>
               </select>
            </div>
          </div>

          <div>
            <ConfigEditor 
              value={typeof form.config === 'string' ? {} : (form.config || {})} 
              onChange={newConfig => setForm({...form, config: newConfig})} 
            />
          </div>

          <div className="flex gap-2">
            <button type="button" onClick={() => setShowForm(false)} className="px-4 py-2 bg-gray-700 rounded">Cancel</button>
            <button type="submit" className="px-4 py-2 bg-emerald-600 rounded">Save Strategy</button>
          </div>
        </form>
      )}
    </div>
  );
}

function DepositsTab() {
  const [deposits, setDeposits] = useState([]);
  const [filter, setFilter] = useState('pending');

  useEffect(() => {
    loadDeposits();
  }, [filter]);

  async function loadDeposits() {
    const res = await apiGet(`/api/admin/deposits?status=${filter}`);
    if (res.ok) setDeposits(res.data);
  }

  async function handleApprove(id) {
    if (!confirm('Approve deposit?')) return;
    try {
      await apiPost(`/api/admin/deposits/${id}/approve`, {});
      loadDeposits();
    } catch (e) {
      alert(e.message);
    }
  }

  async function handleReject(id) {
    const reason = prompt('Rejection reason:');
    if (reason === null) return;
    try {
      await apiPost(`/api/admin/deposits/${id}/reject`, { reason });
      loadDeposits();
    } catch (e) {
      alert(e.message);
    }
  }

  return (
    <div>
      <div className="flex gap-2 mb-4">
        {['pending', 'approved', 'rejected'].map(s => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={`px-3 py-1 rounded text-xs uppercase ${filter === s ? 'bg-emerald-900 text-white' : 'bg-gray-800 text-gray-400'}`}
          >
            {s}
          </button>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm text-gray-300">
          <thead className="bg-gray-800 text-gray-400">
            <tr>
              <th className="p-3">Date</th>
              <th className="p-3">User</th>
              <th className="p-3">Amount</th>
              <th className="p-3">Method</th>
              <th className="p-3">Status</th>
              <th className="p-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {deposits.map(d => (
              <tr key={d._id} className="border-b border-gray-800 hover:bg-gray-800/50">
                <td className="p-3">{new Date(d.createdAt).toLocaleDateString()}</td>
                <td className="p-3">{d.user?.email}</td>
                <td className="p-3 text-emerald-400 font-medium">${d.amount}</td>
                <td className="p-3">{d.method}</td>
                <td className="p-3">{d.status}</td>
                <td className="p-3">
                  {d.status === 'pending' && (
                    <div className="flex gap-2">
                      <button onClick={() => handleApprove(d._id)} className="text-emerald-400 hover:underline">Approve</button>
                      <button onClick={() => handleReject(d._id)} className="text-red-400 hover:underline">Reject</button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
            {deposits.length === 0 && (
              <tr><td colSpan="6" className="p-4 text-center text-gray-500">No records found</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function WalletTab() {
  const [config, setConfig] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    loadConfig();
  }, []);

  async function loadConfig() {
    try {
      const res = await apiGet('/api/admin/wallet-config');
      if (res.ok) setConfig(res.data);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiPost('/api/admin/wallet-config', config);
      alert('Wallet configuration saved successfully');
    } catch (e) {
      alert('Error saving wallet configuration: ' + e.message);
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div>Loading...</div>;

  return (
    <form onSubmit={handleSave} className="space-y-6 max-w-2xl">
      <div>
        <h3 className="text-lg font-bold mb-4 border-b border-gray-700 pb-2">Treasury & Cold Wallet</h3>
        
        <div className="mb-4">
          <label className="block text-sm text-gray-400 mb-1">Treasury Address (BEP20)</label>
          <input 
            type="text" 
            className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white font-mono text-sm"
            value={config.treasuryAddress || ''}
            onChange={e => setConfig({ ...config, treasuryAddress: e.target.value })}
            placeholder="0x..."
          />
        </div>

        <div className="mb-4">
          <label className="block text-sm text-gray-400 mb-1">Treasury Private Key</label>
          <input 
            type="password" 
            className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white font-mono text-sm"
            value={config.treasuryPrivateKey || ''}
            onChange={e => setConfig({ ...config, treasuryPrivateKey: e.target.value })}
            placeholder="Private Key (kept secure)"
          />
        </div>

        <div className="mb-4">
          <label className="block text-sm text-gray-400 mb-1">Deposit Mnemonic</label>
          <input 
            type="password" 
            className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white font-mono text-sm"
            value={config.depositMnemonic || ''}
            onChange={e => setConfig({ ...config, depositMnemonic: e.target.value })}
            placeholder="Mnemonic phrase for deposit address generation"
          />
        </div>

        <div className="mb-4">
          <label className="block text-sm text-gray-400 mb-1">Cold Wallet Address (For Auto-Sweep)</label>
          <input 
            type="text" 
            className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white font-mono text-sm"
            value={config.coldWalletAddress || ''}
            onChange={e => setConfig({ ...config, coldWalletAddress: e.target.value })}
            placeholder="0x..."
          />
          <p className="text-xs text-gray-500 mt-1">Funds will be swept here when Treasury exceeds threshold.</p>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-bold mb-4 border-b border-gray-700 pb-2">Sweep Settings</h3>
        
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm text-gray-400 mb-1">Min USDT to Sweep</label>
            <input 
              type="number" 
              className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white"
              value={config.sweepMinUsdt || ''}
              onChange={e => setConfig({ ...config, sweepMinUsdt: Number(e.target.value) })}
            />
          </div>
          
          <div>
            <label className="block text-sm text-gray-400 mb-1">Gas Topup (BNB)</label>
            <input 
              type="text" 
              className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white"
              value={config.sweepGasTopupBnb || ''}
              onChange={e => setConfig({ ...config, sweepGasTopupBnb: e.target.value })}
            />
          </div>

          <div>
            <label className="block text-sm text-gray-400 mb-1">Treasury Sweep Threshold ($)</label>
            <input 
              type="number" 
              className="w-full bg-gray-800 border border-gray-700 rounded p-2 text-white"
              value={config.treasurySweepThreshold || ''}
              onChange={e => setConfig({ ...config, treasurySweepThreshold: Number(e.target.value) })}
            />
             <p className="text-xs text-gray-500 mt-1">Trigger auto-transfer to Cold Wallet.</p>
          </div>
        </div>
      </div>

      <button
        type="submit"
        disabled={saving}
        className="px-6 py-2 bg-emerald-600 hover:bg-emerald-500 rounded text-white font-medium"
      >
        {saving ? 'Saving...' : 'Save Wallet Config'}
      </button>
    </form>
  );
}
