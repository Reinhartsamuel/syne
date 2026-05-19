'use client';
import { apiGet, apiPost } from '../lib/api';
import { useEffect, useState } from 'react';

export default function Followers() {
  const [rows, setRows] = useState([]);
  const [exchanges, setExchanges] = useState([]);
  const [strategies, setStrategies] = useState([]);

  useEffect(() => {
    apiGet('/api/followers').then(setRows).catch((e) => alert(e));
    apiGet('/api/exchanges').then(setExchanges).catch((e) => alert(e));
    apiGet('/api/strategies').then(setStrategies).catch((e) => alert(e));
  }, []);

  async function onSubmit(e) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const payload = Object.fromEntries(f.entries());

    // LIVE checkbox: 'on' when checked, undefined when not
    payload.live = payload.live === 'on' || payload.live === 'true';

    // Hedge Mode checkbox
    payload.hedgeMode = payload.hedgeMode === 'on';

    // numbers
    ['pct', 'maxNotional', 'fixedUsd', 'leverage'].forEach((k) => {
      if (payload[k] !== undefined && payload[k] !== '') {
        payload[k] = Number(payload[k]);
      }
    });

    // tpEngine: 'v2' or 'v3' from select, default to v2 if somehow missing
    if (!payload.tpEngine) {
      payload.tpEngine = 'v2';
    }

    const r = await apiPost('/api/followers', payload);
    alert('Created follower ' + r._id);
    location.reload();
  }

  return (
    <div>
      <h2>Followers</h2>
      <ul>
        {rows.map((f) => (
          <li key={f._id}>
            <b>{f.strategy?.name || f.strategy}</b> →{' '}
            {f.exchangeAccount?.label || f.exchangeAccount?.venue} — {f.accountType}
            {' '}live:{String(f.live)}
            {' '}sizeMode:{f.sizeMode}
            {' '}lev:{f.leverage}
            {' '}tpEngine:{f.tpEngine || 'v2'}
          </li>
        ))}
      </ul>
      <hr />
      <h3>New Follower</h3>
      <form onSubmit={onSubmit}>
        <div>
          <label>
            Strategy
            <select name="strategyId" required>
              <option value="">-- choose --</option>
              {strategies.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.name} ({s.source})
                </option>
              ))}
            </select>
          </label>
        </div>

        <div>
          <label>
            Exchange Account
            <select name="exchangeAccountId" required>
              <option value="">-- choose --</option>
              {exchanges.map((x) => (
                <option key={x._id} value={x._id}>
                  {(x.label || x.venue)} — {x.venue}/{x.accountType}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div>
          <label>
            Account Type
            <select name="accountType">
              <option value="futures">futures</option>
              <option value="spot">spot</option>
            </select>
          </label>
        </div>

        <div>
          <label>
            Margin Mode
            <select name="marginMode">
              <option value="cross">cross</option>
              <option value="isolated">isolated</option>
            </select>
          </label>
        </div>

        <div>
          <label>
            Leverage <input name="leverage" defaultValue="3" />
          </label>
        </div>

        <div>
          <label>
            Size Mode
            <select name="sizeMode">
              <option value="fixed_usd">fixed_usd</option>
              <option value="wallet_pct">wallet_pct</option>
            </select>
          </label>
        </div>

        <div>
          <label>
            fixedUsd <input name="fixedUsd" placeholder="e.g., 50" />
          </label>
        </div>

        <div>
          <label>
            pct (%) <input name="pct" placeholder="e.g., 0.5" />
          </label>
        </div>

        <div>
          <label>
            maxNotional <input name="maxNotional" placeholder="cap in USD" />
          </label>
        </div>

        <div>
          <label>
            LIVE <input type="checkbox" name="live" />
          </label>
        </div>

        <div>
          <label>
            Hedge Mode <input type="checkbox" name="hedgeMode" />
          </label>
        </div>

        {/* NEW: TP Engine selector */}
        <div>
          <label>
            TP Engine
            <select name="tpEngine" defaultValue="v2">
              <option value="v2">V2 — aggregate TP</option>
              <option value="v3">V1 — per-entry TP (no aggregate)</option>
            </select>
          </label>
        </div>

        <button type="submit">Create Follower</button>
      </form>
    </div>
  );
}
