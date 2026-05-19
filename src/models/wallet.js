import mongoose, { Schema } from 'mongoose';

export const UserCredits = mongoose.model('UserCredits', new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', unique: true, index: true },
  balance: { type: Number, default: 0 },          // 1 credit = 1 USD (by default)
  currency: { type: String, default: 'CREDIT' },
}, { timestamps: true }));

// A user-submitted deposit request (USDT or BANK)
export const Deposits = mongoose.model('Deposits', new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', index: true, required: true },

  method: { type: String, enum: ['USDT', 'BANK'], required: true },
  amount: { type: Number, required: true },        // USD amount (your FE sends USD)
  currency: { type: String, default: 'USD' },

  meta: { type: Schema.Types.Mixed },              // txHash/network/fromAddress or bankRef/etc

  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },

  // admin audit fields
  approvedAt: { type: Date },
  approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  rejectedAt: { type: Date },
  rejectedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  rejectReason: { type: String },

}, { timestamps: true }));
