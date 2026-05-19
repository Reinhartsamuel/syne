import 'dotenv/config';
import { UMFutures } from '@binance/futures-connector';
import ccxt from 'ccxt';

const C = { dim:'\x1b[2m', y:'\x1b[33m', g:'\x1b[32m', r:'\x1b[31m', reset:'\x1b[0m' };

const apiKey = process.env.TEST_BINANCE_API_KEY || process.env.BINANCE_API_KEY;
const apiSecret = process.env.TEST_BINANCE_API_SECRET || process.env.BINANCE_API_SECRET;

if (!apiKey || !apiSecret) {
  console.error(`${C.r}Missing BINANCE_API_KEY / BINANCE_API_SECRET in env (or TEST_*)${C.reset}`);
  process.exit(1);
}

(async () => {
  console.log(`${C.y}[check] Using official SDK…${C.reset}`);
  const sdk = new UMFutures(apiKey, apiSecret);
  try {
    // Many versions expose getAccountInformation()
    const r = await sdk.getAccountInformation();
    const data = r?.data || r;
    const usdt = (data?.assets || []).find(a => String(a.asset).toUpperCase()==='USDT');
    console.log(`${C.g}[SDK] USDT availableBalance: ${usdt?.availableBalance} total: ${usdt?.walletBalance}${C.reset}`);
  } catch (e) {
    console.log(`${C.y}[SDK] getAccountInformation failed: ${e?.response?.data?.msg || e.message}${C.reset}`);
    try {
      const r2 = await sdk.account?.();
      const data2 = r2?.data || r2;
      const usdt2 = (data2?.assets || []).find(a => String(a.asset).toUpperCase()==='USDT');
      console.log(`${C.g}[SDK-alt] USDT available: ${usdt2?.availableBalance}${C.reset}`);
    } catch (e2) {
      console.log(`${C.y}[SDK-alt] account() failed: ${e2?.response?.data?.msg || e2.message}${C.reset}`);
    }
  }

  console.log(`${C.y}[check] Using ccxt fallback…${C.reset}`);
  try {
    const ex = new ccxt.binanceusdm({
      apiKey, secret: apiSecret, enableRateLimit: true, options: { defaultType: 'future' },
    });
    await ex.loadMarkets();
    const bal = await ex.fetchBalance({ type: 'future' });
    const avail = Number(bal?.free?.USDT || bal?.total?.USDT || bal?.USDT?.free || 0);
    console.log(`${C.g}[ccxt] USDT (future) free: ${avail}${C.reset}`);
  } catch (e) {
    console.log(`${C.r}[ccxt] failed: ${e.message}${C.reset}`);
  }
})();
