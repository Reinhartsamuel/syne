// src/analytics/followerAnalytics.js
import { calculatePerformance } from './performanceAnalytics.js';

export async function getFollowerPerformance(followerId, range = {}) {
  return calculatePerformance({
    followerId,
    from: range.from,
    to: range.to,
  });
}
