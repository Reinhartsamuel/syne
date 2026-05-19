
import mongoose from 'mongoose';
import { TradeEvent, Strategy } from './src/models.js';
import 'dotenv/config';

async function check() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'copier' });
  console.log('Connected to DB');

  const count = await TradeEvent.countDocuments({});
  console.log('Total TradeEvents:', count);

  const strategies = await Strategy.find({});
  console.log('Strategies:', strategies.map(s => ({ id: s._id, name: s.name })));

  if (strategies.length > 0) {
    const sId = strategies[0]._id;
    const events = await TradeEvent.find({ strategy: sId });
    console.log(`Events for strategy ${sId}:`, events.length);
    if (events.length > 0) {
        console.log('Sample event:', events[0]);
    }
  }

  process.exit();
}

check();
