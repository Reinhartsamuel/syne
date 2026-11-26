// src/routes/strategyDashboard.js
import express from 'express';
import mongoose from 'mongoose';
import { getStrategyDashboard } from '../services/strategyDashboard.js';
import { TradeEvent, Follower, Signal, Strategy, StrategyState } from '../models.js';
import { tryAuth } from '../auth.js';
import { toPublicSignal } from '../services/signalLog.js';
import { buildGridStateView } from '../services/gridStateView.js';
import { normalizeGridCfg, buildLevels } from '../sources/gridAtr.js';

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

/**
 * PUBLIC (per strategy): current ATR-grid geometry — base, spacing, legs,
 * statuses, recenter budget. Powers the ladder visualizer. Follower ids and
 * openOrders never leave the server (see services/gridStateView.js).
 */
router.get('/strategy/:id/grid-state', tryAuth, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'Invalid strategy id' });
    }
    const [strategy, st, lastRow] = await Promise.all([
      Strategy.findOne({ _id: id, status: 'active' }).lean(),
      StrategyState.findOne({ strategyId: id }).lean(),
      Signal.findOne({ strategy: id, price: { $gt: 0 } })
        .sort({ createdAt: -1, _id: -1 }).lean(),
    ]);
    if (!strategy) return res.status(404).json({ ok: false, error: 'Not found' });
    const data = buildGridStateView({
      stateJson: (st && st.json) || {},
      strategyConfig: strategy.config || {},
      lastPrice: (lastRow && lastRow.price) || null,
      heartbeatAt: (st && st.lastHeartbeat) || null,
    });
    res.json({ ok: true, data }); // data === null → engine has not evaluated this grid yet
  } catch (e) {
    console.error('[strategyDashboard] grid-state error', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * READ-ONLY what-if: simulate grid geometry with overridden params.
 * Body: { atrMult?, gridLevels?, tpAtrMult?, slAtrMult?, gridMode? }
 * Returns clamped config echo + computed levels + spacingFrac.
 * No orders, no state writes.
 */
router.post('/strategy/:id/grid-simulate', tryAuth, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ ok: false, error: 'Invalid strategy id' });
    }
    const [strategy, st, lastRow] = await Promise.all([
      Strategy.findOne({ _id: id, status: 'active' }).lean(),
      StrategyState.findOne({ strategyId: id }).lean(),
      Signal.findOne({ strategy: id, price: { $gt: 0 } })
        .sort({ createdAt: -1, _id: -1 }).lean(),
    ]);
    if (!strategy) return res.status(404).json({ ok: false, error: 'Not found' });
    const stateJson = (st && st.json) || {};
    const pick = (() => {
      const venues = stateJson.venues || {};
      let live = null, preview = null;
      for (const [v, s] of Object.entries(venues)) {
        const g = s && s.grid;
        if (g && (g.active || (Array.isArray(g.levels) && g.levels.length))) live = live || v;
        if (s && s.gridPreview) preview = preview || v;
      }
      if (live) return { venue: live, kind: 'live' };
      if (preview) return { venue: preview, kind: 'preview' };
      return null;
    })();
    if (!pick) return res.status(400).json({ ok: false, error: 'Engine has not evaluated the grid yet' });
    const src = stateJson.venues[pick.venue];
    const { normalizeGridState } = await import('../sources/gridAtr.js');
    const grid = normalizeGridState(pick.kind === 'live' ? src.grid : src.gridPreview);
    if (!grid.atr || !grid.base) {
      return res.status(400).json({ ok: false, error: 'Engine has not evaluated the grid yet' });
    }
    const overrides = req.body || {};
    const cfg = normalizeGridCfg({ ...(strategy.config || {}), ...overrides });
    const levels = buildLevels(cfg, grid.base, grid.atr, grid.base);
    const spacingFrac = cfg.atrMult * grid.atr / grid.base;
    res.json({
      ok: true,
      data: {
        cfg: {
          gridMode: cfg.mode,
          gridLevels: cfg.gridLevels,
          atrMult: cfg.atrMult,
          tpAtrMult: cfg.tpAtrMult,
          slAtrMult: cfg.slAtrMult,
        },
        levels,
        spacingFrac,
      },
    });
  } catch (e) {
    console.error('[strategyDashboard] grid-simulate error', e);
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
