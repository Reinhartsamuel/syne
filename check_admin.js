
import 'dotenv/config';
import mongoose from 'mongoose';
import { User } from './src/models.js';

async function main() {
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'copier' });
  const user = await User.findOne({ email: 'admin@cuantum.io' });
  console.log('User found:', user);
  await mongoose.disconnect();
}
main();
