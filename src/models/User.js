// src/models/User.js
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const UserSchema = new mongoose.Schema({
  email: { type: String, unique: true, index: true },
  passwordHash: { type: String, required: true },
  role: { type: String, default: 'user' }, // 'user' | 'admin'
  status: { type: String, default: 'active' }, // 'active' | 'banned'
  // wallet/credits
  credits: { type: Number, default: 0 },
  currency: { type: String, default: 'USD' },
  
  // Subscription
  subscriptionPlan: { type: String, default: 'none' }, // 'none', 'basic', 'pro'
  subscriptionStatus: { type: String, default: 'inactive' }, // 'inactive', 'active'
  subscriptionExpiry: { type: Date },
  maxRunningBots: { type: Number, default: 0 },
  maxStrategiesAccess: { type: Number, default: 0 },
  
  // Password Reset
  resetPasswordToken: { type: String },
  resetPasswordExpires: { type: Date },
}, { timestamps: true });

UserSchema.methods.comparePassword = function (plain) {
  return bcrypt.compare(plain, this.passwordHash);
};

export default mongoose.models.User || mongoose.model('User', UserSchema);
