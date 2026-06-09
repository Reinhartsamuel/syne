# Changelog

## 2026-06-09

### Fix: OOM crash — ccxt client instance leak caused heap exhaustion after ~21 hours

**Files:** `cuantum-backend/src/adapters/ccxtUnified.js`, `cuantum-backend/src/runner.js`, `cuantum-backend/src/workers/evmDepositWatcher.js`, `cuantum-backend/package.json`

**What was broken:**

The backend crashed on Railway with a JavaScript heap out of memory error after ~21 hours of runtime. The heap reached the 1536MB `--max-old-space-size` limit and GC could only reclaim ~25MB out of 1.46GB, meaning almost everything was still reachable:

```
FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
----- Native stack trace -----
 1: 0xe46bbe node::OOMErrorHandler(char const*, v8::OOMDetails const&) [node]
 2: 0x1243640 v8::Utils::ReportOOMFailure(v8::internal::Isolate*, char const*, v8::OOMDetails const&) [node]
...
[10:0x158e4000] 75790873 ms: Scavenge 1455.5 (1550.7) -> 1446.2 (1550.7) MB, pooled: 17 MB, 16.75 / 0.00 ms
[10:0x158e4000] 75792726 ms: Mark-Compact 1462.0 (1565.4) -> 1437.8 (1549.0) MB, pooled: 19 MB, 1156.58 / 0.14 ms
```

The root cause was `getClient()` in `ccxtUnified.js` creating a **new ccxt exchange instance on every call** with zero caching. Each instance carries ~20-40MB of market data (via `setMarkets()`). These were created relentlessly across multiple background loops:

- PNL Harvester (`pnlAuto.js`): every 30s, 1 new client per follower + healer creates more per order inspected
- Order Reconciler (`orderReconciler.js`): every 60s, 1 per exchange account
- Runner triggers (`runner.js`): per follower per trigger event
- `watchFillAndPlaceTp`: 1 client held alive for up to **4 hours** in an async polling closure
- `watchTpFillAndFinalize`: 1 client held alive for up to **48 hours** in an async polling closure
- `rebuildAllTpOnStartup`: called **twice** (once in `index.js`, once in `startRunner()`), doubling watcher count

The fire-and-forget watchers were the worst offenders — each one retained a unique ccxt instance in its `while` loop closure. With 50+ active watchers × 30MB each = ~1.5GB just from watcher-retained instances.

**What was fixed (1/4):** `ccxtUnified.js` — `getClient()` now caches ccxt instances in a `Map` keyed by `venue:apiKey:defaultType`. Repeated calls with the same credentials return the same instance. A 30-minute TTL with automatic eviction every 10 minutes prevents stale instances.

**What was fixed (2/4):** `ccxtUnified.js` — `loadMarkets()` now has a fast-path: if the client instance already has markets loaded (`ex.markets` is populated), it returns immediately without checking the global cache or calling `setMarkets()` again.

**What was fixed (3/4):** `runner.js` — Removed duplicate `rebuildAllTpOnStartup()` call from `startRunner()`. It was already called unconditionally in `index.js`. The duplicate created an extra set of watchers (and ccxt instances) on every startup.

**What was fixed (4/4):** `package.json` — Increased `--max-old-space-size` from 1536 to 2048MB as a safety margin.

**Impact:** ccxt instances dropped from O(followers × calls-per-tick) growing unboundedly to O(unique exchange accounts), a fixed small number (~10-20).

---

### Fix: EVM Deposit Watcher cascading concurrent scans causing RPC rate limits

**File:** `cuantum-backend/src/workers/evmDepositWatcher.js`

**What was broken:**

The deposit watcher was scheduled with `setInterval(runEvmDepositWatcher, 60000)` in `index.js`, firing every 60 seconds. However, a single scan could easily take **several minutes** because:
- Blocks are scanned in chunks of 10 with 20-second delays between chunks
- Rate-limit retries use exponential backoff up to ~77 seconds per chunk (`1.5^9 * 2000ms`)

Since the scan took longer than the 60s interval, `setInterval` stacked multiple concurrent scans. Each new scan started before the previous one finished, creating 2, then 3, then 5+ independent scan loops all hammering the same public BSC RPCs simultaneously:

```
[watcher] Transient error on BEP20 103195754-103195763 (attempt 5/10): could not coalesce error (error={ "code": -32005, "message": "limit exceeded" }, payload={ "id": 1551, "jsonrpc": "2.0", "method": "eth_getLogs", ... }). Retrying in 15707ms...
[watcher] Transient error on BEP20 103210938-103210947 (attempt 7/10): could not coalesce error (error={ "code": -32005, "message": "limit exceeded" }, ...). Retrying in 34821ms...
[watcher] Transient error on BEP20 103187981-103187990 (attempt 5/10): could not coalesce error (error={ "code": -32005, "message": "limit exceeded" }, ...). Retrying in 15553ms...
[watcher] Transient error on BEP20 103190652-103190661 (attempt 8/10): could not coalesce error (error={ "code": -32005, "message": "limit exceeded" }, ...). Retrying in 52142ms...
[watcher] BEP20 scan error 103194457-103194466: could not coalesce error (error={ "code": -32000, "message": "The method eth_getLogs is not supported." }, ... )
```

The different block ranges (`103195754`, `103210938`, `103187981`) logged concurrently confirm multiple independent scans were running at the same time. The cascading rate-limit hits meant the watcher could never complete a full scan, perpetually retrying and stacking more scans.

**What was fixed:**

Added a `_isScanning` boolean guard at the top of `runEvmDepositWatcher()`. If a scan is already in progress, subsequent calls log `[watcher] Previous scan still running — skipping` and return immediately. The flag is reset in a `finally` block to ensure it clears even if the scan throws.

---

## 2026-05-24

### Fix: `/api/orders/positions/stream` returning 404 — SSE endpoint now uses full backend URL

**Files:** `cuantum-frontend/app/dashboard/profile/page.jsx`, `cuantum-backend/src/auth.js`

**What was broken:**

The frontend profile page used a relative path `/api/orders/positions/stream` for the EventSource SSE connection. Since there was no Next.js rewrite or API proxy configured in `next.config.js`, the request hit the Next.js dev server (port 3001) instead of the backend (port 8080), resulting in a 404. Additionally, EventSource cannot send custom `Authorization` headers, so the `authRequired` middleware would reject the request with 401 even after the URL was fixed.

**What was fixed:**

- `profile/page.jsx`: The EventSource now constructs the full URL using `process.env.NEXT_PUBLIC_API_BASE` and passes the JWT token as a query parameter (`?token=...`), since `EventSource` does not support custom headers.
- `auth.js`: The `authRequired` middleware now accepts the JWT token from either the `Authorization: Bearer` header or the `token` query parameter, enabling SSE connections to authenticate properly.

---

### Fix: Dashboard balance fetch crash when exchange public API is unreachable

**File:** `cuantum-backend/src/routes/userDashboard.js`

**What was broken:**

The `/api/dashboard/balances` route called `client.fetchBalance()` directly without pre-loading markets. CCXT internally calls `loadMarkets()` before `fetchBalance()`, and when the exchange's public endpoint is unreachable (e.g. Bitget's coins API), the error bubbles up and crashes the balance fetch. The log showed:

```
[Dashboard] Failed to fetch balance for bitget (6a11ea7dbef513be4b62ce9b): bitget GET https://api.bitget.com/api/v2/spot/public/coins fetch failed
```

**What was fixed:**

Added `await loadMarketsSafe(client)` before `fetchBalance()` in the balances route. This pre-loads markets gracefully — if the public endpoint fails, `loadMarketsSafe` catches the error, initializes `ex.markets` to an empty object, and allows `fetchBalance()` to proceed.

---

### Fix: JsonRpcProvider flood — suppressed noisy "failed to detect network" warnings

**Files:** `cuantum-backend/src/workers/evmDepositWatcher.js`, `evmSweeper.js`, `src/tools/manualFixAddress.js`

**What was broken:**

Every `new ethers.JsonRpcProvider(url)` call triggered an internal `eth_chainId` network-detection request in ethers.js v6. When the RPC URL was unreachable, this emitted a loud warning: `JsonRpcProvider failed to detect network and cannot start up; retry in 1s`. The deposit watcher's `getWorkingProvider()` tried up to 12 RPCs every 60 seconds, producing 12+ warnings per cycle. The sweeper and manual-fix tool also emitted the same warning on every invocation.

**What was fixed:**

All `JsonRpcProvider` instantiations now pass the BSC chain ID (56) explicitly with `{ staticNetwork: true }`, which bypasses the automatic network detection entirely. The provider still functions normally for `getBlockNumber()`, `getLogs()`, and `sendTransaction()` calls — it just skips the redundant `eth_chainId` probe.

- `evmDepositWatcher.js`: `getWorkingProvider()` now collects failures silently and logs a single summary line only when some (but not all) RPCs fail, or a single error when all fail.
- `evmSweeper.js`: Both `sweepNetwork()` and `sweepTreasury()` providers use `staticNetwork: true`.
- `manualFixAddress.js`: Provider uses `staticNetwork: true`.

### Fix: Reduced BSC rate-limit pressure in deposit watcher

**File:** `cuantum-backend/src/workers/evmDepositWatcher.js`

Increased inter-chunk delay from 10s to 20s to reduce `eth_getLogs` rate-limit hits on public BSC RPCs.

---

## 2026-05-23

### Fix: Unhandled `undefined` crash when exchange market fetch fails

**File:** `cuantum-backend/src/adapters/ccxtUnified.js:108-110`

**What was broken:**

The `loadMarkets()` function in `ccxtUnified.js` caught the error when exchange API calls failed (fetch timeout, network error, etc.) but did not initialize `ex.markets` to an empty object. This left `ex.markets` as `undefined`, causing downstream code in `cuanterusV2.js:resolveMarketSymbolCcxt()` to crash with:

```
TypeError: Cannot read properties of undefined (reading 'BTC/USDT')
```

This occurred on every loop iteration whenever the Binance Futures API (`fapi.binance.com/fapi/v1/exchangeInfo`) failed to respond — which happened repeatedly under network instability or rate limiting. The error cascade looked like:

```
[MKTS] Fetching fresh markets for binanceusdm:spot
[MKTS][warn] binanceusdm loadMarkets failed: binanceusdm GET https://fapi.binance.com/fapi/v1/exchangeInfo fetch failed
[Runner][V2] GTR Strategy error: Cannot read properties of undefined (reading 'BTC/USDT')
TypeError: Cannot read properties of undefined (reading 'BTC/USDT')
```

The same pattern affected all symbols (ETH/USDT, BNB/USDT, SOL/USDT) on each retry cycle.

**What was fixed (1/2):**

Added `if (!ex.markets) ex.markets = {};` to the catch block of `loadMarkets()`, matching the existing behavior in the sibling function `loadMarketsSafe()`. Now when market loading fails, `ex.markets` is safely initialized to an empty object, allowing downstream code to gracefully fall through to the `BadSymbol` error throw instead of crashing with an unhandled TypeError.

**What was fixed (2/2):**

Added a try-catch around `resolveMarketSymbolCcxt()` in `cuanterusRunner()` to handle `BadSymbol` errors gracefully. When markets are unavailable (exchange API down, timeout, etc.), the runner now returns a silent `{ triggered: false, debug: { reason: 'markets_unavailable' } }` response instead of throwing an error. This eliminates the noisy error logging on every loop cycle and allows the runner to continue processing other strategies without interruption.

The error cascade is now:
```
[MKTS] Fetching fresh markets for binanceusdm:spot
[MKTS][warn] binanceusdm loadMarkets failed: binanceusdm GET https://fapi.binance.com/fapi/v1/exchangeInfo fetch failed
[CUAN][warn] markets unavailable for binanceusdm — skipping BTC/USDT  (debug mode only)
→ silently skips to next strategy
```
