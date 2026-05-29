'use client';
import { apiGet, apiPost } from './lib/api';
import { useEffect, useState } from 'react';

export default function NewFollower() {
  const [exchanges, setExchanges] = useState([]);
  useEffect(()=>{ apiGet('/api/exchanges').then(setExchanges).catch(e=>alert(e)); }, []);

  
  async function onSubmit(e){
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const payload = Object.fromEntries(form.entries());
    payload.live = 'true';
    payload.hedgeMode = payload.hedgeMode === 'on';
    payload.pct = payload.pct ? Number(payload.pct) : null;
    payload.maxNotional = payload.maxNotional ? Number(payload.maxNotional) : null;
    payload.fixedUsd = payload.fixedUsd ? Number(payload.fixedUsd) : null;
    payload.leverage = payload.leverage ? Number(payload.leverage) : 3;
    // 👇 ensure exchangeAccountId is sent
    const data = await apiPost('/api/followers', payload);
    alert('Created follower: ' + data._id);
  }

  return (
    <form onSubmit={onSubmit}>
      <h3>New Follower</h3>
      <div><label>Strategy ID <input name="strategyId" required placeholder="strategy id" /></label></div>
      <div><label>Exchange Account
        <select name="exchangeAccountId" required>
          <option value="">-- choose --</option>
          {exchanges.map(x => <option key={x._id} value={x._id}>{(x.label||x.venue)} — {x.venue}/{x.accountType}</option>)}
        </select>
      </label></div>

      <h4>Risk</h4>
      <div><label>Size Mode
        <select name="sizeMode">
          <option value="fixed_usd">fixed_usd</option>
          <option value="wallet_pct">wallet_pct</option>
        </select>
      </label></div>
      <div><label>fixedUsd <input name="fixedUsd" placeholder="e.g., 50" /></label></div>
      <div><label>pct (%) <input name="pct" placeholder="e.g., 0.5" /></label></div>
      <div><label>maxNotional <input name="maxNotional" placeholder="cap in USD" /></label></div>
      <div><label>leverage <input name="leverage" defaultValue="3" /></label></div>
      <div><label>Account Type
        <select name="accountType">
          <option value="futures">futures</option>
          <option value="spot">spot</option>
        </select>
      </label></div>
      <div><label>Margin Mode
        <select name="marginMode">
          <option value="cross">cross</option>
          <option value="isolated">isolated</option>
        </select>
      </label></div>
      <div><label>Hedge Mode <input type="checkbox" name="hedgeMode" /></label></div>
      <div><label>LIVE <input type="checkbox" name="live" /></label></div>
      <button type="submit">Create Follower</button>
    </form>
  );
}
