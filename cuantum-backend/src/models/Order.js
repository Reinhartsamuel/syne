import mongoose from 'mongoose';

const OrderSchema = new mongoose.Schema(
  {
    follower: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Follower',
      index: true,
      required: true,
    },
    symbol: { type: String, required: true, index: true },
    side: { type: String, enum: ['buy', 'sell'], required: true },
    type: { type: String, enum: ['limit', 'market'], default: 'limit' },
    qty: { type: Number, required: true },
    price: { type: Number, required: true },
    leverage: { type: Number }, // Snapshot of leverage used
    initialMargin: { type: Number }, // Snapshot of margin cost
    reduceOnly: { type: Boolean, default: false },
    venueOrderId: { type: String, index: true },
    status: {
      type: String,
      enum: ['submitted', 'open', 'filled', 'canceled', 'failed', 'closed'],
      default: 'submitted',
      index: true,
    },
    tag: {
      type: String,
      enum: ['entry', 'tp', 'sl'],
      index: true,
      required: true,
    },
    note: { type: String },
    realizedPnl: {
      type: Number,
      default: 0,
      index: true,
    },
    feeCharged: { type: Number }, // Amount of fee deducted (USD)
    pnlSettled: { type: Boolean, default: false }, // If PnL/Fee has been processed

    strategyId: {
      type: mongoose.Schema.Types.ObjectId,
      index: true,
    },
    linkedTp: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
    },
  },
  
  { timestamps: true }
);

// 🔑 CRITICAL FIX
export default mongoose.models.Order ||
  mongoose.model('Order', OrderSchema);
