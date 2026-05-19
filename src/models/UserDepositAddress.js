// models/UserDepositAddress.js
import mongoose from 'mongoose';

const UserDepositAddressSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    index: true,
  },

  network: {
    type: String,
    enum: ['BEP20'],
    index: true,
  },
  address: {
    type: String,
    unique: true,
    index: true,
  },
  privateKey: {
    type: String, // stored for emergency recovery as requested
    select: false, // hidden by default for security
  },
  derivationIndex: {
    type: Number,
    unique: true,
  },
      lastSweepAt: Date,
  sweeping: Boolean,
}, { timestamps: true });

export default mongoose.model('UserDepositAddress', UserDepositAddressSchema);
