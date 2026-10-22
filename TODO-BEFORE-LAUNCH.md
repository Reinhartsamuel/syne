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

## ✅ 2. Deposit watcher now runs under PM2 — RESOLVED 2026-10-05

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

**Done (2026-10-05).** Root cause of the `Invalid URL` was the box's
`cuantum-backend/.env` itself: the BSC keys (and several others) had been pasted
several-per-line, so `dotenv` only registered the first key on each line and
`BSC_RPC_WSS` / `USDT_BEP20` were never set. Added both as their own lines to
`cuantum-backend/.env` (backup: `.env.bak.20261005-091502`), added a
`cuantum-watcher` app to the box's `~/repos/ecosystem.config.cjs`, then:

```
pm2 start ~/repos/ecosystem.config.cjs --only cuantum-watcher
pm2 save
```

Verified live from `~/.pm2/logs/cuantum-watcher-out.log`:

```
[watcher] Mongo connected
[wsWatcher] Starting BEP20 watcher...
[wsWatcher] WebSocket connected (BEP20)
[wsWatcher] Catch-up complete, lastSeenBlock=125842627
[wsWatcher] Live: 1 filter(s), 9 addresses
```

Status `online`, 0 restarts, empty error log. No other watcher is running anywhere
(old box retired), so deposits are credited in exactly one place.

**Still open (not needed by the watcher):** other keys in that `.env` are likewise
pasted several-per-line and therefore unparsed — `PORT` (8080, ignored — backend
defaults to 3000), `BINANCE_API_KEY`/`BINANCE_API_SECRET`, `RUN_RUNNER`,
`DEPOSIT_MNEMONIC`, `SWEEP_GAS_TOPUP_BNB`/`_ETH`, `TREASURY_PRIVATE_KEY`,
`SMTP_PORT`/`SMTP_FROM`, `INCLUDE_MANUAL_TRADES`, `TELEGRAM_ENABLED`, and
`TREASURY_ADDRESS`/`SWEEP_MIN_USDT` (parsed, but as garbage values that swallowed
the rest of their line). The file should be reformatted one-key-per-line.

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

## 🟡 7. CI still deploys to the retired old box

`.github/workflows/deploy.yml` runs on every push to `main` and SSHes to
`secrets.VPS_HOST` to `cd /home/admin/repos/cuantum && npm install && pm2 restart
cuantum-backend cuantum-watcher`. That is the OLD box (144.172.118.51), which is no
longer production and whose PM2 apps have been removed.

Verified: the run for commit `3d01080` connected and installed fine, then died with

```
[PM2][ERROR] Process or Namespace cuantum-backend not found
```

So every push to `main` now produces a red CI run and deploys nothing useful.

**Fix:** point the workflow (and `VPS_HOST`/`VPS_USER`/`VPS_SSH_KEY`) at this box, or
disable the workflow until the target is decided. Paths differ here: the code lives at
`/home/deploy/repos/cuantum`, not `/home/admin/repos/cuantum`. `~/bin/deploy-cuantum.sh`
already does the equivalent job for this host, including the `RUN_BG_JOBS` patch re-apply
and a health assertion.

---

## Checklist

- [ ] 1. Authenticate `/api/runner/*` — **OPEN (launch blocker)**
- [x] 2. Add BSC env vars + start `cuantum-watcher` under PM2 — **DONE 2026-10-05** (online, `pm2 save`d, 9 addresses watched)
- [x] 3. Implement `tp_ob` / `3level_tp` on the runner path — **DONE** in `81456b0`
- [x] 4. Per-bar signal dedupe in V2 (or migrate to `cuanterus_v3`) — **DONE** in `c664a67`
- [x] 5. Merge the `RUN_BG_JOBS` gate upstream — **DONE** in `3d01080`
- [ ] 6. Fix `NEXT_PUBLIC_API_BASE` on Vercel + `DEPLOYMENT.md` — **OPEN**
- [ ] 7. Repoint or disable the CI deploy workflow — **OPEN**

### How the resolved items were verified

- **#4, verified live.** After restarting the backend on the new code, the 4h strategies
  that produced **87 TRIGGER lines in the ~15 minutes before the fix** produced **exactly
  1 trigger each** afterwards, with 5 duplicate suppressions logged
  (`suppressed 1 duplicate trigger(s) for bar 2026-09-29T08:00:00.000Z`). The matching
  markers were confirmed persisted in `StrategyState.json.v2`, and the pre-existing
  `json.lastPrice` key was still present afterwards.
- **#3, unit-tested only.** 16 cases cover delegation for `tp_ob` / `3level_tp` /
  `3level-tp` / `5level_tp`, the credentials/fill/identity passthrough, the `tpOffsetPct`
  fallbacks, error isolation, and regression guards proving `per_entry`, `aggregated` and
  unknown rules still take their old paths. It **could not be exercised end-to-end** on
  the live runner, because that needs a follower that is both `enabled` and funded —
  currently there are none (every follower is paused, nearly every credit balance is 0).
- **#3 caveat.** The native V2 signal carries no order-block levels of its own (the Pine
  script computes them), so until `strategy.config` supplies `obTop`/`obBot`/`atr` the
  `tp_ob` plan degrades to a 1R structural TP split by `partialPct` — better than the flat
  0.2% TP it got before, but not the designed OB target.

---

## Verified working, for reference

- `https://cuantum.tuttilabs.xyz/api/health` → `200 {"ok":true}`, valid TLS, HTTP→HTTPS 301
- CORS preflight from `https://app.cuantum.tuttilabs.xyz` → `204` with the right
  `Access-Control-Allow-Origin` (origin already in the `ALLOW` list in `src/index.js`)
- Runner scanning all 33 active strategies every 5s, heartbeats fresh (<1s)
- Strategy triggers currently route nowhere — `[Route] No live followers` — because
  every follower is `enabled:false` and all user credit balances are 0. Nothing trades
  until that changes.