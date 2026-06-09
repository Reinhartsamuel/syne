// workers/evmDepositWatcher.js
import { ethers } from 'ethers';
import { UserDepositAddress, Deposit, User, UserCredit } from '../models.js';
import mongoose from 'mongoose';

const ABI = [
  'event Transfer(address indexed from, address indexed to, uint256 value)'
];

// Keep track of last scanned block per network to avoid redundant heavy scans
const lastScanned = {
  BEP20: 0,
};

// Reuse provider + contract across scan cycles to avoid memory churn
const _providerCache = {};  // networkName -> { provider, contract, rpcs, index }

const BSC_CHAIN_ID = 56;

const FALLBACK_RPCS = [
  'https://bsc.drpc.org',
  'https://api.zan.top/bsc-mainnet',
  'https://bsc.api.pocket.network',
  'https://bsc.meowrpc.com',
  'https://bsc.api.pocket.network',
  'https://bsc-dataseed.binance.org',
  'https://bsc-dataseed1.defibit.io',
  'https://bsc-dataseed1.ninicoinio',
  'https://binance.llamarpc.com',
  'https://rpc.ankr.com/bsc',
  'https://1rpc.io/bnb',
];

function buildRpcList(primary) {
  const list = [primary, ...FALLBACK_RPCS].filter(Boolean);
  return Array.from(new Set(list));
}

async function getWorkingProvider(rpcs, startIndex = 0) {
  const total = rpcs.length;
  if (!total) throw new Error('No RPCs configured');
  
  const failures = [];
  for (let i = 0; i < total; i++) {
    const idx = (startIndex + i) % total;
    const url = rpcs[idx];
    try {
      const p = new ethers.JsonRpcProvider(url, BSC_CHAIN_ID, { staticNetwork: true });
      await p.getBlockNumber();
      if (failures.length) {
        console.warn(`[watcher] ${failures.length}/${total} RPCs failed before finding working provider`);
      }
      return { provider: p, index: idx };
    } catch (e) {
      failures.push(url);
      continue;
    }
  }
  console.error(`[watcher] All ${total} RPCs failed: ${failures.join(', ')}`);
  throw new Error('All RPCs failed');
}

async function getOrRefreshProvider(networkName, rpc, usdt) {
  const cached = _providerCache[networkName];
  if (cached) {
    // quick liveness check: try getBlockNumber, fall through to refresh if it fails
    try {
      await cached.provider.getBlockNumber();
      return cached;
    } catch (_) {
      // provider stale — try next RPC
      const nextIndex = (cached.index + 1) % cached.rpcs.length;
      try {
        const result = await getWorkingProvider(cached.rpcs, nextIndex);
        const contract = new ethers.Contract(usdt, ABI, result.provider);
        _providerCache[networkName] = { provider: result.provider, contract, rpcs: cached.rpcs, index: result.index };
        return _providerCache[networkName];
      } catch (_) {}
    }
  }

  // First call or all RPCs failed — build fresh
  const rpcs = buildRpcList(rpc);
  const result = await getWorkingProvider(rpcs, 0);
  const contract = new ethers.Contract(usdt, ABI, result.provider);
  _providerCache[networkName] = { provider: result.provider, contract, rpcs, index: result.index };
  return _providerCache[networkName];
}

async function scanNetwork({ name, rpc, usdt }) {
  // Reuse cached provider + contract (or create fresh on first call / stale provider)
  let provider, contract, providerIndex, rpcs;
  try {
    const cached = await getOrRefreshProvider(name, rpc, usdt);
    provider = cached.provider;
    contract = cached.contract;
    providerIndex = cached.index;
    rpcs = cached.rpcs;
  } catch (e) {
    console.error(`[watcher] Skipping ${name} scan: ${e.message}`);
    return;
  }

  const latest = await provider.getBlockNumber();
  
  // Determine start block
  // If first run, look back 1000 blocks (approx 50 mins on BSC) to cover restart gaps
  // If subsequent run, resume from last scanned + 1
  let fromBlock = lastScanned[name] ? lastScanned[name] + 1 : latest - 1000;
  
  // Sanity check: don't scan future or excessively old if state was lost
  if (fromBlock > latest) return;
  
  // Max catch-up limit (e.g. if service was down for hours)
  // If gap is huge, we might miss old events, but we protect the RPC. 
  // User can use manual tool for deep recovery.
  if (latest - fromBlock > 5000) {
      fromBlock = latest - 1000;
  }

  // Chunking to prevent "Rate Limit" errors
  // BSC blocks are fast (3s) and heavy. 50 blocks can trigger limits.
  const CHUNK_SIZE = 10; 
  
  for (let start = fromBlock; start <= latest; start += CHUNK_SIZE) {
      const end = Math.min(start + CHUNK_SIZE - 1, latest);
      
      try {
          // Retry wrapper for rate limits
          let logs = [];
          for (let attempt = 1; attempt <= 10; attempt++) {
            try {
              logs = await contract.queryFilter(
                contract.filters.Transfer(),
                start,
                end
              );
              break; // success
            } catch (err) {
              const isRateLimit = 
                err.message.includes('rate limit') || 
                err.message.includes('429') || 
                err.message.includes('-32005') ||
                err.message.includes('missing response') ||
                err.code === 'BAD_DATA'; // often caused by rate-limit induced timeouts
              
              const isNetworkError = 
                err.code === 'UNSUPPORTED_OPERATION' || 
                err.code === 'SERVER_ERROR' || 
                err.code === 'TIMEOUT' || 
                err.message.includes('valid JSON') ||
                err.message.includes('network');

              if (isNetworkError && rpcs.length > 1) {
                const nextIndex = (providerIndex + 1) % rpcs.length;
                try {
                  const result = await getWorkingProvider(rpcs, nextIndex);
                  provider = result.provider;
                  providerIndex = result.index;
                  contract = new ethers.Contract(usdt, ABI, provider);
                  // Update cache so next scan cycle reuses this working provider
                  _providerCache[name] = { provider, contract, rpcs, index: providerIndex };
                } catch (_) {}
              }

              if ((isRateLimit || isNetworkError) && attempt < 10) {
                // Exponential backoff with jitter: 2s, 4s, 8s... + random
                const delay = Math.pow(1.5, attempt) * 2000 + Math.random() * 1000;
                console.warn(`[watcher] Transient error on ${name} ${start}-${end} (attempt ${attempt}/10): ${err.message}. Retrying in ${Math.round(delay)}ms...`);
                await new Promise(r => setTimeout(r, delay));
                continue;
              }
              throw err; // non-retryable or max attempts
            }
          }

          for (const log of logs) {
            const { args, transactionHash } = log;
            const to = args.to.toLowerCase();
            const amount = Number(args.value) / 1e6;

            const addr = await UserDepositAddress.findOne({
              address: { $regex: new RegExp(`^${to}$`, 'i') },
              network: name,
            });

            if (!addr) continue;

            // idempotency
            const exists = await Deposit.findOne({ txHash: transactionHash });
            if (exists) continue;

            const session = await mongoose.startSession();
            session.startTransaction();

            try {
              await Deposit.create([{
                user: addr.user,
                method: 'USDT',
                amount,
                currency: 'USD',
                status: 'approved',
                network: name,
                txHash: transactionHash,
                auto: true,
              }], { session });

              await User.updateOne(
                { _id: addr.user },
                { $inc: { credits: amount } },
                { session }
              );

              await UserCredit.updateOne(
                { user: addr.user },
                { $inc: { balance: amount } },
                { upsert: true, session }
              );

              await session.commitTransaction();
              console.log(`[AUTO CREDIT] ${name} ${amount}`);
            } catch (e) {
              await session.abortTransaction();
              console.error(e.message);
            } finally {
              session.endSession();
            }
          }
      } catch (e) {
          console.error(`[watcher] ${name} scan error ${start}-${end}: ${e.message}`);
      }
      
      // Delay between chunks (reduced rate-limit pressure on public RPCs)
      if (end < latest) await new Promise(r => setTimeout(r, 20000));
  }

  // Update cursor
  lastScanned[name] = latest;
}

let _isScanning = false;

export async function runEvmDepositWatcher() {
  if (_isScanning) {
    console.log('[watcher] Previous scan still running — skipping');
    return;
  }
  _isScanning = true;
  try {
    await scanNetwork({
      name: 'BEP20',
      rpc: process.env.BSC_RPC,
      usdt: process.env.USDT_BEP20,
    });
  } finally {
    _isScanning = false;
  }
}
