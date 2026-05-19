
import mongoose from 'mongoose';
import { Order } from './src/models.js';
import dotenv from 'dotenv';
dotenv.config();

async function run() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to DB');

  // Find orders with negative realizedPnl
  const orders = await Order.find({ realizedPnl: { $lt: 0 } })
    .sort({ createdAt: -1 })
    .limit(5)
    .populate('follower');

  console.log(`Found ${orders.length} orders with negative PnL`);

  for (const o of orders) {
    console.log('--------------------------------------------------');
    console.log(`Order ID: ${o._id}`);
    console.log(`Symbol: ${o.symbol}`);
    console.log(`Side: ${o.side}`);
    console.log(`Realized PnL: ${o.realizedPnl}`);
    console.log(`Fee Charged: ${o.feeCharged}`);
    console.log(`PnL Settled: ${o.pnlSettled}`);
    console.log(`Meta:`, o.meta);
    console.log(`Filled Price: ${o.filledPrice}`);
    console.log(`Filled Qty: ${o.filledQty}`);
    console.log(`Created At: ${o.createdAt}`);
    console.log(`Updated At: ${o.updatedAt}`);
  }

  process.exit();
}

run();
