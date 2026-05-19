// src/analytics/performanceAnalytics.js
import { Order } from '../models.js';

/**
 * Calculate realized PnL from TP orders
 */
export async function calculatePerformance({
  followerId,
  strategyId,
  symbol,
  from,
  to,
}) {
  const query = {
    tag: 'tp',
    status: 'filled',
  };

  if (followerId) query.follower = followerId;
  if (strategyId) query.strategy = strategyId;
  if (symbol) query.symbol = symbol;
  if (from || to) {
    query.createdAt = {};
    if (from) query.createdAt.$gte = from;
    if (to) query.createdAt.$lte = to;
  }

  const tps = await Order.find(query).lean();

  let wins = 0;
  let losses = 0;
  let pnl = 0;
  let totalQty = 0;

  for (const tp of tps) {
    const entry = await Order.findOne({
      follower: tp.follower,
      symbol: tp.symbol,
      tag: 'entry',
      side: tp.side === 'sell' ? 'buy' : 'sell',
      status: 'filled',
      createdAt: { $lte: tp.createdAt },
    })
      .sort({ createdAt: -1 })
      .lean();

    if (!entry) continue;

    const isLong = entry.side === 'buy';

    const tradePnl = isLong
      ? (tp.price - entry.price) * tp.qty
      : (entry.price - tp.price) * tp.qty;

    pnl += tradePnl;
    totalQty += tp.qty;

    if (tradePnl > 0) wins++;
    else losses++;
  }

  const totalTrades = wins + losses;
  const winRate = totalTrades ? wins / totalTrades : 0;
  const avgPnlPerTrade = totalTrades ? pnl / totalTrades : 0;

  return {
    totalTrades,
    wins,
    losses,
    winRate,
    totalPnl: pnl,
    avgPnlPerTrade,
    totalQty,
  };
}
