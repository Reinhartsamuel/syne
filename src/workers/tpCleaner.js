// src/workers/tpCleaner.js
import { Follower } from '../models.js';
import { getClient, loadMarkets } from '../adapters/ccxtUnified.js';
import { cleanOrphanTpOrders } from '../adapters/tpMaintenance.js';

export async function runTpCleaner() {
  const followers = await Follower.find({
    enabled: true,
    live: true,
  }).populate('exchangeAccount');

  for (const f of followers) {
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;

    const ex = getClient(exAcc.venue, {
      apiKey: exAcc.apiKey,
      apiSecret: exAcc.apiSecret,
      apiPass: exAcc.apiPass,
    });

    await loadMarkets(ex);

    await cleanOrphanTpOrders({
      ex,
      venue: exAcc.venue,
      followerId: f._id,
      symbol: f.symbolOverride || 'BTC/USDT:USDT',
    });
  }
}
