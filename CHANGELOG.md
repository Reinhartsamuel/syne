# Changelog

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
