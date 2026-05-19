
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { Order, Follower } from './src/models.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });

const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI;

if (!MONGO_URI) {
  console.error('MONGO_URI is not defined in .env');
  process.exit(1);
}

async function run() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to MongoDB');

    // Check for any followers
    const followers = await Follower.find({}).limit(5);
    console.log(`Found ${followers.length} followers:`);
    followers.forEach(f => console.log(`- ${f._id} (${f.exchangeAccount?.venue || 'no-venue'})`));

    // 1. List all distinct venues found in orders (via aggregation to handle lookup)
    // Direct distinct on 'follower.exchangeAccount.venue' won't work if follower is a reference that needs population
    // But in Mongo, if it's not embedded, we can't distinct on it easily without lookup.
    // So let's just fetch recent orders and check.

    const orders = await Order.find({})
      .sort({ createdAt: -1 })
      .limit(50)
      .populate({
        path: 'follower',
        populate: { path: 'exchangeAccount' }
      })
      .populate('linkedTp');

    console.log(`Found ${orders.length} recent orders.`);
    
    let bybitCount = 0;
    let okxCount = 0;

    orders.forEach(o => {
        // Try to determine venue from multiple possible paths
        const f = o.follower || {};
        const exAcc = f.exchangeAccount || {};
        const venue = exAcc.venue || f.accountType || 'unknown';
        
        const linkedTp = o.linkedTp ? `YES (${o.linkedTp.price})` : 'NO';
        const tag = o.tag || 'no-tag';
        const tpPct = f.takeProfitPct || 'N/A';
        const metaTp = o.meta?.tpOffsetPct || 'N/A';
        
        if (venue.toLowerCase().includes('bybit')) bybitCount++;
        if (venue.toLowerCase().includes('okx')) okxCount++;

        // Detailed dump for Bybit/OKX
        if (venue && (venue.toLowerCase().includes('bybit') || venue.toLowerCase().includes('okx'))) {
            console.log(`\n[${venue.toUpperCase()}] Order ${o._id} | Symbol=${o.symbol} | Tag=${tag} | Status=${o.status}`);
            console.log(`   LinkedTP: ${linkedTp}`);
            console.log(`   TP Pct (Follower): ${tpPct}`);
            console.log(`   TP Pct (Meta): ${metaTp}`);
            console.log(`   Price: ${o.price} | Qty: ${o.qty}`);
            if (!o.linkedTp) {
                console.log(`   WARNING: Missing Linked TP!`);
            }
        }
    });

    console.log(`\nSummary: Found ${bybitCount} Bybit orders, ${okxCount} OKX orders in last 50.`);

  } catch (error) {
    console.error('Error:', error);
  } finally {
    await mongoose.disconnect();
  }
}

run();
