
import mongoose from 'mongoose';
import { Order } from './src/models.js';
import dotenv from 'dotenv';
dotenv.config();

async function run() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to DB');

  const orders = await Order.find({})
    .sort({ createdAt: -1 })
    .limit(10);

  for (const o of orders) {
    console.log(`ID: ${o._id}, Symbol: ${o.symbol}, Tag: ${o.tag}, Status: ${o.status}, PnL: ${o.realizedPnl}, Price: ${o.price}, Filled: ${o.filledPrice}`);
    if (o.meta) console.log('Meta:', o.meta);
  }

  process.exit();
}

run();
