// src/routes/strategyDashboard.js
import express from 'express';
import mongoose from 'mongoose';
import { getStrategyDashboard } from '../services/strategyDashboard.js';
import { TradeEvent, Follower, Signal } from '../models.js';
import { tryAuth } from '../auth.js';
import { toPublicSignal } from '../services/signalLog.js';

const router = express.Router();

/**
 * PUBLIC (per strategy, not per user): engine signal log, newest first.
 *
 * Powers the "Latest signals" table on the strategy detail page for EVERY
 * strategy — a strategy with no live follower still logs what its engine
 * decided (`mode: 'signal-only'`). Rows carry no follower/account data, so the
 * read is deliberately not filtered by the caller's followers (use
 * `/strategy/:id/events` for the per-user trade view).
 */
router.get('/strategy/:id/signals', tryAuth, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'Invalid strategy id' });
    }

    const limit = Math.min(
      200,
      Math.max(1, Number(req.query.limit) || 50),
    );
    const skip = Math.max(0, Number(req.query.skip) || 0);
    const type = String(req.query.type || '').trim();
    const mode = String(req.query.mode || '').trim();
    // Liveness heartbeat rows (meta.heartbeat) are included by default — they
    // keep the table fresh for strategies with no live follower. Callers can
    // request only real engine decisions with ?heartbeat=hide, or just the
    // liveness stream with ?heartbeat=only.
    const heartbeat = String(req.query.heartbeat || '').trim();

    const filter = { strategy: id };
    if (type) filter.type = type;
    if (mode === 'live' || mode === 'signal-only') filter.mode = mode;
    if (heartbeat === 'hide') filter['meta.heartbeat'] = { $ne: true };
    else if (heartbeat === 'only') filter['meta.heartbeat'] = true;

    const [rows, total] = await Promise.all([
      Signal.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Signal.countDocuments(filter),
    ]);

    res.json({
      ok: true,
      data: rows.map(toPublicSignal).filter(Boolean),
      meta: {
        total,
        limit,
        skip,
        lastSignalAt: rows[0]?.createdAt || null,
      },
    });
  } catch (e) {
    console.error('[strategyDashboard] signals error', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/strategy/:id/events', tryAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { limit = 100, skip = 0 } = req.query;

    let filter = { strategy: id };
    
    // If user is logged in, filter by their followers
    if (req.user) {
      const followers = await Follower.find({
        user: req.user._id,
        strategy: id
      }).select('_id');
      
      if (!followers.length) {
         // Return empty if user has no followers for this strategy
         return res.json({
           ok: true,
           data: [],
           meta: { total: 0, limit: Number(limit), skip: Number(skip) }
         });
      }
      filter.follower = { $in: followers.map(f => f._id) };
    }

    const events = await TradeEvent.find(filter)
      .sort({ createdAt: -1 })
      .skip(Number(skip))
      .limit(Number(limit))
      .populate('follower', 'name')
      .lean();

    const total = await TradeEvent.countDocuments(filter);

    res.json({
      ok: true,
      data: events,
      meta: {
        total,
        limit: Number(limit),
        skip: Number(skip),
      },
    });
  } catch (e) {
    console.error('[strategyDashboard] events error', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

router.get('/strategy/:id/dashboard', tryAuth, async (req, res) => {
  try {
    const data = await getStrategyDashboard(req.params.id, req.user?._id);
    res.json({ ok: true, data });
  } catch (e) {
    console.error('[strategyDashboard]', e);
    res.status(500).json({
      ok: false,
      error: e.message,
    });
  }
});

export default router;
