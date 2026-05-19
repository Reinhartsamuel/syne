// src/pnl.js
import express from 'express';
import { authRequired, adminRequired } from './auth.js';
import { PlatformConfig, UserCredit, CreditTxn, ProfitLog, Follower, Strategy, User } from './models.js';

const router = express.Router();

async function getConfig() {
  return (await PlatformConfig.findOne()) || await PlatformConfig.create({});
}

async function ensureWallet(userId) {
  let w = await UserCredit.findOne({ user: userId });
  if (!w) w = await UserCredit.create({ user: userId, balance: 0 });
  return w;
}

/**
 * POST /api/pnl/report
 * body: { followerId: string, profitUsd: number }
 * Only positive profit consumes credit. Fee = profit * profitFeePct
 * If fee > balance => deduct remaining, set follower.enabled=false (paused on credit).
 */
router.post('/report', authRequired, adminRequired, async (req, res) => {
  const followerId = req.body?.followerId;
  const profitUsd  = Number(req.body?.profitUsd || 0);
  if (!followerId) return res.status(400).json({ error: 'Missing followerId' });
  if (!Number.isFinite(profitUsd)) return res.status(400).json({ error: 'Invalid profit' });

  const follower = await Follower.findById(followerId).populate('strategy').lean();
  if (!follower) return res.status(404).json({ error: 'Follower not found' });

  const userId = follower.user;
  const strategyId = follower.strategy?._id || follower.strategy;

  if (profitUsd <= 0) {
    // No fee if loss/zero. Still record it for history.
    const wl = await ensureWallet(userId);
    const log = await ProfitLog.create({
      user: userId, follower: followerId, strategy: strategyId,
      profitUsd, feeCharged: 0, balanceAfter: wl.balance
    });
    return res.json({ ok: true, info: 'No fee on non-positive profit', balance: wl.balance, logId: log._id });
  }

  const cfg = await getConfig();
  
  const user = await User.findById(userId);
  let pct = Number(cfg.basicFeePct ?? 0.25); // Default to basic

  if (user) {
    const plan = (user.subscriptionPlan || 'none').toLowerCase();
    if (plan === 'pro') {
      pct = Number(cfg.proFeePct ?? 0.15);
    } else {
      pct = Number(cfg.basicFeePct ?? 0.25);
    }
  }

  const fee = profitUsd * pct;

  const w = await ensureWallet(userId);
  let feeApplied = Math.min(w.balance, fee);
  w.balance = Number(w.balance) - feeApplied;
  await w.save();

  await CreditTxn.create({
    user: userId,
    type: 'fee',
    amount: -feeApplied,
    meta: { followerId, strategyId, profitUsd, feeCalc: fee }
  });

  // if we couldn't cover full fee, pause follower
  let paused = false;
  if (feeApplied + 1e-9 < fee) {
    paused = true;
    await (await import('./models.js')).Follower.updateOne(
      { _id: followerId },
      { $set: { enabled: false, status: 'paused_credit' } }
    );
  }

  const log = await ProfitLog.create({
    user: userId, follower: followerId, strategy: strategyId,
    profitUsd, feeCharged: feeApplied, balanceAfter: w.balance
  });

  res.json({
    ok: true,
    profitUsd,
    feeRequested: fee,
    feeApplied,
    balanceAfter: w.balance,
    pausedForCredit: paused,
    logId: log._id
  });
});

export default router;
