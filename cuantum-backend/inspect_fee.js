
import mongoose from 'mongoose';
import { Order } from './src/models.js';
import dotenv from 'dotenv';
dotenv.config();

async function run() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to DB');

  const o = await Order.findById('6986c40c3253d65e2516553b');
  console.log(`Order ID: ${o._id}`);
  console.log(`Realized PnL: ${o.realizedPnl}`);
  console.log(`Fee Charged: ${o.feeCharged}`);
  console.log(`PnL Settled: ${o.pnlSettled}`);

  process.exit();
}

run();
