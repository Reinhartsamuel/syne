// src/analytics/strategyAnalytics.js
import { calculatePerformance } from './performanceAnalytics.js';

export async function getStrategyPerformance(strategyId, range = {}) {
  return calculatePerformance({
    strategyId,
    from: range.from,
    to: range.to,
  });
}
