// src/adapters/bitgetNative.js (ESM)
import bitget from 'bitget-openapi';

/**
 * Create Bitget futures client set
 */
export function makeBitgetMix(apiKey, secretKey, passphrase) {
  if (!apiKey || !secretKey || !passphrase) throw new Error('Bitget requires apiKey, secretKey, passphrase');
  return {
    futuresAccount: new bitget.MixAccountApi(apiKey, secretKey, passphrase),
    futuresOrder:   new bitget.MixOrderApi(apiKey, secretKey, passphrase),
    futuresMarket:  new bitget.MixMarketApi(apiKey, secretKey, passphrase),
  };
}

/**
 * Convert 'BTC/USDT' -> 'BTCUSDT_UMCBL'
 */
export function toBitgetUmcbl(symbol) {
  const s = String(symbol).toUpperCase().replace('/', '');
  return `${s}_UMCBL`;
}

/**
 * Market open (open_long / open_short)
 */
export async function placeMarketUMCBL(client, symbolUmcbl, side, size, marginCoin = 'USDT') {
  const sideMap = { buy: 'open_long', sell: 'open_short' };
  const params = {
    symbol: symbolUmcbl,
    marginCoin,
    side: sideMap[side.toLowerCase()],
    orderType: 'market',
    size: String(size),
    timeInForceValue: 'normal',
  };
  const res = await client.futuresOrder.placeOrder(params);
  return res;
}

/**
 * Limit open (post-only not exposed here; they support timeInForceValue='normal')
 */
export async function placeLimitUMCBL(client, symbolUmcbl, side, size, price, marginCoin = 'USDT') {
  const sideMap = { buy: 'open_long', sell: 'open_short' };
  const params = {
    symbol: symbolUmcbl,
    marginCoin,
    side: sideMap[side.toLowerCase()],
    orderType: 'limit',
    price: String(price),
    size: String(size),
    timeInForceValue: 'normal',
  };
  const res = await client.futuresOrder.placeOrder(params);
  return res;
}
