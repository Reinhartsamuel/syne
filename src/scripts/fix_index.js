
import mongoose from 'mongoose';
import dotenv from 'dotenv';
dotenv.config();

const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/copier';

async function run() {
  try {
    await mongoose.connect(uri);
    console.log('Connected to MongoDB');

    const collection = mongoose.connection.collection('followerfills');
    
    // List indexes
    const indexes = await collection.indexes();
    console.log('Current indexes:', indexes);

    // Drop 'follower_1' if it exists
    const exists = indexes.find(i => i.name === 'follower_1');
    if (exists) {
      console.log('Dropping index follower_1...');
      await collection.dropIndex('follower_1');
      console.log('Dropped follower_1');
    } else {
      console.log('Index follower_1 not found.');
    }

    // Drop 'follower_1_symbol_1' if it exists (cleanup just in case)
    // We want to recreate it properly via schema later
    
  } catch (e) {
    console.error('Error:', e);
  } finally {
    await mongoose.disconnect();
  }
}

run();
