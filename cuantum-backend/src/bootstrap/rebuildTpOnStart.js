// src/bootstrap/rebuildTpOnStart.js
import { Strategy, Follower, Order } from '../models.js';
import { getClient, loadMarkets } from '../adapters/ccxtUnified.js';
import { rebuildTpAfterRestart } from '../adapters/tpMaintenance.js';
import { watchFillAndPlaceTp } from '../services/watchFillAndPlaceTp.js';

export async function rebuildAllTpOnStartup() {
  console.log('[Bootstrap] Rebuilding watchers and TPs...');
  const followers = await Follower.find({
    enabled: true,
    live: true,
  }).populate('exchangeAccount strategy');

  for (const f of followers) {
    const exAcc = f.exchangeAccount;
    if (!exAcc) continue;

    const strategy = await Strategy.findById(f.strategy).lean();
    if (!strategy) continue;

    const ex = getClient(exAcc.venue, {
      apiKey: exAcc.apiKey,
      apiSecret: exAcc.apiSecret,
      apiPass: exAcc.apiPass,
    });

    await loadMarkets(ex);

    const symbol =
      f.symbolOverride ||
      strategy.config?.symbol ||
      'BTC/USDT:USDT';

    // 1. Rebuild TP orders (cleanup and replace)
    await rebuildTpAfterRestart({
      ex,
      venue: exAcc.venue,
      follower: f,
      strategy,
      symbol,
    });

    // 2. Restart Entry Watchers for stuck 'submitted' orders
    const stuckEntries = await Order.find({
      follower: f._id,
      symbol, // limit to strategy symbol for now
      tag: 'entry',
      status: { $in: ['submitted', 'open', 'new'] }
    });

    if (stuckEntries.length > 0) {
      console.log(`[Bootstrap] Restarting ${stuckEntries.length} entry watchers for follower ${f._id}`);
      for (const order of stuckEntries) {
        // Fire and forget watcher
        watchFillAndPlaceTp({
          venue: exAcc.venue,
          credentials: { 
            apiKey: exAcc.apiKey, 
            apiSecret: exAcc.apiSecret, 
            apiPass: exAcc.apiPass 
          },
          symbol: order.symbol,
          side: order.side,
          orderId: order.venueOrderId,
          entryPrice: order.price,
          qty: order.qty,
          hedgeMode: true, // Default to true for now
          marginMode: f.marginMode || 'cross',
          logPfx: `[Restart][${order.venueOrderId}] `,
          followerId: f._id,
          strategyId: strategy._id,
          tpRules: order?.meta?.tpRules || strategy.tp_rules || 'per_entry',
          tpOffsetPct: Number(strategy.config?.tpOffsetPct ?? strategy.config?.tp_offset_pct ?? strategy.config?.tpOffsetpct) || 0.002
        }).catch(err => console.error(`[Bootstrap] Watcher error: ${err.message}`));
      }
    }
  }
  console.log('[Bootstrap] Done rebuilding.');
}
