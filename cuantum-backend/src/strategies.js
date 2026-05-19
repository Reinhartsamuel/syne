import express from 'express';
import { Strategy, StrategyState } from './models.js';
import { authRequired } from './auth.js';

const router = express.Router();

// PUBLIC: list catalog
router.get('/catalog', async (_req, res) => {
  const rows = await Strategy.find({ isPublic: true, status: 'active' })
    .select('name timeframe marketType description roi24m subscribers createdAt updatedAt config.symbol config.tvSymbol')
    .lean();
  const items = rows.map((r) => ({
    _id: r._id,
    name: r.name,
    timeframe: r.timeframe,
    marketType: r.marketType,
    description: r.description,
    roi24m: r.roi24m,
    subscribers: r.subscribers,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    symbol: r?.config?.symbol || r?.config?.tvSymbol || null,
  }));
  res.json(items);
});



// PUBLIC: status/heartbeat for a strategy
router.get('/:id/status', async (req, res) => {
  try {
    const s = await Strategy.findOne({ _id: req.params.id, status: 'active' }).select('_id isPublic').lean();
    if (!s || !s.isPublic) return res.status(404).json({ error: 'Not found' });

    const st = await StrategyState.findOne({ strategyId: s._id }).lean();
    res.json({
      running: !!st,
      lastHeartbeat: st?.lastHeartbeat ?? null,
      lastProcessedBarTs: st?.json?.lastProcessedBarTs ?? null,
      entriesChecked: st?.entriesChecked ?? 0,
      entriesTriggered: st?.entriesTriggered ?? 0
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// PUBLIC: detail by id (small card)
router.get('/:id', async (req, res) => {
  try {
    const s = await Strategy.findOne({ _id: req.params.id, status: 'active' }).lean();
    if (!s || !s.isPublic) return res.status(404).json({ error: 'Not found' });
    res.json({
      _id: s._id,
      name: s.name,
      description: s.description || '',
      timeframe: s.timeframe || '—',
      marketType: s.marketType || '—',
      symbol: s.config?.symbol || s.config?.tvSymbol || 'BTC/USDT',
      roi24m: s.roi24m || 0,
      updatedAt: s.updatedAt,
      createdAt: s.createdAt,
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// AUTH: my strategies (admin dashboard)
router.get('/', authRequired, async (req, res) => {
  const rows = await Strategy.find({ owner: req.user.id }).lean();
  res.json(rows);
});

// AUTH (admin only): create
router.post('/', authRequired, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can create strategies' });
    const b = req.body || {};
    const row = await Strategy.create({
      name: b.name,
      owner: req.user.id,
      source: b.source || 'tv_webhook',
      secret: b.secret,
      config: b.config || {},
      isPublic: b.isPublic ?? true,
      timeframe: b.timeframe || '5m',
      marketType: b.marketType || 'Futures',
      description: b.description || '',
      roi24m: b.roi24m || 0
    });
    res.json(row);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

export default router;
