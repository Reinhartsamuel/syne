// src/credits.js
import express from 'express';
import { authRequired, adminRequired } from './auth.js';
import { UserCredit, CreditTxn, PlatformConfig } from './models.js';

const router = express.Router();

async function ensureWallet(userId) {
  let w = await UserCredit.findOne({ user: userId });
  if (!w) w = await UserCredit.create({ user: userId, balance: 0 });
  return w;
}

// GET my credit & last txns
router.get('/me', authRequired, async (req, res) => {
  const w = await ensureWallet(req.user.id);
  const txns = await CreditTxn.find({ user: req.user.id }).sort({ createdAt: -1 }).limit(30).lean();
  res.json({ balance: w.balance, txns });
});

// POST deposit { amount }
router.post('/deposit', authRequired, async (req, res) => {
  const amount = Number(req.body?.amount || 0);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'Invalid amount' });

  const w = await ensureWallet(req.user.id);
  w.balance = Number(w.balance) + amount;
  await w.save();

  await CreditTxn.create({ user: req.user.id, type: 'deposit', amount, meta: { source: 'manual' } });
  res.json({ ok: true, balance: w.balance });
});

// ADMIN: get config
router.get('/admin/config', authRequired, adminRequired, async (_req, res) => {
  const cfg = await PlatformConfig.findOne() || await PlatformConfig.create({});
  res.json({ 
    profitFeePct: cfg.profitFeePct,
    basicFeePct: cfg.basicFeePct,
    proFeePct: cfg.proFeePct
  });
});

// ADMIN: set config
router.post('/admin/config', authRequired, adminRequired, async (req, res) => {
  const cfg = await PlatformConfig.findOne() || await PlatformConfig.create({});
  
  if (req.body.profitFeePct !== undefined) {
    const pct = Number(req.body.profitFeePct);
    if (Number.isFinite(pct) && pct >= 0 && pct <= 1) cfg.profitFeePct = pct;
  }
  
  if (req.body.basicFeePct !== undefined) {
    const pct = Number(req.body.basicFeePct);
    if (Number.isFinite(pct) && pct >= 0 && pct <= 1) cfg.basicFeePct = pct;
  }

  if (req.body.proFeePct !== undefined) {
    const pct = Number(req.body.proFeePct);
    if (Number.isFinite(pct) && pct >= 0 && pct <= 1) cfg.proFeePct = pct;
  }

  await cfg.save();
  res.json({ 
    ok: true, 
    profitFeePct: cfg.profitFeePct,
    basicFeePct: cfg.basicFeePct,
    proFeePct: cfg.proFeePct
  });
});

export default router;
