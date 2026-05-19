import express from 'express';
import mongoose from 'mongoose';
import { authRequired } from '../auth.js';
import { User, UserCredit, CreditTxn, WithdrawalRequest, PlatformConfig } from '../models.js';

const router = express.Router();
router.use(authRequired);

// GET /api/referral/stats
router.get('/stats', async (req, res) => {
  try {
    const userId = req.user._id;
    const user = await User.findById(userId);
    const wallet = await UserCredit.findOne({ user: userId });
    
    const referredCount = await User.countDocuments({ referrer: userId });
    
    // Calculate total earnings and withdrawals
    const statsAgg = await CreditTxn.aggregate([
      { $match: { 
          user: new mongoose.Types.ObjectId(userId), 
          $or: [
             { 'meta.type': 'referral_reward' },
             { 'meta.type': 'withdrawal_request' },
             { 'meta.type': 'withdrawal_refund' }
          ]
      }},
      { $group: { 
          _id: null, 
          totalEarned: { 
             $sum: { 
               $cond: [{ $eq: ['$meta.type', 'referral_reward'] }, '$amount', 0] 
             } 
          },
          netWithdrawn: {
             $sum: {
               $cond: [{ $in: ['$meta.type', ['withdrawal_request', 'withdrawal_refund']] }, '$amount', 0]
             }
          }
      }}
    ]);
    
    const totalEarned = statsAgg[0]?.totalEarned || 0;
    const netWithdrawn = statsAgg[0]?.netWithdrawn || 0; // Negative value
    
    const walletBalance = wallet?.balance || 0;
    const calcRefBalance = totalEarned + netWithdrawn;
    
    // Available referral balance (cannot exceed actual wallet balance)
    const referralBalance = Math.max(0, Math.min(calcRefBalance, walletBalance));
    
    // Remaining credit balance
    const creditBalance = Math.max(0, walletBalance - referralBalance);
    
    const cfg = await PlatformConfig.findOne();

    res.json({
      ok: true,
      referralCode: user.subscriptionPlan === 'pro' ? user.referralCode : null,
      referredCount,
      totalEarned,
      referralBalance,
      creditBalance,
      balance: walletBalance,
      minWithdrawal: cfg?.minWithdrawalAmount || 30
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// GET /api/referral/list
router.get('/list', async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const userId = req.user._id;
    
    const referrals = await User.find({ referrer: userId })
      .select('email createdAt subscriptionPlan status') // minimal info
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(Number(limit))
      .lean();
      
    const total = await User.countDocuments({ referrer: userId });
    
    // Mask emails for privacy (e.g., a***@gmail.com)
    const maskedReferrals = referrals.map(r => ({
      ...r,
      email: r.email.replace(/(.{2})(.*)(@.*)/, '$1***$3')
    }));

    res.json({ ok: true, data: maskedReferrals, pagination: { total, page: Number(page), limit: Number(limit) } });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// POST /api/referral/withdraw
router.post('/withdraw', async (req, res) => {
  try {
    const { amount, address, network } = req.body;
    const userId = req.user._id;
    
    const cfg = await PlatformConfig.findOne();
    const minAmount = 30; // Strict requirement
    
    if (amount < minAmount) {
      return res.status(400).json({ ok: false, error: `Minimum withdrawal is $${minAmount}` });
    }
    
    if (network !== 'BEP20') {
      return res.status(400).json({ ok: false, error: 'Only USDT BEP20 withdrawals are supported' });
    }
    
    const wallet = await UserCredit.findOne({ user: userId });
    if (!wallet || wallet.balance < amount) {
       return res.status(400).json({ ok: false, error: 'Insufficient balance' });
    }

    // Verify sufficient referral balance
    const statsAgg = await CreditTxn.aggregate([
      { $match: { 
          user: new mongoose.Types.ObjectId(userId), 
          $or: [
             { 'meta.type': 'referral_reward' },
             { 'meta.type': 'withdrawal_request' },
             { 'meta.type': 'withdrawal_refund' }
          ]
      }},
      { $group: { 
          _id: null, 
          totalEarned: { 
             $sum: { 
               $cond: [{ $eq: ['$meta.type', 'referral_reward'] }, '$amount', 0] 
             } 
          },
          netWithdrawn: {
             $sum: {
               $cond: [{ $in: ['$meta.type', ['withdrawal_request', 'withdrawal_refund']] }, '$amount', 0]
             }
          }
      }}
    ]);
    
    const totalEarned = statsAgg[0]?.totalEarned || 0;
    const netWithdrawn = statsAgg[0]?.netWithdrawn || 0; 
    const calcRefBalance = totalEarned + netWithdrawn;
    
    // Ensure they don't withdraw more than their referral earnings
    if (calcRefBalance < amount) {
       return res.status(400).json({ ok: false, error: 'Insufficient referral earnings' });
    }

    // Deduct balance immediately
    wallet.balance -= amount;
    await wallet.save();
    
    await CreditTxn.create({
      user: userId,
      type: 'adjust', // Using 'adjust' with negative amount
      amount: -amount,
      meta: { type: 'withdrawal_request', address, network }
    });
    
    const wr = await WithdrawalRequest.create({
      user: userId,
      amount,
      address,
      network,
      status: 'pending'
    });
    
    res.json({ ok: true, data: wr });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

export default router;
