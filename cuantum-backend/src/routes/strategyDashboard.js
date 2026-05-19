// src/routes/strategyDashboard.js
import express from 'express';
import { getStrategyDashboard } from '../services/strategyDashboard.js';
import { TradeEvent, Follower } from '../models.js';
import { tryAuth } from '../auth.js';

const router = express.Router();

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
