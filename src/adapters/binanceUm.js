// src/adapters/binanceUm.js
// Binance USD-M Futures adapter using official SDK (@binance/futures-connector)
// with robust balance read (fallback to ccxt if SDK method differs by version)

import { UMFutures } from '@binance/futures-connector';
import ccxt from 'ccxt';
import { loadMarkets } from './ccxtUnified.js';

const DBG = (process.env.CUAN_DEBUG || 'false').toLowerCase() === 'true';
const C = { dim:'\x1b[2m', yellow:'\x1b[33m', red:'\x1b[31m', green:'\x1b[32m', reset:'\x1b[0m' };

/** Create a USD-M client (keep it simple — avoid passing baseURL unless you know your SDK expects a string for it) */
export function createClient({ apiKey, apiSecret } = {}) {
  // Most versions accept (apiKey, apiSecret). Passing an unexpected 3rd-arg shape
  // sometimes yields a client without helper methods, so we avoid it.
  return new UMFutures(apiKey, apiSecret);
}

/** Normalize TV-like symbol to Binance UM format (BTCUSDT, BTCUSDT, …) */
export function normalizeSymbolUM(input, fallbackBase = 'BTC') {
  const raw = String(input || '').toUpperCase().trim();
  let base = null;
  let m = /^([A-Z0-9]{2,20})USDT/.exec(raw); if (m) base = m[1];
  if (!base) { m = /^([A-Z0-9]{2,20})\/USDT/.exec(raw); if (m) base = m[1]; }
  if (!base) {
    const cleaned = raw
      .replace('/USDT','')
      .replace(':USDT','')
      .replace('.P','')
      .replace(/PERP|\-PERP/,'');
    if (/^[A-Z0-9]{2,20}$/.test(cleaned) && cleaned !== 'USDT') base = cleaned;
  }
  if (!base) base = String(fallbackBase).toUpperCase();
  return `${base}USDT`;
}

/** Fetch available USDT on UM Futures wallet.
 *  1) Try common SDK methods across versions
 *  2) Fallback: ccxt balance (future)
 */
export async function fetchAvailableUSDT(client, { apiKey, apiSecret } = {}) {
  // Try known SDK method names
  try {
    if (typeof client.getAccountInformation === 'function') {
      const res = await client.getAccountInformation();
      const data = res?.data || res;
      const usdt = (data?.assets || []).find(a => String(a.asset).toUpperCase() === 'USDT');
      const val = Number(usdt?.availableBalance ?? usdt?.balance ?? 0);
      if (DBG) console.log(`${C.dim}[BIN][bal] via getAccountInformation -> ${val}${C.reset}`);
      if (Number.isFinite(val)) return val;
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[BIN][balWarn] getAccountInformation: ${e?.response?.data?.msg || e.message}${C.reset}`);
  }

  // Some versions expose 'account' or 'balance' endpoints differently:
  // Try a couple alternates safely.
  try {
    if (typeof client.account === 'function') {
      const res = await client.account(); // not guaranteed, but try
      const data = res?.data || res;
      const usdt = (data?.assets || []).find(a => String(a.asset).toUpperCase() === 'USDT');
      const val = Number(usdt?.availableBalance ?? usdt?.balance ?? 0);
      if (DBG) console.log(`${C.dim}[BIN][bal] via account() -> ${val}${C.reset}`);
      if (Number.isFinite(val)) return val;
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[BIN][balWarn] account(): ${e?.response?.data?.msg || e.message}${C.reset}`);
  }

  try {
    if (typeof client.balance === 'function') {
      const res = await client.balance(); // again, not guaranteed by all versions
      const data = res?.data || res;
      // try to standardize
      const assets = data?.assets || data?.balances || [];
      const usdt = (assets || []).find(a => String(a.asset || a.assetName).toUpperCase() === 'USDT');
      const val = Number(usdt?.availableBalance ?? usdt?.balance ?? 0);
      if (DBG) console.log(`${C.dim}[BIN][bal] via balance() -> ${val}${C.reset}`);
      if (Number.isFinite(val)) return val;
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[BIN][balWarn] balance(): ${e?.response?.data?.msg || e.message}${C.reset}`);
  }

  // Fallback to ccxt (future / UM wallet)
  try {
    const ex = new ccxt.binanceusdm({
      apiKey, secret: apiSecret, enableRateLimit: true, options: { defaultType: 'future' },
    });
    await loadMarkets(ex);
    const bal = await ex.fetchBalance({ type: 'future' });
    const val =
      Number(bal?.free?.USDT) ||
      Number(bal?.total?.USDT) ||
      Number(bal?.USDT?.free) ||
      Number(bal?.USDT?.total) || 0;
    if (DBG) console.log(`${C.dim}[BIN][bal] via ccxt fallback -> ${val}${C.reset}`);
    return val || 0;
  } catch (e) {
    console.log(`${C.dim}[BIN][balFallbackWarn] ccxt: ${e.message}${C.reset}`);
  }

  // Last resort
  return 0;
}

/** Position mode + leverage */
export async function setTradingModeUM(client, symbolUM, { leverage = 3, hedgeMode = false } = {}) {
  try {
    if (typeof client.changePositionSide === 'function') {
      await client.changePositionSide({ dualSidePosition: hedgeMode ? 'true' : 'false' });
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[BIN][warn] changePositionSide: ${e?.response?.data?.msg || e.message}${C.reset}`);
  }
  try {
    if (typeof client.changeInitialLeverage === 'function') {
      await client.changeInitialLeverage({ symbol: symbolUM, leverage: String(leverage) });
    }
  } catch (e) {
    if (DBG) console.log(`${C.dim}[BIN][warn] changeInitialLeverage: ${e?.response?.data?.msg || e.message}${C.reset}`);
  }
}

/** Place LIMIT order (maker GTX by default). */
export async function placeLimitUM(
  client,
  symbolUM,
  side,
  qty,
  price,
  { hedgeMode = false, reduceOnly = false, postOnly = true } = {}
) {
  const params = {
    symbol: symbolUM,
    side: side.toUpperCase(),
    type: 'LIMIT',
    quantity: String(Number(qty)),
    price: String(Number(price)),
    timeInForce: postOnly ? 'GTX' : 'GTC',
    reduceOnly: reduceOnly ? 'true' : 'false',
  };
  if (hedgeMode) params.positionSide = (side === 'buy') ? 'LONG' : 'SHORT';

  try {
    if (typeof client.newOrder !== 'function') {
      throw new Error('newOrder is not available on the installed @binance/futures-connector version');
    }
    const res = await client.newOrder(params.symbol, params.side, params.type, params);
    return res?.data || res;
  } catch (e) {
    const msg = e?.response?.data?.msg || e?.message || String(e);
    console.error(`${C.red}[BIN][orderError] ${symbolUM} ${side} q=${params.quantity} p=${params.price} -> ${msg}${C.reset}`);
    if (/GTX/i.test(msg)) {
      console.error(`${C.yellow}Hint: Some symbols reject GTX. Try postOnly=false to allow taker fills for debugging.${C.reset}`);
    }
    throw e;
  }
}

/** Cancel opposite-side open LIMIT entries */
export async function cancelOppositeEntriesUM(client, symbolUM, side) {
  try {
    if (typeof client.getOpenOrders !== 'function') return;
    const opposite = side === 'buy' ? 'SELL' : 'BUY';
    const res = await client.getOpenOrders({ symbol: symbolUM });
    const open = res?.data || res || [];
    let cancelled = 0;
    for (const o of open) {
      const reduceOnly = String(o?.reduceOnly ?? '').toLowerCase() === 'true';
      if (o?.side === opposite && o?.type === 'LIMIT' && !reduceOnly && typeof client.cancelOrder === 'function') {
        try { await client.cancelOrder(symbolUM, { orderId: o.orderId }); cancelled += 1; } catch {}
      }
    }
    if (cancelled > 0) console.log(`${C.yellow}[BIN] cancelled ${cancelled} ${opposite} open LIMIT entries on ${symbolUM}${C.reset}`);
  } catch {}
}

export default {
  createClient,
  normalizeSymbolUM,
  fetchAvailableUSDT,
  setTradingModeUM,
  placeLimitUM,
  cancelOppositeEntriesUM,
};
