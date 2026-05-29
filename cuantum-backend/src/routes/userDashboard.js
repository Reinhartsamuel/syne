import express from 'express';
import mongoose from 'mongoose';
import { authRequired } from '../auth.js';
import { ProfitLog, Follower, Strategy, UserCredit, User, CreditTxn, ExchangeAccount, PlatformConfig } from '../models.js';
import { getClient, loadMarkets, loadMarketsSafe } from '../adapters/exchanges.js';

const router = express.Router();

/**
 * GET /api/dashboard/profile
 * Returns:
 * - todayPnl: Today's profit for logged in user
 * - cumulativePnl: All-time profit for logged in user
 * - bots: List of user's followers (copied strategies)
 * - ads: List of ads
 */
router.get('/profile', authRequired, async (req, res) => {
  try {
    const userId = req.user._id || req.user.id;
    
    let objId;
    try {
      objId = new mongoose.Types.ObjectId(userId);
    } catch (e) {
      return res.status(400).json({ error: 'Invalid User ID' });
    }

    // 1. Today's PnL
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const todayPnlResult = await ProfitLog.aggregate([
      { 
        $match: { 
          user: objId, 
          createdAt: { $gte: startOfDay } 
        } 
      },
      { $group: { _id: null, total: { $sum: '$profitUsd' } } }
    ]);
    const todayPnl = todayPnlResult[0]?.total || 0;

    // 2. Cumulative PnL
    const cumulativePnlResult = await ProfitLog.aggregate([
      { 
        $match: { 
            user: objId
        } 
      },
      { $group: { _id: null, total: { $sum: '$profitUsd' } } }
    ]);
    const cumulativePnl = cumulativePnlResult[0]?.total || 0;

    // 3. Bots (Ongoing/Copied)
    const bots = await Follower.find({ user: userId })
      .populate('strategy', 'name roi24m description')
      .lean();

    // 4. Ads (Mock data for placement)
    const ads = [
      {
        id: 'ad_1',
        title: 'Join Premium Signal Group',
        imageUrl: 'https://placehold.co/600x200?text=Premium+Signals',
        link: 'https://t.me/example',
        position: 'bottom'
      },
      {
        id: 'ad_2',
        title: 'Zero Fee for New Users',
        imageUrl: 'https://placehold.co/600x200?text=Zero+Fee',
        link: '/pricing',
        position: 'sidebar'
      }
    ];

    // 5. Credit Balance
    const credit = await UserCredit.findOne({ user: userId });
    const creditBalance = credit ? credit.balance : 0;

    // 6. User Subscription Info
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Lazy update status if expired
    if (user.subscriptionStatus === 'active' && user.subscriptionExpiry && new Date() > user.subscriptionExpiry) {
      user.subscriptionStatus = 'inactive';
      await user.save();
    }

    const subscription = {
      plan: user.subscriptionPlan,
      status: user.subscriptionStatus,
      expiry: user.subscriptionExpiry,
      maxBots: user.maxRunningBots,
      maxStrategies: user.maxStrategiesAccess
    };

    // 7. Exchange Accounts (Metadata only, no balance fetch)
    const exchangeAccounts = await ExchangeAccount.find({ user: userId, enabled: true }).lean();
    const exchanges = exchangeAccounts.map(acc => ({
        id: acc._id,
        venue: acc.venue,
        label: acc.label,
        assets: null // Will be fetched separately
    }));

    // 8. Subscription History
    const subscriptionHistory = await CreditTxn.find({
      user: userId,
      type: 'fee',
      'meta.description': { $regex: /Subscription/i }
    })
    .sort({ createdAt: -1 })
    .limit(10)
    .lean();

    // 9. Referral Info
    // Only generate referral code for Pro users
    if (user.subscriptionPlan === 'pro' && !user.referralCode) {
      try {
        user.referralCode = Math.random().toString(36).substring(2, 8).toUpperCase();
        await user.save();
      } catch (err) {
        console.warn('Failed to auto-generate referral code:', err.message);
      }
    }

    const referral = {
      code: user.subscriptionPlan === 'pro' ? user.referralCode : null,
      referrer: user.referrer
    };

    res.json({
      ok: true,
      data: {
        email: user.email, 
        todayPnl,
        cumulativePnl,
        bots,
        ads: (await PlatformConfig.findOne())?.ads || ads, 
        creditBalance,
        subscription,
        referral, 
        exchanges,
        subscriptionHistory
      }
    });
  } catch (e) {
    console.error('[userDashboard] profile error', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * GET /api/dashboard/balances
 * Returns: Real-time balances for connected exchanges
 */
router.get('/balances', authRequired, async (req, res) => {
  try {
    const userId = req.user._id || req.user.id;
    const exchangeAccounts = await ExchangeAccount.find({ user: userId, enabled: true }).lean();
    
    const exchanges = await Promise.all(exchangeAccounts.map(async (acc) => {
      try {
        const client = getClient(acc.venue, {
          apiKey: acc.apiKey,
          apiSecret: acc.apiSecret,
          apiPass: acc.apiPass
        }, acc.accountType || 'futures');

        // Pre-load markets safely so CCXT's internal loadMarkets doesn't throw on fetchBalance
        await loadMarketsSafe(client);

        // Fetch balance with timeout
        let balance = {};
        try {
           // 15 second timeout for balance fetch
           balance = await Promise.race([
              client.fetchBalance(),
              new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 15000))
           ]);
        } catch (err) {
          console.warn(`[Dashboard] Failed to fetch balance for ${acc.venue} (${acc._id}):`, err.message);
          return {
            id: acc._id,
            venue: acc.venue,
            label: acc.label,
            error: 'Failed to fetch balance',
            assets: { USDT: 0, ETH: 0, BTC: 0 }
          };
        }

        const assets = {
          USDT: balance.total?.USDT || balance.USDT?.total || 0,
          ETH: balance.total?.ETH || balance.ETH?.total || 0,
          BTC: balance.total?.BTC || balance.BTC?.total || 0
        };

        return {
          id: acc._id,
          venue: acc.venue,
          label: acc.label,
          assets
        };
      } catch (e) {
        return {
          id: acc._id,
          venue: acc.venue,
          label: acc.label,
          error: e.message,
          assets: { USDT: 0, ETH: 0, BTC: 0 }
        };
      }
    }));

    res.json({ ok: true, data: exchanges });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * GET /api/dashboard/pricing
 * Returns pricing plans
 */
router.get('/pricing', async (req, res) => {
  try {
    const cfg = await PlatformConfig.findOne() || {};
    const basicFee = (Number(cfg.basicFeePct ?? 0.25) * 100).toFixed(0);
    const proFee = (Number(cfg.proFeePct ?? 0.15) * 100).toFixed(0);

    const plans = [
      {
        id: 'basic',
        name: 'Basic',
        price: 19,
        currency: 'USD',
        interval: 'month',
        description: 'For starters.',
        features: [
          '1 Strategy Access',
          '3 Running Bots',
          'Monthly Subscription',
          `${basicFee}% Profit Sharing Fee`
        ],
        cta: 'Subscribe Now'
      },
      {
        id: 'pro',
        name: 'Pro',
        price: 29,
        currency: 'USD',
        interval: 'month',
        description: 'For serious traders.',
        features: [
          '3 Strategy Access',
          '10 Running Bots',
          'Monthly Subscription',
          `${proFee}% Profit Sharing Fee`
        ],
        cta: 'Subscribe Now'
      }
    ];

    res.json({ 
      ok: true, 
      data: {
        plans,
        fees: { basic: basicFee, pro: proFee }
      }
    });
  } catch (e) {
    console.error('[userDashboard] pricing error', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/dashboard/subscribe
 * Subscribe to a plan using user credits
 */
router.post('/subscribe', authRequired, async (req, res) => {
  try {
    const userId = req.user._id || req.user.id;
    const { planId } = req.body;

    if (!['basic', 'pro'].includes(planId)) {
      return res.status(400).json({ ok: false, error: 'Invalid plan ID' });
    }

    const plans = {
      basic: { price: 19, maxBots: 3, maxStrategies: 1 },
      pro: { price: 29, maxBots: 10, maxStrategies: 3 }
    };

    const selectedPlan = plans[planId];

    // Check balance
    const userCredit = await UserCredit.findOne({ user: userId });
    if (!userCredit || userCredit.balance < selectedPlan.price) {
      return res.status(400).json({ ok: false, error: 'Insufficient credits' });
    }

    // Deduct credits
    userCredit.balance -= selectedPlan.price;
    await userCredit.save();

    // Log transaction
    await CreditTxn.create({
      user: userId,
      type: 'fee', // or 'subscription'
      amount: -selectedPlan.price,
      meta: { description: `Subscription to ${planId} plan` }
    });

    // Update User Subscription
    const user = await User.findById(userId);
    user.subscriptionPlan = planId;
    user.subscriptionStatus = 'active';
    user.maxRunningBots = selectedPlan.maxBots;
    user.maxStrategiesAccess = selectedPlan.maxStrategies;
    
    // Set expiry to 30 days from now
    const now = new Date();
    const expiry = new Date(now.setDate(now.getDate() + 30));
    user.subscriptionExpiry = expiry;
    
    await user.save();

    res.json({ ok: true, message: `Subscribed to ${planId} plan successfully` });
  } catch (e) {
    console.error('[userDashboard] subscribe error', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;
