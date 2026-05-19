// src/services/strategyDashboard.js
import mongoose from 'mongoose';
import { Follower, Order } from '../models.js';

export async function getStrategyDashboard(strategyId, userId = null) {
  if (!mongoose.Types.ObjectId.isValid(strategyId)) {
    throw new Error('Invalid strategyId');
  }

  const followerQuery = { strategy: strategyId };
  if (userId) followerQuery.user = userId;
  const followers = await Follower.find(followerQuery).select('_id capitalUSD fixedUsd').lean();

  if (!followers.length) {
    return {
      strategyId,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      totalPnl: 0,
      roi: 0,
      totalValueFollowing: 0,
    };
  }

  const followerIds = followers.map(f => f._id);

  const orders = await Order.find({
    follower: { $in: followerIds },
    tag: { $in: ['entry', 'cut_loss'] },
    realizedPnl: { $ne: null },
    status: { $in: ['filled', 'closed'] },
    isManual: { $ne: true },
  }).select('realizedPnl filledQty qty filledPrice price').lean();

  const totalTrades = orders.length;
  let wins = 0;
  let losses = 0;
  let totalPnl = 0;
  let totalVolume = 0;

  for (const o of orders) {
    const pnl = Number(o.realizedPnl || 0);
    totalPnl += pnl;
    if (pnl > 0) wins++;
    else if (pnl < 0) losses++;

    const qty = Number(o.filledQty || o.qty || 0);
    const px = Number(o.filledPrice || o.price || 0);
    if (qty > 0 && px > 0) totalVolume += qty * px;
  }

  const winRate = totalTrades > 0 ? (wins / totalTrades) * 100 : 0;
  const roi = totalTrades > 0 && totalVolume > 0 ? (totalPnl / totalVolume) * 100 : 0;

  // ----------------------------
  // "Value following" = Sum of allocated capital (capitalUSD) of relevant followers
  // ----------------------------
  const totalValueFollowing = followers.reduce((sum, f) => sum + (f.capitalUSD || f.fixedUsd || 0), 0);

  return {
    strategyId,
    totalTrades,
    wins,
    losses,
    winRate: Number(winRate.toFixed(2)),
    totalPnl: Number(totalPnl.toFixed(4)),
    roi: Number(roi.toFixed(2)),
    totalValueFollowing: Number(totalValueFollowing.toFixed(2)),
  };
}
