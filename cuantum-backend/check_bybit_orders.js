
import mongoose from 'mongoose';
import { Order, Follower, ExchangeAccount } from './src/models.js';
import dotenv from 'dotenv';

dotenv.config({ path: './.env' });

const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017/cuantum";

async function checkBybitOrders() {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to DB');

    try {
        const accs = await ExchangeAccount.find();
        console.log(`Found ${accs.length} exchange accounts`);
        accs.forEach(a => console.log(` - ${a._id}: ${a.venue} (${a.label})`));

        // List last 5 orders of any kind
        const recentOrders = await Order.find().sort({ createdAt: -1 }).limit(5).populate({
            path: 'follower',
            populate: { path: 'exchangeAccount' }
        });
        
        console.log(`Found ${recentOrders.length} recent orders`);
        for (const o of recentOrders) {
            const venue = o.follower?.exchangeAccount?.venue || 'UNKNOWN';
            console.log(`Order ${o._id} | Venue: ${venue} | Symbol: ${o.symbol} | Status: ${o.status} | Tag: ${o.tag}`);
             if (o.linkedTp) {
                console.log(`   -> LinkedTP: ${o.linkedTp}`);
            }
        }

    } catch (err) {
        console.error(err);
    } finally {
        await mongoose.disconnect();
    }
}

checkBybitOrders();
