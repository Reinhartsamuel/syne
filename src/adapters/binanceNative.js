// src/adapters/binanceNative.js (ESM)
import { UMFutures } from '@binance/futures-connector';

/**
 * Create native Binance USD-M client
 */
export function makeBinanceUM(apiKey, apiSecret) {
  if (!apiKey || !apiSecret) throw new Error('Binance USD-M requires apiKey & apiSecret');
  return new UMFutures(apiKey, apiSecret);
}

/**
 * Market order (qty in BASE coin units, e.g. BTC)
 */
export async function placeMarketUM(client, symbol, side, quantity) {
  const p = {
    symbol,               // e.g. 'BTCUSDT'
    side: side.toUpperCase(), // BUY | SELL
    type: 'MARKET',
    quantity: Number(quantity),
  };
  const res = await client.newOrder(p.symbol, p.side, p.type, p);
  return res?.data || res;
}

/**
 * Limit order @ price (GTC)
 */
export async function placeLimitUM(client, symbol, side, quantity, price) {
  const p = {
    symbol,
    side: side.toUpperCase(),
    type: 'LIMIT',
    timeInForce: 'GTC',
    quantity: Number(quantity),
    price: Number(price),
  };
  const res = await client.newOrder(p.symbol, p.side, p.type, p);
  return res?.data || res;
}
