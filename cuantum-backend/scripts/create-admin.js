// scripts/create-admin.js
import 'dotenv/config';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { User } from '../src/models.js';

async function main() {
  const email = 'admin@cuantum.io';
  const password = 'password';

  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'copier' });

  const existing = await User.findOne({ email });
  if (existing) {
    console.log('User already exists. Promoting to admin...');
    existing.role = 'admin';
    await existing.save();
    console.log('User promoted to admin.');
  } else {
    console.log('Creating new admin user...');
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);
    
    const newUser = new User({
      email,
      passwordHash,
      role: 'admin',
      status: 'active'
    });
    
    await newUser.save();
    console.log('Admin user created successfully.');
  }

  await mongoose.disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
