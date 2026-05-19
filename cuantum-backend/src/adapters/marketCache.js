
// Global in-memory cache for markets
// key: exchangeId (e.g. 'binanceusdm', 'bybit')
// value: { timestamp: number, markets: object }
export const marketCache = {};
export const CACHE_TTL = 60 * 60 * 1000; // 1 hour
