// scripts/promote-admin.js
import 'dotenv/config';
import mongoose from 'mongoose';
import { User } from '../src/models.js';

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error('Usage: node scripts/promote-admin.js <email>');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'copier' });
  const user = await User.findOneAndUpdate(
    { email },
    { $set: { role: 'admin' } },
    { new: true }
  );
  if (!user) {
    console.error('No user found for', email);
  } else {
    console.log('Promoted:', { email: user.email, role: user.role, id: user._id.toString() });
  }
  await mongoose.disconnect();
}
main().catch(e => { console.error(e); process.exit(1); });
