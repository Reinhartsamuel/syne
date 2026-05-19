// src/followers.js
import express from 'express';
import { Follower, Strategy, ExchangeAccount, User } from './models.js';
import { authRequired } from './auth.js';

// Be extra-safe with adapter imports in case named exports differ
import * as exAdapter from './adapters/exchanges.js';
const { getClient, loadMarkets } = exAdapter;

const router = express.Router();

/**
 * GET /api/followers
 * Returns user's followers with populated strategy & exchangeAccount
 */
router.get('/', authRequired, async (req, res) => {
  try {
    const rows = await Follower.find({ user: req.user._id })
      .populate({ path: 'strategy', select: 'name status source config timeframe marketType' })
      .populate({ path: 'exchangeAccount', select: 'venue accountType label enabled' })
      .sort({ createdAt: -1 })
      .lean();

    // Shape a bit for FE
    const out = rows.map(r => ({
      _id: r._id,
      enabled: r.enabled,
      live: r.live ?? false,
      createdAt: r.createdAt,
      leverage: r.leverage,
      accountType: r.accountType,
      marginMode: r.marginMode,
      hedgeMode: r.hedgeMode,
      capitalUSD: r.capitalUSD ?? r.fixedUsd ?? 0,
      symbol: r.symbolOverride || '',
      settings: r.settings || {},
      strategy: r.strategy && typeof r.strategy === 'object' ? {
        _id: r.strategy._id,
        name: r.strategy.name,
        status: r.strategy.status,
        source: r.strategy.source,
        config: r.strategy.config,
        timeframe: r.strategy.timeframe,
        marketType: r.strategy.marketType,
      } : r.strategy,
      exchangeAccount: r.exchangeAccount && typeof r.exchangeAccount === 'object' ? {
        _id: r.exchangeAccount._id,
        venue: r.exchangeAccount.venue,
        accountType: r.exchangeAccount.accountType,
        label: r.exchangeAccount.label,
        enabled: r.exchangeAccount.enabled,
      } : r.exchangeAccount,
    }));

    res.json(out);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * GET /api/followers/:id
 * Get single follower details
 */
router.get('/:id', authRequired, async (req, res) => {
  try {
    const f = await Follower.findOne({ _id: req.params.id, user: req.user._id })
      .populate('strategy')
      .populate('exchangeAccount')
      .lean();
    if (!f) return res.status(404).json({ error: 'Not found' });
    res.json(f);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * POST /api/followers
 * Create a copy-bot (follower) — validates capital <= available balance
 * Body: { strategyId, exchangeAccountId, capitalUSD, leverage, accountType, marginMode, hedgeMode, symbol, settings, enabled }
 */
router.post('/', authRequired, async (req, res) => {
  try {
    const {
      strategyId,
      exchangeAccountId,
      capitalUSD,
      leverage,
      accountType,
      marginMode,
      hedgeMode,
      symbol,
      settings,
      enabled = true,
    } = req.body || {};

    if (!strategyId) return res.status(400).json({ error: 'strategyId required' });
    if (!exchangeAccountId) return res.status(400).json({ error: 'exchangeAccountId required' });

    const strategy = await Strategy.findById(strategyId).lean();
    if (!strategy) return res.status(404).json({ error: 'Strategy not found' });

    // Subscription Check
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    if (user.subscriptionStatus !== 'active' || (user.subscriptionExpiry && new Date() > user.subscriptionExpiry)) {
         return res.status(403).json({ error: 'Active subscription required. Please upgrade your plan.' });
    }

    if (enabled) {
        const currentActiveFollowers = await Follower.find({ user: req.user._id, status: 'active' });
        const currentRunningBots = currentActiveFollowers.length;
        
        // Check Max Running Bots
        if (currentRunningBots >= user.maxRunningBots) {
            return res.status(403).json({ error: `You have reached your limit of ${user.maxRunningBots} running bots. Upgrade to add more.` });
        }

        // Check Strategy Access
        const uniqueStrategies = new Set(currentActiveFollowers.map(f => f.strategy.toString()));
        // If this strategy is NOT already in the active list, check limit
        if (!uniqueStrategies.has(strategyId) && uniqueStrategies.size >= user.maxStrategiesAccess) {
             return res.status(403).json({ error: `You have reached your limit of ${user.maxStrategiesAccess} strategies. Upgrade to access more.` });
        }
    }

    const exAcc = await ExchangeAccount.findOne({ _id: exchangeAccountId, user: req.user._id }).lean();
    if (!exAcc) return res.status(404).json({ error: 'Exchange account not found' });
    if (exAcc.enabled === false) return res.status(400).json({ error: 'Exchange account is disabled' });

    const cap = Number(capitalUSD || 0);
    if (!(cap > 0)) return res.status(400).json({ error: 'capitalUSD must be > 0' });

    // Live balance check via ccxt
    const venue = (exAcc.venue || '').toLowerCase();
    const client = getClient(venue, {
      apiKey: exAcc.apiKey,
      apiSecret: exAcc.apiSecret,
      apiPass: exAcc.apiPass,
    });
    await loadMarkets(client);
    const bal = await client.fetchBalance();

    const freeUSDT = bal?.free?.USDT ?? bal?.USDT?.free ?? 0;
    const freeUSDC = bal?.free?.USDC ?? bal?.USDC?.free ?? 0;
    const availableUSD = Number(freeUSDT || 0) || Number(freeUSDC || 0) || 0;

    // Capture total balance for drawdown baseline
    const totalUSDT = bal?.total?.USDT ?? bal?.USDT?.total ?? freeUSDT;
    const totalUSDC = bal?.total?.USDC ?? bal?.USDC?.total ?? freeUSDC;
    const totalUSD = Number(totalUSDT || 0) || Number(totalUSDC || 0) || availableUSD;

    if (cap > availableUSD) {
      return res.status(400).json({
        error: `capitalUSD exceeds available balance: requested ${cap} > available ${availableUSD}`,
      });
    }

    const doc = await Follower.create({
      user: req.user._id,
      strategy: strategy._id,
      exchangeAccount: exAcc._id,
      enabled: !!enabled,
      status: enabled ? 'active' : 'paused',
      capitalUSD: cap,
      leverage: Number(leverage || 1),
      accountType: (accountType || exAcc.accountType || 'futures'),
      marginMode: (marginMode || 'cross'),
      hedgeMode: !!hedgeMode,
      symbolOverride: symbol || '',
      settings: settings || {},
      
      // Drawdown protection
      maxDrawdownPercent: Number(req.body.maxDrawdownPercent || 0),
      startBalance: totalUSD,
    });

    res.json({ ok: true, followerId: doc._id });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * PATCH /api/followers/:id
 * Update follower (enable/disable, sizing, etc.)
 */
router.patch('/:id', authRequired, async (req, res) => {
  try {
    const id = req.params.id;
    const allow = ['enabled','status','capitalUSD','leverage','accountType','marginMode','hedgeMode','symbolOverride','settings','maxDrawdownPercent'];
    const set = {};
    for (const k of allow) if (k in req.body) set[k] = req.body[k];

    // Check limits if enabling
    // Normalize string booleans from JSON payload to prevent bypass
    if (set.enabled === 'true') set.enabled = true;
    if (set.enabled === 'false') set.enabled = false;

    if (set.enabled === true || set.status === 'active') {
         const user = await User.findById(req.user._id);
         if (!user) return res.status(404).json({ error: 'User not found' });

         if (user.subscriptionStatus !== 'active' || (user.subscriptionExpiry && new Date() > user.subscriptionExpiry)) {
              return res.status(403).json({ error: 'Active subscription required. Please upgrade your plan.' });
         }
 
         const existingFollower = await Follower.findOne({ _id: id, user: req.user._id });
         if (!existingFollower) return res.status(404).json({ error: 'Follower not found' });

         const currentActiveFollowers = await Follower.find({ user: req.user._id, status: 'active', _id: { $ne: id } });
         const currentRunningBots = currentActiveFollowers.length;
         
         if (currentRunningBots >= user.maxRunningBots) {
             return res.status(403).json({ error: `Limit reached: ${user.maxRunningBots} running bots. Upgrade to add more.` });
         }
 
         const uniqueStrategies = new Set(currentActiveFollowers.map(fw => fw.strategy.toString()));
         if (!uniqueStrategies.has(existingFollower.strategy.toString()) && uniqueStrategies.size >= user.maxStrategiesAccess) {
              return res.status(403).json({ error: `Limit reached: ${user.maxStrategiesAccess} strategies. Upgrade to access more.` });
         }

         const exAcc = await ExchangeAccount.findOne({ _id: existingFollower.exchangeAccount, user: req.user._id }).lean();
         if (!exAcc) return res.status(404).json({ error: 'Exchange account not found' });
         if (exAcc.enabled === false) return res.status(400).json({ error: 'Exchange account is disabled' });

         const venue = (exAcc.venue || '').toLowerCase();
         const client = getClient(venue, {
           apiKey: exAcc.apiKey,
           apiSecret: exAcc.apiSecret,
           apiPass: exAcc.apiPass,
         });
         await loadMarkets(client);
         const bal = await client.fetchBalance();
         const freeUSDT = bal?.free?.USDT ?? bal?.USDT?.free ?? 0;
         const freeUSDC = bal?.free?.USDC ?? bal?.USDC?.free ?? 0;
         const availableUSD = Number(freeUSDT || 0) || Number(freeUSDC || 0) || 0;
         const totalUSDT = bal?.total?.USDT ?? bal?.USDT?.total ?? freeUSDT;
         const totalUSDC = bal?.total?.USDC ?? bal?.USDC?.total ?? freeUSDC;
         const totalUSD = Number(totalUSDT || 0) || Number(totalUSDC || 0) || availableUSD;
         set.startBalance = totalUSD;
    }

    const updated = await Follower.findOneAndUpdate(
      { _id: id, user: req.user._id },
      { $set: set, $currentDate: { updatedAt: true } },
      { new: true }
    )
      .populate({ path:'strategy', select:'name status source config' })
      .populate({ path:'exchangeAccount', select:'venue accountType label enabled' })
      .lean();

    if (!updated) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true, follower: updated });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * POST /api/followers/:id/toggle
 * Flip enabled/paused
 */
router.post('/:id/toggle', authRequired, async (req, res) => {
  try {
    const id = req.params.id;
    const f = await Follower.findOne({ _id: id, user: req.user._id }).lean();
    if (!f) return res.status(404).json({ error: 'Not found' });

    const next = !f.enabled;

    // Check limits if enabling
    if (next) {
        const user = await User.findById(req.user._id);
        if (!user) return res.status(404).json({ error: 'User not found' });

        if (user.subscriptionStatus !== 'active' || (user.subscriptionExpiry && new Date() > user.subscriptionExpiry)) {
             return res.status(403).json({ error: 'Active subscription required. Please upgrade your plan.' });
        }

        const currentActiveFollowers = await Follower.find({ user: req.user._id, status: 'active', _id: { $ne: id } });
        const currentRunningBots = currentActiveFollowers.length;
        
        if (currentRunningBots >= user.maxRunningBots) {
            return res.status(403).json({ error: `Limit reached: ${user.maxRunningBots} running bots. Upgrade to add more.` });
        }

        const uniqueStrategies = new Set(currentActiveFollowers.map(fw => fw.strategy.toString()));
        if (!uniqueStrategies.has(f.strategy.toString()) && uniqueStrategies.size >= user.maxStrategiesAccess) {
             return res.status(403).json({ error: `Limit reached: ${user.maxStrategiesAccess} strategies. Upgrade to access more.` });
        }

        const exAcc = await ExchangeAccount.findOne({ _id: f.exchangeAccount, user: req.user._id }).lean();
        if (!exAcc) return res.status(404).json({ error: 'Exchange account not found' });
        if (exAcc.enabled === false) return res.status(400).json({ error: 'Exchange account is disabled' });

        const venue = (exAcc.venue || '').toLowerCase();
        const client = getClient(venue, {
          apiKey: exAcc.apiKey,
          apiSecret: exAcc.apiSecret,
          apiPass: exAcc.apiPass,
        });
        await loadMarkets(client);
        const bal = await client.fetchBalance();
        const freeUSDT = bal?.free?.USDT ?? bal?.USDT?.free ?? 0;
        const freeUSDC = bal?.free?.USDC ?? bal?.USDC?.free ?? 0;
        const availableUSD = Number(freeUSDT || 0) || Number(freeUSDC || 0) || 0;
        const totalUSDT = bal?.total?.USDT ?? bal?.USDT?.total ?? freeUSDT;
        const totalUSDC = bal?.total?.USDC ?? bal?.USDC?.total ?? freeUSDC;
        const totalUSD = Number(totalUSDT || 0) || Number(totalUSDC || 0) || availableUSD;
        f.startBalance = totalUSD;
    }

    const set = { enabled: next, status: next ? 'active' : 'paused' };
    if (next) set.startBalance = f.startBalance;
    const updated = await Follower.findOneAndUpdate(
      { _id: id, user: req.user._id },
      { $set: set, $currentDate: { updatedAt: true } },
      { new: true }
    ).lean();

    res.json({ ok: true, enabled: updated.enabled, status: updated.status });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/**
 * DELETE /api/followers/:id
 * Remove a follower (bot)
 */
router.delete('/:id', authRequired, async (req, res) => {
  try {
    const id = req.params.id;
    const result = await Follower.deleteOne({ _id: id, user: req.user._id });
    if (result.deletedCount === 0) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

export default router;
