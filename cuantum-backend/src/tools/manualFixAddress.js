import 'dotenv/config';
import mongoose from 'mongoose';
import { ethers } from 'ethers';
import { UserDepositAddress, Deposit, User, UserCredit } from '../models.js';
import { deriveEvmAddress } from '../lib/deriveAddress.js';

const TARGET_ADDRESS = '0x4788Fe8C16dA7AE927D33BB4C29f3cF51553921B';

async function main() {
  console.log('Connecting to Mongo...');
  if (!process.env.MONGODB_URI) {
      console.error('Missing MONGODB_URI in env');
      process.exit(1);
  }
  try {
    await mongoose.connect(process.env.MONGODB_URI, { 
        dbName: 'copier',
        serverSelectionTimeoutMS: 30000,
        socketTimeoutMS: 45000,
        connectTimeoutMS: 30000,
        family: 4 // Force IPv4
    });
  } catch (e) {
      console.error('Mongo Connection Failed:', e);
      process.exit(1);
  }
  console.log('Connected.');

  // 1. Fix Private Key
  const doc = await UserDepositAddress.findOne({
    address: { $regex: new RegExp(`^${TARGET_ADDRESS}$`, 'i') }
  }).select('+privateKey');

  if (!doc) {
    console.error('Address not found in DB');
    process.exit(1);
  }

  console.log(`Found address doc: ${doc.address} (Index: ${doc.derivationIndex})`);

  if (!doc.privateKey) {
    console.log('Deriving private key...');
    const { address, privateKey } = deriveEvmAddress(doc.derivationIndex);
    
    // Verify address matches (ignoring case)
    if (address.toLowerCase() !== doc.address.toLowerCase()) {
        console.warn(`Mismatch! Derived: ${address}, DB: ${doc.address}. Proceeding with derived key for index ${doc.derivationIndex}.`);
    }

    doc.privateKey = privateKey;
    doc.address = address.toLowerCase(); // Normalize
    await doc.save();
    console.log('Saved private key and normalized address.');
  } else {
    console.log('Private key already exists.');
  }

  // 2. Scan for missing deposits
  console.log('Scanning for missing deposits on BEP20...');
  if (!process.env.BSC_RPC || !process.env.USDT_BEP20) {
      console.error('Missing BSC_RPC or USDT_BEP20 in env');
      process.exit(1);
  }

  const provider = new ethers.JsonRpcProvider(process.env.BSC_RPC, 56, { staticNetwork: true });
  const usdt = new ethers.Contract(
    process.env.USDT_BEP20,
    [
        'function decimals() view returns (uint8)',
        'event Transfer(address indexed from, address indexed to, uint256 value)'
    ],
    provider
  );

  let decimals = 18; // Default
  try {
      decimals = Number(await usdt.decimals());
      console.log(`Token decimals: ${decimals}`);
  } catch (e) {
      console.warn('Failed to fetch decimals, assuming 18:', e.message);
  }

  // const currentBlock = await provider.getBlockNumber();
  // const BLOCKS_TO_SCAN = 200000; // ~1 week
  // const FROM_BLOCK = currentBlock - BLOCKS_TO_SCAN;

  const FROM_BLOCK = 78620200;
  const TO_BLOCK = 78620404;

  console.log(`Scanning from block ${FROM_BLOCK} to ${TO_BLOCK} for transfers to ${doc.address}...`);

  const CHUNK_SIZE = 50;
  let logs = [];
  
  for (let from = FROM_BLOCK; from < TO_BLOCK; from += CHUNK_SIZE) {
      const to = Math.min(from + CHUNK_SIZE - 1, TO_BLOCK);
      console.log(`Scanning chunk ${from} -> ${to}...`);
      
      try {
          // Retry logic
          let chunkLogs = [];
          for (let attempt = 1; attempt <= 3; attempt++) {
            try {
              chunkLogs = await usdt.queryFilter(
                usdt.filters.Transfer(null, doc.address), 
                from,
                to
              );
              break;
            } catch (err) {
              const isRateLimit = err.message.includes('rate limit') || err.message.includes('429') || err.message.includes('-32062') || err.message.includes('-32005') || err.message.includes('too large');
              if (isRateLimit && attempt < 3) {
                console.warn(`Rate limit hit ${from}-${to}, retrying in ${attempt * 2}s...`);
                await new Promise(r => setTimeout(r, attempt * 2000));
                continue;
              }
              throw err;
            }
          }
          logs.push(...chunkLogs);
          
          // Mild delay
          await new Promise(r => setTimeout(r, 10000));

      } catch (e) {
          console.error(`Failed to scan chunk ${from}-${to}: ${e.message}`);
      }
  }

  console.log(`Found ${logs.length} transfers.`);

  for (const log of logs) {
    const { transactionHash, args } = log;
    const rawValue = args.value;
    const amount = Number(rawValue) / Math.pow(10, decimals);
    
    console.log(`Processing Tx: ${transactionHash} Amount: ${amount}`);

    const exists = await Deposit.findOne({ txHash: transactionHash });
    if (exists) {
        console.log(`- Deposit already exists: ${exists._id}`);
        continue;
    }

    console.log(`- Creating new Deposit record...`);
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
        await Deposit.create([{
            user: doc.user,
            method: 'USDT',
            amount,
            currency: 'USD',
            status: 'approved',
            network: 'BEP20',
            txHash: transactionHash,
            auto: true,
            meta: { manualFix: true }
        }], { session });

        await User.updateOne(
            { _id: doc.user },
            { $inc: { credits: amount } },
            { session }
        );

        await UserCredit.updateOne(
            { user: doc.user },
            { $inc: { balance: amount } },
            { upsert: true, session }
        );

        await session.commitTransaction();
        console.log(`- Success! Credited ${amount} to user ${doc.user}`);
    } catch (e) {
        await session.abortTransaction();
        console.error(`- Failed to credit: ${e.message}`);
    } finally {
        session.endSession();
    }
  }

  console.log('Done.');
  process.exit(0);
}

main().catch(console.error);