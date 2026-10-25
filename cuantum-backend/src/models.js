// src/models.js
import mongoose, { Schema } from 'mongoose';
import bcrypt from 'bcryptjs';

/* ----------------------------- User ----------------------------- */
const UserSchema = new Schema(
  {
    email: { type: String, unique: true, required: true, index: true },
    passwordHash: { type: String, required: true },
    role: { type: String, default: 'user' }, // 'user' | 'admin'
    status: { type: String, default: 'active' }, // 'active' | 'banned'
    credits: { type: Number, default: 0 },

    // Referral
    referralCode: { type: String, unique: true, sparse: true },
    referrer: { type: Schema.Types.ObjectId, ref: 'User' },

    // Subscription
    subscriptionPlan: { type: String, default: 'none' }, // 'none', 'basic', 'pro'
    subscriptionStatus: { type: String, default: 'inactive' }, // 'inactive', 'active'
    subscriptionExpiry: { type: Date },
    maxRunningBots: { type: Number, default: 0 },
    maxStrategiesAccess: { type: Number, default: 0 },

    // Password reset
    resetPasswordToken: { type: String },
    resetPasswordExpires: { type: Date },
  },
  { timestamps: true }
);

UserSchema.methods.comparePassword = function (plain) {
  return bcrypt.compare(plain, this.passwordHash);
};

export const User =
  mongoose.models.User || mongoose.model('User', UserSchema);

/* --------------------------- Strategy --------------------------- */
const StrategySchema = new Schema(
  {
    name: { type: String, required: true },
    owner: { type: Schema.Types.ObjectId, ref: 'User' }, // admin
    source: { type: String, required: true }, // 'tv_webhook' | 'node_cuanterus_v2'
    secret: { type: String },
    status: { type: String, default: 'active' }, // 'active' | 'paused'
    config: { type: Schema.Types.Mixed, default: {} },
    tp_rules: { type: String, default: 'per_entry' }, // 'aggregated' | 'per_entry'

    // catalog fields
    isPublic: { type: Boolean, default: true },
    timeframe: { type: String, default: '5m' },
    marketType: { type: String, default: 'Futures' },
    description: { type: String, default: '' },
    roi24m: { type: Number, default: 0 },
    subscribers: { type: Number, default: 0 },
  },
  { timestamps: true }
);
StrategySchema.index({ status: 1, isPublic: 1 });

export const Strategy =
  mongoose.models.Strategy || mongoose.model('Strategy', StrategySchema);

/* ------------------------ Strategy State ------------------------ */
const StrategyStateSchema = new Schema(
  {
    strategyId: { type: Schema.Types.ObjectId, ref: 'Strategy', unique: true, index: true },
    json: { type: Schema.Types.Mixed, default: {} },
    lastHeartbeat: { type: Date, default: null },  // updated by runner
    entriesChecked: { type: Number, default: 0 },
    entriesTriggered: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const StrategyState =
  mongoose.models.StrategyState || mongoose.model('StrategyState', StrategyStateSchema);

/* ------------------------ Exchange Account ---------------------- */
const ExchangeAccountSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    venue: { type: String, required: true },             // binance, binanceusdm, okx, bybit, bitget
    accountType: { type: String, default: 'futures' },   // 'futures' | 'spot'
    label: { type: String, default: '' },
    apiKey: { type: String },
    apiSecret: { type: String },
    apiPass: { type: String },                            // passphrase for OKX/Bitget
    enabled: { type: Boolean, default: true },            // ✅ helpful for "Live" checks
  },
  { timestamps: true }
);
ExchangeAccountSchema.index({ user: 1, venue: 1 });

export const ExchangeAccount =
  mongoose.models.ExchangeAccount || mongoose.model('ExchangeAccount', ExchangeAccountSchema);

/* ----------------------------- Follower ------------------------- */
/**
 * NOTE: Your original fields were:
 *   user, strategy, exchangeAccount, enabled, accountType, marginMode, hedgeMode,
 *   live, sizeMode, pct, maxNotional, fixedUsd, leverage, symbolOverride, takeProfitPct, stopLossPct
 *
 * We’re adding:
 *   - capitalUSD (server enforces balance >= capital)
 *   - status ('active'|'paused') to mirror enabled
 *   - settings (Mixed) for future per-follower knobs
 *   - symbol (alias of symbolOverride) and virtuals:
 *       strategyId <-> strategy
 *       exchangeAccountId <-> exchangeAccount
 * so existing DB remains valid and new code expecting *Id props works.
 */
const FollowerSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', index: true },

    // Stored names (original)
    strategy: { type: Schema.Types.ObjectId, ref: 'Strategy', index: true },
    exchangeAccount: { type: Schema.Types.ObjectId, ref: 'ExchangeAccount', index: true },

    enabled: { type: Boolean, default: true },
    status: { type: String, default: 'active' },        // ✅ mirrors enabled

    // Copy sizing / risk controls
    capitalUSD: { type: Number, default: 0 },           // ✅ enforced against balance
    leverage: { type: Number, default: 3 },
    accountType: { type: String, default: 'futures' },
    marginMode: { type: String, default: 'cross' },
    hedgeMode: { type: Boolean, default: true },

    // Drawdown protection
    maxDrawdownPercent: { type: Number, default: 0 },   // 0 = disabled
    startBalance: { type: Number, default: 0 },         // Snapshot of total balance at creation

    // legacy/optional sizing knobs
    sizeMode: { type: String }, // 'fixed_usd' | 'wallet_pct'
    pct: { type: Number },
    maxNotional: { type: Number },
    fixedUsd: { type: Number },

    // symbol & settings
    symbolOverride: { type: String, default: '' },
    settings: { type: Schema.Types.Mixed, default: {} },
    takeProfitPct: { type: Number, default: null },
    stopLossPct: { type: Number, default: null },

    // UI helper (can be computed, keep for backward compatibility)
    live: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

// ---------- Virtuals for backward/forward compatibility ----------

// strategyId <-> strategy
FollowerSchema.virtual('strategyId')
  .get(function () { return this.strategy; })
  .set(function (v) { this.strategy = v; });

// exchangeAccountId <-> exchangeAccount
FollowerSchema.virtual('exchangeAccountId')
  .get(function () { return this.exchangeAccount; })
  .set(function (v) { this.exchangeAccount = v; });

// symbol (alias of symbolOverride)
FollowerSchema.virtual('symbol')
  .get(function () { return this.symbolOverride || ''; })
  .set(function (v) { this.symbolOverride = v || ''; });

FollowerSchema.index({ user: 1, strategy: 1 });
// Live-follower lookup used by the runner every loop to decide which
// strategies are dry-run only (see liveFollowerStrategyIdSet in runner.js).
FollowerSchema.index({ enabled: 1, live: 1, strategy: 1 });

export const Follower =
  mongoose.models.Follower || mongoose.model('Follower', FollowerSchema);

/* ------------------------------ Signal -------------------------- */
// One row per engine signal / trade event, used by the "Latest signals" table
// on the strategy detail page (`GET /api/strategy/:id/signals`).
//
// `payload` is the legacy webhook body (src/webhooks.js). The explicit fields
// below are written by the runner (src/services/signalLog.js) for every
// strategy source — V2 triggers, V3 triggers and grid lay/recenter/close
// events — including "signal-only" rows produced when a strategy has no live
// followers, so a strategy that routes nothing still shows what its engine
// decided. Never store follower ids or account details here: the read endpoint
// is per-strategy (not per-user) and must stay free of PII.
const SignalSchema = new Schema(
  {
    strategy: { type: Schema.Types.ObjectId, ref: 'Strategy', index: true },
    // strategy source that produced the row ('cuanterus_v2' | 'cuanterus_v3'
    // | 'cuanterus_grid_atr' | 'tv_webhook' | ...)
    source: { type: String },
    // 'entry' | 'lay' | 'recenter' | 'close' | 'skip' | 'cancel' | 'tp' | 'sl' | 'signal'
    type: { type: String, index: true },
    side: { type: String }, // 'buy' | 'sell' | null
    symbol: { type: String },
    timeframe: { type: String },
    venue: { type: String },
    price: { type: Number },
    qty: { type: Number },
    barTs: { type: Number }, // engine bar the decision was made on (ms)
    // 'live' = orders were routed to followers, 'signal-only' = decision
    // recorded with no live follower to execute it
    mode: { type: String },
    detail: { type: String }, // short human string rendered in the UI table
    meta: { type: Schema.Types.Mixed, default: {} },
    payload: { type: Schema.Types.Mixed },
    // Retention marker set ONLY on liveness heartbeat rows (meta.heartbeat).
    // The TTL index below expires heartbeat rows; real signal rows leave this
    // unset and are never touched (TTL ignores missing/non-date fields).
    heartbeatExpireAt: { type: Date },
  },
  { timestamps: true }
);

SignalSchema.index({ strategy: 1, createdAt: -1 });
// Retention for the periodic dry-run heartbeat rows only.
SignalSchema.index({ heartbeatExpireAt: 1 }, { expireAfterSeconds: 0 });

export const Signal =
  mongoose.models.Signal || mongoose.model('Signal', SignalSchema);

/* ------------------------------- Order -------------------------- */
const OrderSchema = new Schema(
  {
    follower: { type: Schema.Types.ObjectId, ref: 'Follower', index: true },
    // Owning strategy (set by the native runner paths; optional — pre-existing
    // docs without it remain valid). Index supports grid-leg reconciliation.
    strategy: { type: Schema.Types.ObjectId, ref: 'Strategy', index: true },
    // Mixed so it accepts ObjectId (webhook) OR native runner strings
    signal: { type: Schema.Types.Mixed },

    symbol: { type: String },
    side: { type: String },                     // 'buy' | 'sell'
    type: { type: String, default: 'limit' },
    qty: { type: Number },
    price: { type: Number },
    reduceOnly: { type: Boolean, default: false },
    isManual: { type: Boolean, default: false }, // Track manual trades
    leverage: { type: Number }, // Snapshot of leverage at creation

    venueOrderId: { type: String },
    status: { type: String, default: 'submitted' },
    
    // PnL Settlement
    realizedPnl: { type: Number }, // Actual PnL from CEX
    feeCharged: { type: Number },  // Fee amount deducted
    pnlSettled: { type: Boolean, default: false },
    
    // Meta
    error: { type: String },tag: { type: String },                      // 'entry' | 'tp_single' | 'tp_mass' | etc
    linkedTp: { type: Schema.Types.ObjectId, ref: 'Order' },
    
    // Filled info
    filledQty: { type: Number },
    filledPrice: { type: Number },
    realizedPnl: { type: Number },
    profitFee: { type: Number }, // Profit share fee deducted
    meta: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

// --- add near other models ---
export const RunnerControl = mongoose.model('RunnerControl', new Schema({
  _id: { type: String, default: 'global' },   // single doc id: "global"
  paused: { type: Boolean, default: false },  // when true, runner will skip processing
  note: String,                               // optional reason shown in logs
  updatedBy: { type: Schema.Types.ObjectId, ref:'User' }
}, { timestamps: true }));
// ... your existing imports & models above ...

export const FollowerFill = mongoose.model('FollowerFill', new Schema({
  follower: { type: Schema.Types.ObjectId, ref:'Follower', index:true }, // removed unique:true
  symbol: { type: String, required: true }, // added symbol field
  // Keep per-side buckets (hedge parity with Pine arrays)
  buyLegs: [{
    orderId: String,
    price: Number,
    qty: Number,
    filledAt: Date,
    // Store original contract size/details if needed
    rawQty: Number, 
  }],
  sellLegs: [{
    orderId: String,
    price: Number,
    qty: Number,
    filledAt: Date,
    rawQty: Number,
  }],
  // record last TP orderIds so we can cancel when switching to mass TP
  lastSingleTPIds: { type: [String], default: [] },
  lastMassTPId: { type: String, default: '' },
}, { timestamps:true }).index({ follower: 1, symbol: 1 }, { unique: true }));


export const PlatformConfig = mongoose.model('PlatformConfig', new Schema({
  profitFeePct: { type: Number, default: 0.25 }, // Fallback/Default
  basicFeePct: { type: Number, default: 0.25 },  // Basic user: 25%
  proFeePct: { type: Number, default: 0.15 },    // Pro user: 15%
  referralRewardPct: { type: Number, default: 0.01 }, // 1% of platform fee
  minWithdrawalAmount: { type: Number, default: 10 }, // Min amount to withdraw referral earnings
  
  idrRate: { type: Number, default: 16000 }, // IDR to USD rate (e.g. 1 USD = 16000 IDR)
  idrRateUpdatedAt: { type: Date },

  // Duitku Configuration
  duitkuMerchantCode: { type: String, default: '' },
  duitkuApiKey: { type: String, default: '' },
  duitkuSandbox: { type: Boolean, default: true },
  // Optional: toggle to enable/disable duitku
  duitkuEnabled: { type: Boolean, default: false },

  ads: { type: [{
    id: String,
    title: String,
    imageUrl: String,
    link: String,
    position: String,
    active: { type: Boolean, default: true }
  }], default: [] },
  pricing: { type: Schema.Types.Mixed, default: {} }
}, { timestamps: true }));

export const UserCredit = mongoose.model('UserCredit', new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', unique: true, index: true },
  balance: { type: Number, default: 0 },        // "credits" denom = 1 credit == 1 USDT fee unit
  currency: { type: String, default: 'CREDIT' },// label only
}, { timestamps: true }));

export const CreditTxn = mongoose.model('CreditTxn', new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  type: { type: String, enum: ['deposit','fee','adjust'], index: true },
  amount: { type: Number, required: true },     // + for deposit/adjust up, - for fee/adjust down
  meta: { type: Schema.Types.Mixed, default: {} }
}, { timestamps: true }));

export const ProfitLog = mongoose.model('ProfitLog', new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  follower: { type: Schema.Types.ObjectId, ref: 'Follower', index: true },
  strategy: { type: Schema.Types.ObjectId, ref: 'Strategy', index: true },
  profitUsd: { type: Number, required: true },  // reported realized profit in USD/USDT
  feeCharged: { type: Number, default: 0 },
  balanceAfter: { type: Number, default: 0 },
  tradeTime: { type: Date }, // actual trade time from exchange
  orderId: { type: String, index: true } // for idempotency
}, { timestamps: true }));

export const WithdrawalRequest = mongoose.model('WithdrawalRequest', new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', index: true, required: true },
  amount: { type: Number, required: true },
  address: { type: String, required: true },
  network: { type: String, required: true },
  status: { type: String, default: 'pending', enum: ['pending', 'approved', 'rejected'] },
  txHash: { type: String },
  adminNote: { type: String }
}, { timestamps: true }));

export const ProfitCheckpoint = mongoose.model('ProfitCheckpoint', new Schema({
  follower: { type: Schema.Types.ObjectId, ref: 'Follower', index: true },
  user:     { type: Schema.Types.ObjectId, ref: 'User', index: true },
  venue:    { type: String, index: true },           // 'binanceusdm' | 'bybit' | 'okx' | 'bitget'
  symbol:   { type: String, index: true },           // unified ccxt symbol used for that follower
  sinceTs:  { type: Number, default: 0 },            // ms epoch; next poll uses (sinceTs + 1)
}, { timestamps: true }));

export const Deposit = mongoose.model('Deposit', new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', index: true, required: true },
  method: { type: String, enum: ['USDT', 'BANK', 'DUITKU'], required: true },
  amount: { type: Number, required: true },        // USD amount
  currency: { type: String, default: 'USD' },
  meta: { type: Schema.Types.Mixed },              // txHash/network/fromAddress or bankRef/etc
  status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
  approvedAt: { type: Date },
  approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  rejectedAt: { type: Date },
  rejectedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  rejectReason: { type: String },
  // auto-deposit fields
  txHash: { type: String, index: true },
  auto: { type: Boolean, default: false },
}, { timestamps: true }));

export const UserDepositAddress = mongoose.model('UserDepositAddress', new Schema({
  user: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  network: { type: String, enum: ['BEP20'], index: true },
  address: { type: String, unique: true, index: true },
  derivationIndex: { type: Number, unique: true },
  lastSweepAt: Date,
  sweeping: Boolean,
}, { timestamps: true }));

export const StrategyAnalytics = mongoose.model(
  'StrategyAnalytics',
  new mongoose.Schema({
    strategy: { type: mongoose.Schema.Types.ObjectId, ref: 'Strategy', index: true },

    // snapshots
    roi24h: Number,
    roi7d: Number,
    roiAll: Number,

    winRate: Number,
    totalTrades: Number,
    profitFactor: Number,
    maxDrawdown: Number,

    updatedAt: { type: Date, default: Date.now },
  })
);


export const Order =
  mongoose.models.Order || mongoose.model('Order', OrderSchema);


/* --------------------- Wallet Configuration --------------------- */
const WalletConfigurationSchema = new Schema(
  {
    depositMnemonic: { type: String, default: '' },
    treasuryAddress: { type: String, default: '' },
    treasuryPrivateKey: { type: String, default: '' },
    coldWalletAddress: { type: String, default: '' },
    sweepMinUsdt: { type: Number, default: 10 },
    sweepGasTopupBnb: { type: String, default: '0.002' },
    treasurySweepThreshold: { type: Number, default: 1000 },
  },
  { timestamps: true }
);

export const WalletConfiguration =
  mongoose.models.WalletConfiguration || mongoose.model('WalletConfiguration', WalletConfigurationSchema);

const TradeEventSchema = new Schema(
  {
    strategy: { type: Schema.Types.ObjectId, ref: 'Strategy', index: true },
    follower: { type: Schema.Types.ObjectId, ref: 'Follower', index: true },
    venue: { type: String, index: true },
    symbol: { type: String, index: true },
    event: { type: String, index: true },
    side: { type: String },
    qty: { type: Number },
    price: { type: Number },
    orderId: { type: String, index: true },
    pnl: { type: Number, default: null },
    meta: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

export const TradeEvent =
  mongoose.models.TradeEvent || mongoose.model('TradeEvent', TradeEventSchema);
