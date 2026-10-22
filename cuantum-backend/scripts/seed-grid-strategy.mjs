// scripts/seed-grid-strategy.mjs
// ---------------------------------------------------------------------------
// Idempotent seeder for the Grid ATR strategy (source: cuanterus_grid_atr).
//
// Creates a single catalog strategy with a conservative, forward-testable
// config. Safe: with all followers disabled (current state) the runner scans
// the strategy but routes nothing. Real-money flow only starts when a funded
// follower is explicitly enabled on this strategy.
//
// Usage (from cuantum-backend):  node scripts/seed-grid-strategy.mjs
// Reads MONGODB_URI via dotenv from the backend .env — values are never printed.
// ---------------------------------------------------------------------------
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dotenv = (await import(
  join(here, '..', 'node_modules', 'dotenv', 'lib', 'main.js')
)).default;
dotenv.config({ path: join(here, '..', '.env') });

if (!process.env.MONGODB_URI) {
  console.error('MONGODB_URI missing after dotenv load — aborting.');
  process.exit(1);
}

const { default: mongoose } = await import(
  join(here, '..', 'node_modules', 'mongoose', 'index.js')
);
await mongoose.connect(process.env.MONGODB_URI, { dbName: 'copier' });

// NOTE: strict:false so every catalog field persists (an empty schema under
// strict mode silently strips fields — see the 2026-10-21 empty-doc incident).
const O = mongoose.Schema.Types.ObjectId;
const M = mongoose.Schema.Types.Mixed;
const Strategy =
  mongoose.models.Strategy ||
  mongoose.model(
    'Strategy',
    new mongoose.Schema(
      {
        name: { type: String, required: true },
        owner: O,
        source: { type: String, required: true },
        secret: String,
        status: { type: String, default: 'active' },
        config: { type: M, default: {} },
        tp_rules: { type: String, default: 'per_entry' },
        isPublic: { type: Boolean, default: true },
        timeframe: { type: String, default: '5m' },
        marketType: { type: String, default: 'Futures' },
        description: { type: String, default: '' },
        roi24m: { type: Number, default: 0 },
        subscribers: { type: Number, default: 0 },
      },
      { strict: false, timestamps: true },
    ),
  );

const NAME = 'Cuantum Grid ATR — BTC/USDT';
const SOURCE = 'cuanterus_grid_atr';

// Conservative forward-test defaults:
//  - long mode: buy legs below base only (no naked short exposure)
//  - trend filter EMA(50) on the ATR TF: lay only in an uptrend
//  - per-leg SL at 2x ATR caps the loss of a filled leg on a reversal;
//    TP at 1x ATR targets grid scalps
//  - whole-ladder notional cap 200 USD -> per-leg = cap / nLegs
const CONFIG = {
  symbol: 'BTCUSDT',
  atrTf: '4h',
  atrPeriod: 20,
  gridLevels: 4, // per side
  atrMult: 1,
  gridMode: 'long',
  trendEmaFast: 0,
  trendEmaSlow: 50,
  recenterMult: 3,
  idleBars: 6, // 6 x 4h = 24h idle before recenter
  tpAtrMult: 1,
  slAtrMult: 2,
  qtyPerLevelUsd: 0, // 0 = auto (maxGridNotionalUsd / levels)
  maxGridNotionalUsd: 200,
  maxRecenters: 12,
};

// Inherit the catalog owner from an existing strategy (no hardcoding).
// NOTE: the lookup must NOT be filtered by this strategy's own NAME — on the
// first run the grid strategy does not exist yet, so that query always came
// back empty and shipped a doc with no owner (the seeder then failed its own
// verification, leaving an empty strategy behind).
const anyStrategy = await Strategy.findOne({ owner: { $ne: null } })
  .sort({ createdAt: -1 })
  .select('owner')
  .lean();
const owner = anyStrategy?.owner;
if (!owner) {
  console.error(
    'No existing strategy to inherit an owner from — create/seed the catalog first.',
  );
  process.exit(1);
}

const existing = await Strategy.findOne({ name: NAME, source: SOURCE }).lean();
if (existing) {
  await Strategy.updateOne(
    { _id: existing._id },
    { $set: { config: CONFIG, status: 'active', isPublic: true, owner } },
  );
  console.log(`Updated existing grid strategy ${existing._id} (${NAME})`);
} else {
  const s = await Strategy.create({
    name: NAME,
    owner,
    source: SOURCE,
    status: 'active',
    isPublic: true,
    timeframe: CONFIG.atrTf,
    marketType: 'Futures',
    description:
      'Volatility-scaled multi-leg grid (ATR spacing) with trend filter, ' +
      'per-leg ATR TP/SL, recenter on deviation/trend flip, notional caps.',
    config: CONFIG,
    tp_rules: 'per_entry',
  });
  console.log(`Created grid strategy ${s._id} (${NAME})`);
}

// Verify the document actually persisted its fields.
const check = await Strategy.findOne({ name: NAME, source: SOURCE }).lean();
if (!check?.config?.atrTf || !check.owner) {
  console.error('SEED VERIFICATION FAILED — document incomplete:', check);
  process.exit(1);
}
console.log(
  `Seed verified: source=${check.source} owner=${String(check.owner)} atrTf=${check.config.atrTf} slAtrMult=${check.config.slAtrMult}`,
);

await mongoose.disconnect();
