// src/tools/manualTrigger.js
// Manual trigger tool for testing copier execution pipeline.
// Usage examples:
//   node src/tools/manualTrigger.js --strategyId=68c79fa9084d59bf78747a9f --side=buy --symbol=BTCUSDT --price=4595.82
//   node src/tools/manualTrigger.js --strategyName="CUANTERUS v2 BTC/USDT 5m" --side=sell --symbol=BTCUSDT --price=115000
//
// Notes:
// - Reads MONGODB_URI from env.
// - Will fall back to StrategyState.lastPrice if --price not provided.
// - If still no price and you provided --symbol, it will try a public fetch via ccxt (optional).

import 'dotenv/config';
import mongoose from 'mongoose';
import { Strategy, StrategyState } from '../models.js';
import runnerDefault, * as runnerAll from '../runner.js';
const routeTriggersToFollowers =
  runnerAll.routeTriggersToFollowers ||
  (runnerDefault && runnerDefault.routeTriggersToFollowers);

if (!routeTriggersToFollowers) {
  throw new Error('routeTriggersToFollowers is not exported by ../runner.js');
}
const C = { reset:'\x1b[0m', dim:'\x1b[2m', cyan:'\x1b[36m', yellow:'\x1b[33m', green:'\x1b[32m', red:'\x1b[31m' };

function parseArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (const a of args) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) out[m[1]] = m[2];
    else if (a.startsWith('--')) out[a.slice(2)] = true;
  }
  return out;
}

async function tryFetchPublicPrice(symbol) {
  try {
    const { default: ccxt } = await import('ccxt'); // optional; no keys required for public ticker
    const ex = new ccxt.binanceusdm({ enableRateLimit: true, options: { defaultType: 'future' } });
    await ex.loadMarkets();
    const uni = symbol.includes('/') ? symbol : `${symbol.replace(/USDT:USDT$/,'USDT')}`; // accept BTCUSDT, BTCUSDT:USDT etc
    const m = ex.market(uni.includes('/') ? uni : `${uni.replace(':USDT','')}/USDT:USDT`);
    const t = await ex.fetchTicker(m.symbol);
    return Number(t?.last || t?.close || 0);
  } catch (e) {
    console.log(`${C.dim}[trigger][note] public price fetch failed: ${e.message}${C.reset}`);
    return 0;
  }
}

function req(v, name) {
  if (!v) throw new Error(`Missing required arg: --${name}`);
  return v;
}

(async () => {
  const args = parseArgs();
  const {
    strategyId,
    strategyName,
    side,
    symbol,
    price,
  } = args;

  if (!process.env.MONGODB_URI) {
    console.error(`${C.red}[trigger][err] MONGODB_URI env is not set${C.reset}`);
    process.exit(1);
  }

  if (!side || !['buy','sell','BUY','SELL'].includes(side)) {
    console.error(`${C.red}[trigger][err] --side must be "buy" or "sell"${C.reset}`);
    process.exit(1);
  }

  // Connect DB
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'copier' });
  console.log(`${C.cyan}[trigger] Mongo connected${C.reset}`);

  // Load strategy
  let strategy = null;
  if (strategyId) {
    strategy = await Strategy.findById(strategyId).lean();
  } else if (strategyName) {
    strategy = await Strategy.findOne({ name: strategyName }).lean();
  } else {
    console.error(`${C.red}[trigger][err] provide --strategyId or --strategyName${C.reset}`);
    process.exit(1);
  }
  if (!strategy) {
    console.error(`${C.red}[trigger][err] strategy not found${C.reset}`);
    process.exit(1);
  }

  // Resolve symbol: prefer CLI, else strategy.config.symbol, else BTCUSDT
  const tvSymbol = String(symbol || strategy?.config?.symbol || 'BTCUSDT').toUpperCase();

  // Resolve price: CLI > StrategyState.lastPrice > public fetch (ccxt)
  let usePrice = Number(price || 0);
  if (!usePrice || !Number.isFinite(usePrice)) {
    const st = await StrategyState.findOne({ strategyId: strategy._id }).lean();
    const lp = Number(st?.json?.lastPrice || 0);
    if (lp > 0) usePrice = lp;
  }
  if ((!usePrice || usePrice <= 0) && tvSymbol) {
    usePrice = await tryFetchPublicPrice(tvSymbol);
  }
  if (!usePrice || usePrice <= 0) {
    console.error(`${C.red}[trigger][err] no valid price available; pass --price=NUMBER or ensure StrategyState.lastPrice exists${C.reset}`);
    process.exit(1);
  }

  // Build a single trigger identical to CUANTERUS output
  const trig = { side: side.toLowerCase(), limitPrice: usePrice };

  console.log(
    `${C.yellow}[trigger] strategy="${strategy.name}" tvSymbol=${tvSymbol} side=${trig.side} price=${usePrice}${C.reset}`
  );

  // Route to followers (this will place orders for supported venues — currently binance/binanceusdm via official SDK)
  await routeTriggersToFollowers(strategy, tvSymbol, usePrice, [trig]);

  console.log(`${C.green}[trigger] done${C.reset}`);
  await mongoose.disconnect();
  process.exit(0);
})().catch(async (e) => {
  console.error(`${C.red}[trigger][err] ${e.message}${C.reset}`);
  try { await mongoose.disconnect(); } catch {}
  process.exit(1);
});
