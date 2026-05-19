import mongoose, { Schema } from 'mongoose';

const DepositSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  method: { type: String, enum: ['USDT', 'BANK'], required: true },
  amount: { type: Number, required: true },
  currency: { type: String, default: 'USD' },
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
  meta: { type: Object },   // txHash, bankRef, notes
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

export default mongoose.model('Deposit', DepositSchema);