import express from 'express';
import mongoose from 'mongoose';
import { authRequired, adminRequired } from '../auth.js';
import { 
  PlatformConfig, User, Strategy, Follower, 
  UserCredit, CreditTxn, Deposit, WalletConfiguration
} from '../models.js';

const router = express.Router();

// Middleware to ensure admin access
router.use(authRequired, adminRequired);

/* -------------------------------------------------------------------------- */
/*                                CONFIGURATION                               */
/* -------------------------------------------------------------------------- */

// GET /api/admin/config
router.get('/config', async (req, res) => {
  try {
    const cfg = await PlatformConfig.findOne() || await PlatformConfig.create({});
    res.json({ ok: true, data: cfg });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/config
// Updates fees, ads, pricing (treasury/mnemonic managed by env)
router.post('/config', async (req, res) => {
  try {
    const cfg = await PlatformConfig.findOne() || await PlatformConfig.create({});
    const { 
      basicFeePct, proFeePct, referralRewardPct,
      minWithdrawalAmount, idrRate,
      ads, pricing,
      duitkuMerchantCode, duitkuApiKey, duitkuSandbox, duitkuEnabled
    } = req.body;

    if (basicFeePct !== undefined) cfg.basicFeePct = Number(basicFeePct);
    if (proFeePct !== undefined) cfg.proFeePct = Number(proFeePct);
    if (referralRewardPct !== undefined) cfg.referralRewardPct = Number(referralRewardPct);
    if (minWithdrawalAmount !== undefined) cfg.minWithdrawalAmount = Number(minWithdrawalAmount);
    if (idrRate !== undefined) cfg.idrRate = Number(idrRate);
    if (ads !== undefined) cfg.ads = ads;
    if (pricing !== undefined) cfg.pricing = pricing;
    
    // Duitku
    console.log('Admin Config Update:', { duitkuMerchantCode, duitkuApiKey, duitkuSandbox, duitkuEnabled });

    if (duitkuMerchantCode !== undefined) cfg.duitkuMerchantCode = duitkuMerchantCode;
    if (duitkuApiKey !== undefined) cfg.duitkuApiKey = duitkuApiKey;
    if (duitkuSandbox !== undefined) cfg.duitkuSandbox = String(duitkuSandbox) === 'true' || duitkuSandbox === true;
    if (duitkuEnabled !== undefined) cfg.duitkuEnabled = String(duitkuEnabled) === 'true' || duitkuEnabled === true;

    await cfg.save();
    res.json({ ok: true, data: cfg });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* -------------------------------------------------------------------------- */
/*                                    USERS                                   */
/* -------------------------------------------------------------------------- */

// GET /api/admin/users
router.get('/users', async (req, res) => {
  try {
    const { page = 1, limit = 20, search = '' } = req.query;
    const query = {};
    if (search) {
      query.$or = [
        { email: { $regex: search, $options: 'i' } },
        { _id: mongoose.isValidObjectId(search) ? search : null }
      ].filter(Boolean);
    }

    const users = await User.find(query)
      .select('-passwordHash')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(Number(limit))
      .lean();
    
    // Fetch real balances from UserCredit
    const userIds = users.map(u => u._id);
    const userCredits = await UserCredit.find({ user: { $in: userIds } }).lean();
    
    // Map balances to users
    const creditMap = {};
    userCredits.forEach(uc => {
      creditMap[uc.user.toString()] = uc.balance;
    });

    users.forEach(user => {
      user.credits = creditMap[user._id.toString()] || 0;
    });
    
    const total = await User.countDocuments(query);

    res.json({ ok: true, data: users, pagination: { total, page: Number(page), limit: Number(limit) } });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/users/:id/ban
// Toggles ban status
router.post('/users/:id/ban', async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    // Toggle
    user.status = user.status === 'banned' ? 'active' : 'banned';
    await user.save();

    // If banned, maybe pause all followers?
    if (user.status === 'banned') {
      await Follower.updateMany({ user: user._id }, { $set: { enabled: false, status: 'paused_admin' } });
    }

    res.json({ ok: true, status: user.status });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/users/:id/role
// Promotes/Demotes (optional utility)
router.post('/users/:id/role', async (req, res) => {
  try {
    const { role } = req.body;
    if (!['user', 'admin'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
    
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    
    user.role = role;
    await user.save();
    res.json({ ok: true, role: user.role });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* -------------------------------------------------------------------------- */
/*                                 STRATEGIES                                 */
/* -------------------------------------------------------------------------- */

// GET /api/admin/strategies
router.get('/strategies', async (req, res) => {
  try {
    const strategies = await Strategy.find({}).sort({ createdAt: -1 }).lean();
    res.json({ ok: true, data: strategies });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/strategies
router.post('/strategies', async (req, res) => {
  try {
    const { 
      name, source, secret, description, timeframe, marketType, 
      roi24m, subscribers, isPublic, config, tp_rules, status
    } = req.body;

    const strategy = await Strategy.create({
      name,
      owner: req.user._id,
      source: source || 'tv_webhook',
      secret,
      description,
      timeframe,
      marketType,
      roi24m: Number(roi24m || 0),
      subscribers: Number(subscribers || 0),
      isPublic: !!isPublic,
      config: config || {},
      tp_rules,
      status: status || 'active'
    });

    res.json({ ok: true, data: strategy });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// PUT /api/admin/strategies/:id
router.put('/strategies/:id', async (req, res) => {
  try {
    const strategy = await Strategy.findById(req.params.id);
    if (!strategy) return res.status(404).json({ error: 'Strategy not found' });

    Object.assign(strategy, req.body);
    await strategy.save();

    res.json({ ok: true, data: strategy });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* -------------------------------------------------------------------------- */
/*                                  DEPOSITS                                  */
/* -------------------------------------------------------------------------- */

// GET /api/admin/deposits
router.get('/deposits', async (req, res) => {
  try {
    const { status } = req.query;
    const query = {};
    if (status) query.status = status;

    const deposits = await Deposit.find(query)
      .populate('user', 'email')
      .sort({ createdAt: -1 })
      .lean();
    
    res.json({ ok: true, data: deposits });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/deposits/:id/approve
router.post('/deposits/:id/approve', async (req, res) => {
  try {
    const deposit = await Deposit.findById(req.params.id);
    if (!deposit) return res.status(404).json({ error: 'Deposit not found' });
    if (deposit.status !== 'pending') return res.status(400).json({ error: 'Deposit not pending' });

    // 1. Mark approved
    deposit.status = 'approved';
    deposit.reviewedBy = req.user._id;
    await deposit.save();

    // 2. Add credits to user
    const userCredit = await UserCredit.findOne({ user: deposit.user });
    if (!userCredit) {
      await UserCredit.create({ user: deposit.user, balance: deposit.amount });
    } else {
      userCredit.balance += deposit.amount;
      await userCredit.save();
    }

    // 3. Log transaction
    await CreditTxn.create({
      user: deposit.user,
      type: 'deposit',
      amount: deposit.amount,
      meta: { 
        source: 'bank_approval', 
        depositId: deposit._id, 
        notes: req.body.notes 
      }
    });

    res.json({ ok: true, message: 'Deposit approved' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/deposits/:id/reject
router.post('/deposits/:id/reject', async (req, res) => {
  try {
    const deposit = await Deposit.findById(req.params.id);
    if (!deposit) return res.status(404).json({ error: 'Deposit not found' });
    if (deposit.status !== 'pending') return res.status(400).json({ error: 'Deposit not pending' });

    deposit.status = 'rejected';
    deposit.reviewedBy = req.user._id;
    deposit.meta = { ...deposit.meta, rejectionReason: req.body.reason };
    await deposit.save();

    res.json({ ok: true, message: 'Deposit rejected' });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* -------------------------------------------------------------------------- */
/*                                 WITHDRAWALS                                */
/* -------------------------------------------------------------------------- */

// GET /api/admin/withdrawals
router.get('/withdrawals', async (req, res) => {
  try {
    const { status = 'pending', page = 1, limit = 20 } = req.query;
    const query = {};
    if (status !== 'all') query.status = status;
    
    const items = await WithdrawalRequest.find(query)
      .populate('user', 'email')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(Number(limit))
      .lean();
      
    const total = await WithdrawalRequest.countDocuments(query);
    
    res.json({ ok: true, data: items, pagination: { total, page: Number(page), limit: Number(limit) } });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/withdrawals/:id/approve
router.post('/withdrawals/:id/approve', async (req, res) => {
  try {
    const { txHash, note } = req.body;
    const wr = await WithdrawalRequest.findById(req.params.id);
    if (!wr) return res.status(404).json({ error: 'Not found' });
    if (wr.status !== 'pending') return res.status(400).json({ error: 'Not pending' });
    
    wr.status = 'approved';
    wr.txHash = txHash || '';
    wr.note = note || '';
    await wr.save();
    
    // Balance already deducted on request
    
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/withdrawals/:id/reject
router.post('/withdrawals/:id/reject', async (req, res) => {
  try {
    const { note } = req.body;
    const wr = await WithdrawalRequest.findById(req.params.id);
    if (!wr) return res.status(404).json({ error: 'Not found' });
    if (wr.status !== 'pending') return res.status(400).json({ error: 'Not pending' });
    
    wr.status = 'rejected';
    wr.note = note || '';
    await wr.save();
    
    // Refund the balance
    const wallet = await UserCredit.findOne({ user: wr.user });
    if (wallet) {
      wallet.balance += wr.amount;
      await wallet.save();
      
      await CreditTxn.create({
        user: wr.user,
        type: 'adjust',
        amount: wr.amount,
        meta: { type: 'withdrawal_refund', withdrawalId: wr._id }
      });
    }
    
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* -------------------------------------------------------------------------- */
/*                            WALLET CONFIGURATION                            */
/* -------------------------------------------------------------------------- */

// GET /api/admin/wallet-config
router.get('/wallet-config', async (req, res) => {
  try {
    const cfg = await WalletConfiguration.findOne() || await WalletConfiguration.create({});
    res.json({ ok: true, data: cfg });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/admin/wallet-config
router.post('/wallet-config', async (req, res) => {
  try {
    const cfg = await WalletConfiguration.findOne() || await WalletConfiguration.create({});
    Object.assign(cfg, req.body);
    await cfg.save();
    res.json({ ok: true, data: cfg });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;
