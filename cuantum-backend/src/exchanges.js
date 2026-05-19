// src/exchanges.js
import express from 'express';
import { authRequired } from './auth.js';
import { ExchangeAccount } from './models.js';
import { getClient, loadMarkets, normalizeSymbolInput, resolveMarketSymbol } from './adapters/exchanges.js';

const router = express.Router();

/**
 * Public: Get exchange limits/info (min notional, min amount)
 * Query: venue, symbol, accountType
 */
router.get('/info', async (req, res) => {
  try {
    const { venue, symbol = 'BTC/USDT', accountType = 'futures' } = req.query;
    if (!venue) return res.status(400).json({ error: 'Venue required' });

    const client = getClient(venue, {}, accountType);
    await loadMarkets(client);

    const unified = normalizeSymbolInput(venue, accountType, symbol);
    const marketSymbol = await resolveMarketSymbol(client, venue, unified, accountType);
    const market = client.markets[marketSymbol];

    if (!market) return res.status(404).json({ error: `Market ${marketSymbol} not found on ${venue}` });

    // Fetch current price to help FE calculate notional
    let price = 0;
    try {
       const ticker = await client.fetchTicker(marketSymbol);
       price = ticker.last;
    } catch (e) {
       console.log(`[ExchangeInfo] fetchTicker failed: ${e.message}`);
    }

    res.json({
      venue,
      symbol: marketSymbol,
      limits: market.limits,
      precision: market.precision,
      minCost: market.limits?.cost?.min,
      minAmount: market.limits?.amount?.min,
      contractSize: market.contractSize,
      price,
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * Create an exchange connection (per user)
 * Body: { venue, accountType?, label?, apiKey, apiSecret, apiPass? }
 */
router.post('/', authRequired, async (req, res) => {
  try {
    const uid = req.user?._id || req.user?.id;
    const {
      venue,
      accountType = 'futures',
      label = '',
      apiKey,
      apiSecret,
      apiPass = '',
    } = req.body || {};

    if (!venue)      return res.status(400).json({ error: 'venue required' });
    if (!apiKey)     return res.status(400).json({ error: 'apiKey required' });
    if (!apiSecret)  return res.status(400).json({ error: 'apiSecret required' });

    // Optional: sanity check venue id (ccxt id expected)
    const v = String(venue).toLowerCase();
    const allowed = ['binance', 'binanceusdm', 'okx', 'bybit', 'bitget'];
    if (!allowed.includes(v)) {
      return res.status(400).json({ error: `Unsupported venue: ${venue}` });
    }

    const doc = await ExchangeAccount.create({
      user: uid,
      venue: v,
      accountType,
      label,
      apiKey,
      apiSecret,
      apiPass,
    });

    res.json(doc);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * List user’s exchange accounts
 */
router.get('/', authRequired, async (req, res) => {
  try {
    const uid = req.user?._id || req.user?.id;
    const list = await ExchangeAccount.find({ user: uid }).sort({ createdAt: -1 }).lean();
    res.json(list);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * Get balance for a specific exchange account (USDT/USDC)
 */
router.get('/:id/balance', authRequired, async (req, res) => {
  try {
    const uid = req.user?._id || req.user?.id;
    const id = req.params.id;
    const exAcc = await ExchangeAccount.findOne({ _id: id, user: uid }).lean();

    if (!exAcc) return res.status(404).json({ error: 'Account not found or not owned by user' });

    const venue = (exAcc.venue || '').toLowerCase();
    const client = getClient(venue, {
      apiKey: exAcc.apiKey,
      apiSecret: exAcc.apiSecret,
      apiPass: exAcc.apiPass,
    });

    await loadMarkets(client);
    const bal = await client.fetchBalance();

    const pick = (sym) => {
      if (bal?.free?.[sym] != null) return bal.free[sym];
      if (bal?.total?.[sym] != null) return bal.total[sym];
      if (bal?.[sym]?.free != null) return bal[sym].free;
      if (bal?.[sym]?.total != null) return bal[sym].total;
      return 0;
    };

    let currency = 'USDT';
    let free = Number(pick('USDT') || 0);
    let total = Number(bal?.total?.USDT ?? bal?.USDT?.total ?? pick('USDT') ?? 0);

    if (!free && !total) {
      currency = 'USDC';
      free  = Number(pick('USDC') || 0);
      total = Number(bal?.total?.USDC ?? bal?.USDC?.total ?? pick('USDC') ?? 0);
    }

    res.json({ venue, accountType: exAcc.accountType || 'futures', currency, free, total });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * Update an exchange connection
 * Params: id
 * Body: { label, apiKey, apiSecret, apiPass, accountType, venue }
 */
router.put('/:id', authRequired, async (req, res) => {
  try {
    const uid = req.user?._id || req.user?.id;
    const { id } = req.params;
    const updates = req.body || {};

    // Security: only allow updating specific fields
    const allowed = ['label', 'apiKey', 'apiSecret', 'apiPass', 'accountType', 'venue'];
    const cleanUpdates = {};
    for (const k of allowed) {
      if (updates[k] !== undefined) cleanUpdates[k] = updates[k];
    }

    const doc = await ExchangeAccount.findOneAndUpdate(
      { _id: id, user: uid },
      { $set: cleanUpdates },
      { new: true }
    );

    if (!doc) return res.status(404).json({ error: 'Not found' });
    res.json(doc);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * Delete an exchange connection
 * Query: id
 */
router.delete('/', authRequired, async (req, res) => {
  try {
    const uid = req.user?._id || req.user?.id;
    const { id } = req.query;
    if (!id) return res.status(400).json({ error: 'id required' });

    const result = await ExchangeAccount.deleteOne({ _id: id, user: uid });
    if (result.deletedCount === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

export default router;
