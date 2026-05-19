// src/routes/deposits.js
import express from 'express';
import { Deposit, User } from '../models.js';
import { authRequired, adminRequired } from '../auth.js';

const router = express.Router();

// User: get wallet (credits)
router.get('/wallet/me', authRequired, async (req, res) => {
  try {
    const u = await User.findById(req.user.id).lean();
    if (!u) return res.status(404).json({ error: 'User not found' });
    res.json({ credits: Number(u.credits || 0), currency: 'USD' });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Failed to load wallet' });
  }
});

// User: list my deposits
router.get('/deposits/mine', authRequired, async (req, res) => {
  const rows = await Deposit.find({ user: req.user.id }).sort({ createdAt: -1 }).lean();
  res.json(rows);
});

// User: submit deposit request
router.post('/deposits', authRequired, async (req, res) => {
  const { method, amount, currency, meta } = req.body || {};
  if (!method || !amount) return res.status(400).json({ error: 'Missing params' });

  const dep = await Deposit.create({
    user: req.user.id,
    method,
    amount: Number(amount),
    currency: currency || 'USD',
    meta: meta || {},
  });
  res.json(dep);
});

// Admin: list (default pending)
router.get('/admin/deposits', adminRequired, async (req, res) => {
  const { status = 'pending' } = req.query;
  const rows = await Deposit.find({ status }).populate('user').sort({ createdAt: -1 }).lean();
  res.json(rows);
});

// Admin: approve/reject
router.post('/admin/deposits/:id/approve', adminRequired, async (req, res) => {
  const { decision, reason } = req.body || {};
  const dep = await Deposit.findById(req.params.id);
  if (!dep) return res.status(404).json({ error: 'Deposit not found' });

  if (decision === 'approve') {
    dep.status = 'approved';
    dep.reviewedBy = req.user.id;
    await dep.save();
    // increment the *deposit owner’s* credits
    await User.findByIdAndUpdate(dep.user, { $inc: { credits: Number(dep.amount || 0) } });
  } else if (decision === 'reject') {
    dep.status = 'rejected';
    dep.reviewedBy = req.user.id;
    dep.meta = { ...(dep.meta || {}), reason: reason || 'Rejected' };
    await dep.save();
  } else {
    return res.status(400).json({ error: 'Invalid decision' });
  }

  const updated = await Deposit.findById(dep._id).populate('user').lean();
  res.json(updated);
});

export default router;
