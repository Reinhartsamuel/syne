// src/analytics/calcStrategyAnalytics.js
import { FollowerFill } from '../models.js';

export async function calcStrategyAnalytics(strategyId) {
  const fills = await FollowerFill.find({
    strategy: strategyId,
    role: 'tp', // ONLY closed trades
  }).lean();

  if (!fills.length) {
    return {
      roi24h: 0,
      roi7d: 0,
      roiAll: 0,
      winRate: 0,
      totalTrades: 0,
      profitFactor: 0,
      maxDrawdown: 0,
    };
  }

  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;

  let equity = 0;
  let peak = 0;
  let maxDD = 0;

  const now = Date.now();
  let pnl24h = 0;
  let pnl7d = 0;
  let pnlAll = 0;

  for (const f of fills) {
    const pnl = Number(f.pnl || 0);
    pnlAll += pnl;

    if (now - new Date(f.createdAt).getTime() <= 24 * 7200 * 1000) {
      pnl24h += pnl;
    }
    if (now - new Date(f.createdAt).getTime() <= 7 * 24 * 7200 * 1000) {
      pnl7d += pnl;
    }

    if (pnl > 0) {
      wins++;
      grossProfit += pnl;
    } else {
      losses++;
      grossLoss += Math.abs(pnl);
    }

    equity += pnl;
    peak = Math.max(peak, equity);
    maxDD = Math.max(maxDD, peak - equity);
  }

  const totalTrades = wins + losses;

  return {
    roi24h: pnl24h,
    roi7d: pnl7d,
    roiAll: pnlAll,
    winRate: totalTrades ? (wins / totalTrades) * 100 : 0,
    totalTrades,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit,
    maxDrawdown: maxDD,
  };
}
