import mongoose from 'mongoose';
import { StrategyState } from '../src/models.js';

const mongoUri = process.env.MONGO_URI;
const strategyId = process.argv[2]; // pass the id on CLI

if (!mongoUri || !strategyId) {
  console.error('Usage: MONGO_URI=... node scripts/resetState.js <strategyId>');
  process.exit(1);
}

await mongoose.connect(mongoUri);
await StrategyState.deleteOne({ strategyId });
console.log('OK reset', strategyId);
await mongoose.disconnect();
