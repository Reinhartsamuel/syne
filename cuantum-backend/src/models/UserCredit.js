import mongoose from 'mongoose';

const UserCreditSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    unique: true,
    index: true
  },
  balance: {
    type: Number,
    default: 0
  }
}, { timestamps: true });

export default mongoose.model('UserCredit', UserCreditSchema);
