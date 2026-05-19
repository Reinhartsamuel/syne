import { getClient, loadMarkets } from '../adapters/ccxtUnified.js';
import { FollowerFill } from '../models.js';
import { placeImmediateReduceOnlyTpUnified, retryTpUntilSuccess } from '../adapters/ccxtUnified.js';
import { StrategyAnalytics, Order } from '../models.js';
import { calcStrategyAnalytics } from '../analytics/calcStrategyAnalytics.js';
import { awaitFilled } from '../services/awaitFill.js';


const POLL_INTERVAL_MS = 1500;
const MAX_WAIT_MS = 1200 * 1200 * 1000; // 7200 seconds

async function waitForBitgetPosition(ex, symbol, side, minQty, timeoutMs = 5000) {
  const start = Date.now();
  const holdSide = side === 'buy' ? 'long' : 'short';

  while (Date.now() - start < timeoutMs) {
    try {
      const positions = await ex.fetchPositions([symbol]);

      const pos = positions?.find(
        (p) =>
          p.symbol === symbol &&
          p.side === holdSide &&
          Number(p.contracts || p.size || 0) >= minQty,
      );

      if (pos) return pos;
    } catch {
      // ignore transient fetch errors
    }

    await new Promise((r) => setTimeout(r, 300));
  }

  throw new Error('Bitget position not ready');
}


export async function watchFillAndPlaceTp({
  venue,
  credentials,
  symbol,
  side,              // 'buy' | 'sell'
  orderId,
  entryPrice,
  qty,
  hedgeMode,
  marginMode,
  logPfx,
  followerId,
  tpRules,           // 'per_entry' | 'aggregated'
  tpOffsetPct,
}) {
  const ex = getClient(venue, credentials);
  await loadMarkets(ex);

  const startTs = Date.now();

  let filledQty = 0;
  let avgPrice = entryPrice;

  while (Date.now() - startTs < MAX_WAIT_MS) {
    let ord;
    try {
      ord = await ex.fetchOrder(orderId, symbol);
    } catch (e) {
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    filledQty = Number(ord.filled || 0);
    avgPrice = Number(ord.average || ord.price || entryPrice);

    if (filledQty > 0) break;

    await sleep(POLL_INTERVAL_MS);
  }

if (filledQty <= 0) {
  console.log(`${logPfx}TP watcher exit: entry not filled`);
  return;
}

// 🔑 BITGET: wait until position exists before TP
if (venue === 'bitget') {
  try {
    await waitForBitgetPosition(
      ex,
      symbol,
      side,
      filledQty,
      7000,
    );
  } catch (e) {
    console.log(
      `${logPfx}TP skipped: position not ready on Bitget`,
    );
    return;
  }
}


  // ------------------------------------------------------
  // RECORD ENTRY LEG (SOURCE OF TRUTH)
  // ------------------------------------------------------
  const ff =
    (await FollowerFill.findOne({ follower: followerId, symbol })) ||
    (await FollowerFill.create({
      follower: followerId,
      buyLegs: [],
      sellLegs: [],
    }));

  const leg = {
    orderId,
    price: avgPrice,
    qty: filledQty,
    filledAt: new Date(),
  };

  if (side === 'buy') ff.buyLegs.push(leg);
  else ff.sellLegs.push(leg);

  await ff.save();

  // ------------------------------------------------------
  // PER-ENTRY TP
  // ------------------------------------------------------
  if (tpRules === 'per_entry') {
    const tpPx =
      side === 'buy'
        ? avgPrice * (1 + tpOffsetPct)
        : avgPrice * (1 - tpOffsetPct);

const tpOrder = await placeImmediateReduceOnlyTpUnified(
  ex,
  venue,
  symbol,
  side,
  avgPrice,
  filledQty,
  tpOffsetPct,
  { hedgeMode, marginMode },
);

if (tpOrder?.id) {
  watchTpFilledAndFinalize({
    ex,
    symbol,
    tpOrderId: tpOrder.id,
    followerId,
    strategyId: ff.strategy || ff.strategyId,
    side,
    entryPrice: avgPrice,
    qty: filledQty,
    logPfx,
  });
}

console.log(
  `${logPfx}TP placed (per-entry) qty=${filledQty}`,
);
return;

  }

  // ------------------------------------------------------
  // AGGREGATED TP (>= 5 LEGS)
  // ------------------------------------------------------
  const legs = side === 'buy' ? ff.buyLegs : ff.sellLegs;

  if (tpRules === 'aggregated' && legs.length >= 5) {
    const totalQty = legs.reduce((s, l) => s + l.qty, 0);
    const vwap =
      legs.reduce((s, l) => s + l.price * l.qty, 0) / totalQty;

    const tpPx =
      side === 'buy'
        ? vwap * (1 + tpOffsetPct)
        : vwap * (1 - tpOffsetPct);

   const tpOrder = await placeImmediateReduceOnlyTpUnified(
  ex,
  venue,
  symbol,
  side,
  vwap,
  totalQty,
  tpOffsetPct,
  { hedgeMode, marginMode },
);

if (tpOrder?.id) {
  watchTpFilledAndFinalize({
    ex,
    symbol,
    tpOrderId: tpOrder.id,
    followerId,
    strategyId: ff.strategy || ff.strategyId,
    side,
    entryPrice: vwap,
    qty: totalQty,
    logPfx,
  });
}

ff.buyLegs = [];
ff.sellLegs = [];
await ff.save();

    console.log(
      `${logPfx}TP placed (aggregated) qty=${totalQty} tp=${tpPx}`,
    );
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function watchTpFilledAndFinalize({
  ex,
  symbol,
  tpOrderId,
  followerId,
  strategyId,
  side,
  entryPrice,
  qty,
  logPfx,
}) {
  let filled;

  try {
    filled = await awaitFilled(ex, symbol, tpOrderId, {
      timeoutMs: 48 * 60 * 60 * 1000,
      pollMs: 3000,
    });
  } catch (e) {
    console.log(`${logPfx}TP finalize exit: ${e.message}`);
    return;
  }

  const exitPrice = Number(filled.average ?? filled.price ?? 0);
  if (!(exitPrice > 0)) return;

  const pnl =
    side === 'buy'
      ? (exitPrice - entryPrice) * qty
      : (entryPrice - exitPrice) * qty;

  console.log(
    `${logPfx}TP FILLED @ ${exitPrice} pnl=${pnl.toFixed(4)}`,
  );

  await Order.updateOne(
    { venueOrderId: String(tpOrderId) },
    { status: 'filled', filledQty: qty, filledPrice: exitPrice },
  );

  await StrategyAnalytics.updateOne(
    { strategy: strategyId },
    {
      ...(await calcStrategyAnalytics(strategyId)),
      updatedAt: new Date(),
    },
    { upsert: true },
  );
}
