# TODO — before launch

Working list of known defects/blockers found while standing the cuantum API up on
this VPS (`cuantum.tuttilabs.xyz` = REST API, frontend on Vercel at
`app.cuantum.tuttilabs.xyz`). Each item states the evidence and the fix.

> This file is intentionally local/untracked on the VPS. Commit it upstream so the
> whole team sees it.

---

## 🔴 1. `/api/runner/*` has no authentication — SECURITY BLOCKER

`src/index.js` mounts the router unprotected:

```js
app.use('/api/runner', runnerRouter);   // no authRequired, and runnerSwitch.js checks nothing
```

**Verified against production**, no credentials needed:

```
GET https://cuantum.tuttilabs.xyz/api/runner/status                          -> 200 {"paused":true}
GET https://cuantum.tuttilabs.xyz/api/runner/status  (Authorization: Bearer <garbage>) -> 200 {"paused":true}
```

`runnerSwitch.js` exposes `GET /status`, `POST /pause`, `POST /resume`. So **anyone
on the internet can freeze all trading or switch it back on.**

**Fix:** gate the router with `authRequired` (already exported from `src/auth.js`)
plus an admin-role check, and confirm `/pause` and `/resume` reject anonymous
callers. Then re-test both with and without a valid admin token.

---

## 🔴 2. Deposit watcher is not running anywhere — funds at risk

The old VPS ran `cuantum-watcher` (BSC/BEP20 deposit watcher). That box is stopped
and the watcher **cannot start here** until its env vars exist:

```
$ node src/watcher.js
[watcher] Mongo connected
[wsWatcher] Starting BEP20 watcher...
[watcher] Fatal: TypeError: Invalid URL
```

`Invalid URL` = `process.env.BSC_RPC_WSS` is unset (`src/watcher.js` feeds it
straight to `new URL`). Same story for `BSC_RPC`, `USDT_BEP20`, `DEPOSIT_MNEMONIC`
and the `SWEEP_*` vars used by `workers/evmSweeper.js`.

**Impact while unfixed: user crypto deposits are not credited to balances.**

**Fix:** copy these from the old box's `.env`, confirm the watcher boots, then
register it under PM2 as `cuantum-watcher` (see `ecosystem.config.cjs` in this repo
for the expected definition). It must run in exactly one place — it credits deposits.

---

## 🟠 3. Runner path ignores `tp_ob` and `3level_tp` — 28 of 37 strategies get the wrong TP

`src/services/handleEntryFill.js` (the runner's fill handler) only implements
`per_entry`. `tp_ob` and `3level_tp` are implemented **only** in the webhook path
(`src/execWebhook.js` / `src/services/watchFillAndPlaceTp.js` / `src/adapters/tpMaintenance.js`).

Current DB spread:

| `tp_rules` | strategies | behaviour on the runner path |
|---|---|---|
| `tp_ob` | 16 | ❌ falls through to a single flat 0.2% TP |
| `3level_tp` | 12 | ❌ falls through to a single flat 0.2% TP |
| `per_entry` | 7 | ✅ correct |
| `aggregated` | 1 | ⚠️ silently downgraded to `per_entry` |
| `null` | 1 | ⚠️ flat 0.2% TP |

**Fix:** delegate `tp_ob` / `3level_tp` / `5level_tp` in `handleEntryFill.js` to the
already-working `watchFillAndPlaceTp()` (passing `venue` + credentials + a non-empty
`tpOffsetPct` from `strategy.config.tpOffsetPct`), and carry OB context
(`obTop`/`obBot`/`atr`) into the entry order's `meta` — `resolveTpObPlan()` reads it
from there and degenerates to a 1R TP without it.

---

## 🟠 4. V2 engine re-fires the same signal every 5 seconds

`src/sources/cuanterusV2.js` is stateless: it recomputes the cross from the last two
candles on every tick, so while a bar is forming the same cross keeps matching, and
`routeTriggersToFollowers` places a new limit order each time. `StrategyState.json`
only stores `lastPrice` — nothing dedupes per bar.

Observed live (a 4H strategy should fire at most once per 4 hours):

```
[Runner][V2] OB Strategy BTC/USDT 240m — TRIGGER ... checked: 173107, triggered: 12874
```

**Fix:** persist the last processed bar timestamp per side in `StrategyState` and
route at most one trigger per `(bar, side)`. `cuanterus_v3` (`pineStepV3` in
`runner.js`) already does this correctly via `last_bar_ts` / `bar_index` — migrating
the 37 strategies to it is the more thorough option.

---

## 🟡 5. `RUN_BG_JOBS` gate exists only as a local patch

`src/index.js` used to start `startAutoPnlHarvester()`, `startOrderReconciler()` and
`rebuildAllTpOnStartup()` unconditionally — none were gated by `RUN_RUNNER`, so a
second instance would double-run PnL settlement / profit-fee charging / TP rebuild
against the same Atlas DB and the same exchange accounts.

A `RUN_BG_JOBS` env gate (default `true`, so behaviour is unchanged) was added
locally on the VPS. It is **not in `origin/main`**; `~/bin/deploy-cuantum.sh`
re-applies it from `~/bin/patches/cuantum-run-bg-jobs.patch` after `git reset --hard`.

**Fix:** merge it upstream so it stops being a fragile local patch.

---

## 🟡 6. `NEXT_PUBLIC_API_BASE` — `DEPLOYMENT.md` recipe is wrong

`DEPLOYMENT.md` step 4 says to set `NEXT_PUBLIC_API_BASE=` (empty) so the frontend
calls same-origin `/api/...`. That does not work:

```js
// cuantum-frontend/app/lib.js
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE || 'https://api.cuantum.io';
```

An empty string is **falsy**, so it falls back to `https://api.cuantum.io`, which
does not resolve. `next.config.js` has no `/api` rewrite either.

**Fix:** set the var to the real API origin (`https://cuantum.tuttilabs.xyz`) in the
Vercel project env, and correct `DEPLOYMENT.md`. Remove or replace the
`api.cuantum.io` fallback so a misconfigured build fails loudly instead of silently
pointing at a dead host.

---

## Checklist

- [ ] 1. Authenticate `/api/runner/*`
- [ ] 2. Add BSC env vars + start `cuantum-watcher` under PM2
- [ ] 3. Implement `tp_ob` / `3level_tp` on the runner path
- [ ] 4. Per-bar signal dedupe in V2 (or migrate to `cuanterus_v3`)
- [ ] 5. Merge the `RUN_BG_JOBS` gate upstream
- [ ] 6. Fix `NEXT_PUBLIC_API_BASE` on Vercel + `DEPLOYMENT.md`

### Verified working, for reference

- `https://cuantum.tuttilabs.xyz/api/health` → `200 {"ok":true}`, valid TLS, HTTP→HTTPS 301
- CORS preflight from `https://app.cuantum.tuttilabs.xyz` → `204` with the right
  `Access-Control-Allow-Origin` (origin already in the `ALLOW` list in `src/index.js`)
- Runner scanning all 33 active strategies every 5s, heartbeats fresh (<1s)
- Strategy triggers currently route nowhere — `[Route] No live followers` — because
  every follower is `enabled:false` and all user credit balances are 0. Nothing trades
  until that changes.