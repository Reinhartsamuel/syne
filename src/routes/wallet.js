import express from 'express';
import mongoose from 'mongoose';
import fetch from 'node-fetch';
import { UserCredit, Deposit, WithdrawalRequest, CreditTxn, Strategy, PlatformConfig, User } from '../models.js';
import { authRequired, adminRequired } from '../auth.js';
import { DuitkuAdapter } from '../adapters/duitku.js';

const router = express.Router();

// Helper to get real-time IDR rate (cached in DB for 10 mins)
async function getOrUpdateIdrRate() {
    let config = await PlatformConfig.findOne();
    if (!config) {
        config = await PlatformConfig.create({});
    }

    const now = new Date();
    // Refresh if older than 10 minutes or never set
    const staleThreshold = 10 * 60 * 1000; 
    const lastUpdate = config.idrRateUpdatedAt ? new Date(config.idrRateUpdatedAt) : new Date(0);

    if (now - lastUpdate > staleThreshold) {
        try {
            // Using frankfurter.app for free rates (European Central Bank data)
            const res = await fetch('https://api.frankfurter.app/latest?from=USD&to=IDR');
            if (res.ok) {
                const data = await res.json();
                if (data && data.rates && data.rates.IDR) {
                    config.idrRate = data.rates.IDR;
                    config.idrRateUpdatedAt = now;
                    await config.save();
                }
            }
        } catch (e) {
            console.error('Failed to fetch IDR rate:', e.message);
            // Ignore error and use existing value
        }
    }
    return config.idrRate || 16000;
}

// helper: ensure UserCredit doc exists
async function ensureUserCredit(userId, session) {
  // Try to find by user (schema compliant)
  let uc = await UserCredit.findOne({ user: userId }).session(session);

  if (!uc) {
      uc = await UserCredit.create([{
          user: userId,
          balance: 0,
          currency: 'CREDIT'
      }], { session });
      return uc[0];
  }
  return uc;
}

/**
 * GET /api/wallet/me
 * UI DEPENDS ON THIS
 */
router.get('/me', authRequired, async (req, res) => {
  try {
    // 🔥 ensure wallet always exists
    const uc = await ensureUserCredit(req.user.id);

    res.json({
      credits: uc.balance,
      currency: uc.currency || 'CREDIT'
    });
  } catch (e) {
    console.error('GET /api/wallet/me error:', e);
    res.status(500).json({ error: 'Failed to load wallet' });
  }
});

/**
 * GET /api/wallet/transactions
 * Returns credit transactions (fees, adjustments)
 */
router.get('/transactions', authRequired, async (req, res) => {
  try {
    const { type } = req.query;
    const q = { user: req.user.id };
    if (type) {
      if (type === 'fee') {
        q.type = { $in: ['fee', 'profit_share_fee'] }; 
      } else {
        q.type = type;
      }
    }

    const rows = await CreditTxn.find(q)
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    // Populate strategy names manually since meta is Mixed
    const strategyIds = [...new Set(rows.map(r => r.meta?.strategyId).filter(Boolean))];
    const followerIds = [...new Set(rows.map(r => r.meta?.followerId).filter(Boolean))];
    
    // Parallel fetch strategies and followers
    const [strategies, followers] = await Promise.all([
        strategyIds.length > 0 ? Strategy.find({ _id: { $in: strategyIds } }).select('name').lean() : [],
        followerIds.length > 0 ? import('../models.js').then(m => m.Follower.find({ _id: { $in: followerIds } }).populate('exchangeAccount', 'venue label').lean()) : []
    ]);

    const sMap = {};
    if (strategies.length > 0) {
      strategies.forEach(s => sMap[s._id.toString()] = s.name);
    }

    const fMap = {};
     if (followers.length > 0) {
       followers.forEach(f => {
           if (f.exchangeAccount) {
               // User requested EXCHANGE (venue e.g. 'binance') instead of VENUE (custom label)
               fMap[f._id.toString()] = f.exchangeAccount.venue;
           }
       });
     }
      
    rows.forEach(r => {
      if (r.meta?.strategyId && sMap[r.meta.strategyId]) {
        r.strategyName = sMap[r.meta.strategyId];
      }
      if (r.meta?.followerId && fMap[r.meta.followerId]) {
          r.exchangeName = fMap[r.meta.followerId];
      }
    });

    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * GET /api/wallet/config
 * Returns wallet configuration (exchange rates, etc)
 */
router.get('/config', authRequired, async (req, res) => {
    try {
        const rate = await getOrUpdateIdrRate();
        res.json({
            idrRate: rate
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * POST /api/deposits
 * user submits deposit
 */
router.post('/deposits', authRequired, async (req, res) => {
  try {
    const { method, amount, currency = 'USD', meta = {} } = req.body || {};
    if (!method || !['USDT', 'BANK'].includes(method))
      return res.status(400).json({ error: 'Invalid method' });

    let amt = Number(amount);
    let finalAmountUSD = amt;
    let rateUsed = 1;

    // Handle IDR conversion
    if (method === 'BANK' && currency === 'IDR') {
        const config = await PlatformConfig.findOne();
        console.log('[Deposit] Checking Duitku config:', { 
            enabled: config?.duitkuEnabled, 
            sandbox: config?.duitkuSandbox,
            merchant: config?.duitkuMerchantCode ? 'SET' : 'MISSING'
        });
        
        // Duitku Integration
        if (config && config.duitkuEnabled) {
            // Calculate USD amount for record
            rateUsed = await getOrUpdateIdrRate(); // Use real rate for USD value
            finalAmountUSD = amt / rateUsed;

            if (!finalAmountUSD || finalAmountUSD < 10)
                return res.status(400).json({ error: 'Minimum deposit amount is $10' });

            const dep = await Deposit.create({
                user: req.user.id,
                method: 'DUITKU', // Mark as DUITKU
                amount: finalAmountUSD,
                currency: 'USD',
                meta: {
                    ...meta,
                    originalCurrency: 'IDR',
                    originalAmount: amt,
                    exchangeRate: rateUsed,
                    provider: 'DUITKU'
                },
                status: 'pending',
            });

            try {
                const user = await User.findById(req.user.id);
                // URLs - Prefer env vars, fallback to hardcoded
                const backendUrl = process.env.BACKEND_URL || 'https://api.cuantum.io';
                const frontendUrl = process.env.FRONTEND_URL || 'https://cuantum-fe.vercel.app';
                
                const invoice = await DuitkuAdapter.createInvoice({
                    amount: amt,
                    orderId: dep._id.toString(),
                    email: user.email,
                    productDetails: 'Wallet Deposit',
                    returnUrl: `${frontendUrl}/wallet`,
                    callbackUrl: `${backendUrl}/api/wallet/webhooks/duitku`,
                    firstName: user.firstName,
                    lastName: user.lastName
                }, config);

                dep.meta.paymentUrl = invoice.paymentUrl;
                dep.meta.reference = invoice.reference;
                await dep.save();

                return res.json({ ok: true, deposit: dep, paymentUrl: invoice.paymentUrl });
            } catch (err) {
                console.error('Duitku Create Invoice Error:', err);
                dep.status = 'failed';
                dep.meta.error = err.message;
                await dep.save();
                return res.status(500).json({ error: 'Payment gateway error: ' + err.message });
            }
        }

        // Fallback to Manual Bank Transfer if Duitku disabled
        rateUsed = await getOrUpdateIdrRate();
        finalAmountUSD = amt / rateUsed;
        
        // Update meta with conversion details
        meta.originalCurrency = 'IDR';
        meta.originalAmount = amt;
        meta.exchangeRate = rateUsed;
    }

    if (!finalAmountUSD || finalAmountUSD < 10)
      return res.status(400).json({ error: 'Minimum deposit amount is $10' });

    const d = await Deposit.create({
      user: req.user.id,
      method,
      amount: finalAmountUSD, // Store in USD
      currency: 'USD',        // Normalize to USD
      meta,
      status: 'pending',
    });

    res.json({ ok: true, deposit: d });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * GET /api/deposits/mine
 */
router.get('/deposits/mine', authRequired, async (req, res) => {
  try {
    const rows = await Deposit
      .find({ user: req.user.id })
      .sort({ createdAt: -1 })
      .lean();

    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * POST /api/wallet/withdraw
 */
router.post('/withdraw', authRequired, async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const { amount, address, network } = req.body;
    // Strict requirement: Min $30, USDT BEP20 only
    if (!amount || Number(amount) < 30) { 
        await session.abortTransaction();
        return res.status(400).json({ error: 'Minimum withdrawal is $30' });
    }
    if (!address || !network) {
        await session.abortTransaction();
        return res.status(400).json({ error: 'Address and network are required' });
    }
    if (network !== 'BEP20') {
        await session.abortTransaction();
        return res.status(400).json({ error: 'Only USDT BEP20 withdrawals are supported' });
    }

    const userId = req.user.id;
    
    // Ensure wallet exists/lock it
    let uc = await UserCredit.findOne({ user: userId }).session(session);
    if (!uc) {
        // should not happen if /me was called, but safety first
        uc = await ensureUserCredit(userId, session);
    }

    if (uc.balance < Number(amount)) {
        await session.abortTransaction();
        return res.status(400).json({ error: 'Insufficient balance' });
    }

    // Deduct balance
    uc.balance -= Number(amount);
    await uc.save({ session });

    // Create request
    const wr = await WithdrawalRequest.create([{
        user: userId,
        amount: Number(amount),
        address,
        network,
        status: 'pending'
    }], { session });

    await session.commitTransaction();
    res.json({ ok: true, withdrawal: wr[0] });
  } catch (e) {
    await session.abortTransaction();
    res.status(500).json({ error: e.message });
  } finally {
    session.endSession();
  }
});

/**
 * GET /api/wallet/withdrawals/mine
 */
router.get('/withdrawals/mine', authRequired, async (req, res) => {
    try {
        const rows = await WithdrawalRequest.find({ user: req.user.id }).sort({ createdAt: -1 });
        res.json(rows);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * ADMIN: GET /api/deposits
 */
router.get('/deposits', adminRequired, async (req, res) => {
  try {
    const { status } = req.query;
    const q = {};
    if (status) q.status = status;

    const rows = await Deposit
      .find(q)
      .sort({ createdAt: -1 })
      .lean();

    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * ADMIN: approve deposit (atomic)
 */
router.post('/deposits/:id/approve', adminRequired, async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const dep = await Deposit.findById(req.params.id).session(session);
    if (!dep) {
      await session.abortTransaction();
      return res.status(404).json({ error: 'Deposit not found' });
    }

    if (dep.status !== 'pending') {
      await session.commitTransaction();
      return res.json({ ok: true, deposit: dep, note: 'Already processed' });
    }

    const creditsToAdd = Number(dep.amount);

    // ensure wallet
    await ensureUserCredit(dep.user, session);

    // add credits
    await UserCredit.updateOne(
      { user: dep.user },
      { $inc: { balance: creditsToAdd } },
      { session }
    );

    dep.status = 'approved';
    dep.approvedAt = new Date();
    dep.approvedBy = req.user.id;
    await dep.save({ session });

    await session.commitTransaction();
    res.json({ ok: true, deposit: dep });
  } catch (e) {
    await session.abortTransaction();
    res.status(500).json({ error: e.message });
  } finally {
    session.endSession();
  }
});

/**
 * ADMIN: reject deposit
 */
router.post('/deposits/:id/reject', adminRequired, async (req, res) => {
  try {
    const dep = await Deposit.findById(req.params.id);
    if (!dep) return res.status(404).json({ error: 'Deposit not found' });

    if (dep.status !== 'pending')
      return res.json({ ok: true, deposit: dep, note: 'Already processed' });

    dep.status = 'rejected';
    dep.rejectedAt = new Date();
    dep.rejectedBy = req.user.id;
    dep.rejectReason = String(req.body?.reason || '');
    await dep.save();

    res.json({ ok: true, deposit: dep });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * POST /webhooks/duitku
 * Public endpoint for Duitku callback
 */
router.post('/webhooks/duitku', async (req, res) => {
    try {
        const config = await PlatformConfig.findOne();
        if (!config || !config.duitkuEnabled) return res.status(400).json({ error: 'Duitku disabled' });

        const isValid = DuitkuAdapter.verifyCallback(req.body, config);
        if (!isValid) {
            console.error('Invalid Duitku Signature', req.body);
            return res.status(400).json({ error: 'Invalid signature' });
        }
        
        const { merchantOrderId, resultCode, reference } = req.body;
        const dep = await Deposit.findById(merchantOrderId);
        if (!dep) return res.status(404).json({ error: 'Deposit not found' });
        
        if (dep.status === 'approved') return res.json({ ok: true }); // Idempotency
        
        if (resultCode === '00') {
            // Approve
            const session = await mongoose.startSession();
            session.startTransaction();
            try {
                await ensureUserCredit(dep.user, session);
                await UserCredit.updateOne(
                    { user: dep.user }, 
                    { $inc: { balance: dep.amount } }, 
                    { session }
                );
                dep.status = 'approved';
                dep.approvedAt = new Date();
                dep.approvedBy = 'duitku_webhook';
                dep.meta.duitkuReference = reference;
                await dep.save({ session });
                await session.commitTransaction();
            } catch(e) {
                await session.abortTransaction();
                throw e;
            } finally {
                session.endSession();
            }
        } else if (resultCode === '01') {
            // Pending, do nothing
        } else {
            // Failed
            dep.status = 'rejected';
            dep.rejectedAt = new Date();
            dep.rejectReason = 'Duitku resultCode: ' + resultCode;
            await dep.save();
        }
        
        res.json({ ok: true });
    } catch(e) {
        console.error('Duitku Webhook Error:', e);
        res.status(500).json({ error: e.message });
    }
});

export default router;
