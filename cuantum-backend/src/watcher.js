import 'dotenv/config';
import mongoose from 'mongoose';
import { WsDepositWatcher } from './workers/wsDepositWatcher.js';

async function main() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'copier' });
  console.log('[watcher] Mongo connected');

  const watcher = new WsDepositWatcher({
    network: 'BEP20',
    rpcWss: process.env.BSC_RPC_WSS,
    rpcHttp: process.env.BSC_RPC,
    usdtAddress: process.env.USDT_BEP20,
    lookbackBlocks: Number(process.env.LOOKBACK_BLOCKS) || 1000,
    addressRepollMs: Number(process.env.ADDRESS_REPOLL_MS) || 45000,
    maxFilterAddresses: Number(process.env.MAX_FILTER_ADDRESSES) || 1000,
  });

  await watcher.start();

  const shutdown = async (signal) => {
    console.log(`[watcher] ${signal} received — shutting down`);
    await watcher.stop();
    await mongoose.disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch(e => {
  console.error('[watcher] Fatal:', e.message);
  process.exit(1);
});
