'use client';
import { apiGet, apiPost } from './lib/api';
import { useEffect, useState } from 'react';

export default function Exchanges(){
  const [rows, setRows] = useState([]);
  useEffect(()=>{ apiGet('/api/exchanges').then(setRows).catch(e=>alert(e)); }, []);
  async function onSubmit(e){
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const payload = Object.fromEntries(f.entries());
    const r = await apiPost('/api/exchanges', payload);
    alert('Created ' + r._id);
    location.reload();
  }
  return (
    <div>
      <h3>My Exchanges</h3>
      <ul>
        {rows.map(x=> <li key={x._id}><b>{x.label || x.venue}</b> — {x.venue} / {x.accountType} — key: {x.apiKey}</li>)}
      </ul>
      <hr/>
      <form onSubmit={onSubmit}>
        <h4>Add Exchange Connection</h4>
        <div><label>Label <input name="label" placeholder="Binance Futures Main" /></label></div>
        <div><label>Venue
          <select name="venue">
            <option value="binanceusdm">binanceusdm (futures)</option>
            <option value="binance">binance (spot)</option>
            <option value="okx">okx</option>
            <option value="bybit">bybit</option>
            <option value="bitget">bitget</option>
          </select>
        </label></div>
        <div><label>Account Type
          <select name="accountType">
            <option value="futures">futures</option>
            <option value="spot">spot</option>
          </select>
        </label></div>
        <div><label>API Key <input name="apiKey" required /></label></div>
        <div><label>API Secret <input name="apiSecret" required /></label></div>
        <div><label>API Pass (OKX/Bitget) <input name="apiPass" /></label></div>
        <button type="submit">Save</button>
      </form>
    </div>
  );
}
