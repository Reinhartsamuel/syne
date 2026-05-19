// src/runnerControl.js
import express from 'express';
import { authRequired } from './auth.js';
import { RunnerControl } from './models.js';

const router = express.Router();

// Optional: only admins can toggle
function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

// Get current status
router.get('/status', authRequired, async (_req, res) => {
  const doc = await RunnerControl.findById('global').lean();
  res.json({ paused: !!doc?.paused, note: doc?.note || null, updatedAt: doc?.updatedAt || null });
});

// Pause the global runner
router.post('/pause', authRequired, adminOnly, async (req, res) => {
  const { note } = req.body || {};
  const doc = await RunnerControl.findByIdAndUpdate(
    'global',
    { $set: { paused: true, note: note || 'paused via API', updatedBy: req.user.id } },
    { upsert: true, new: true }
  ).lean();
  res.json({ ok: true, paused: true, note: doc?.note || null });
});

// Resume the global runner
router.post('/resume', authRequired, adminOnly, async (req, res) => {
  const doc = await RunnerControl.findByIdAndUpdate(
    'global',
    { $set: { paused: false, note: null, updatedBy: req.user.id } },
    { upsert: true, new: true }
  ).lean();
  res.json({ ok: true, paused: false });
});

export default router;
