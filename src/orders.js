import express from 'express';
import { Order, Follower, ProfitLog, ExchangeAccount } from './models.js';
import { authRequired } from './auth.js';
import { getClient, normalizeSymbol } from './adapters/ccxtUnified.js';

const router = express.Router();
const positionsCache = new Map();
const POS_CACHE_MS = 15000;

async function fetchPositionsForUser(userId, symbolQuery) {
  const accounts = await ExchangeAccount.find({ 
    user: userId, 
    enabled: true 
  }).lean();

  if (!accounts.length) {
    return [];
  }

  const results = await Promise.all(accounts.map(async (acc) => {
      try {
          const { venue, apiKey, apiSecret, apiPass } = acc;
          if (!apiKey || !apiSecret) return [];

          const ex = getClient(venue, { apiKey, apiSecret, apiPass });
          if (venue === 'okx') {
              try {
                  if (!ex.markets || !Object.keys(ex.markets).length) {
                      await ex.loadMarkets();
                  }
              } catch (e) {}
          }

          let positions = [];
          try {
              let symbols = undefined;
              if (symbolQuery) {
                  const raw = Array.isArray(symbolQuery) ? symbolQuery : [symbolQuery];
                  symbols = await Promise.all(raw.map(s => normalizeSymbol(ex, venue, s)));
              }

              for (let attempt = 1; attempt <= 3; attempt++) {
                  try {
                      positions = await ex.fetchPositions(symbols);
                      break;
                  } catch (err) {
                      if (err.message.includes('429') || err.message.includes('Too Many Requests')) {
                          if (attempt < 3) {
                              await new Promise(r => setTimeout(r, 1000 * attempt));
                              continue;
                          }
                      }
                      throw err;
                  }
              }
          } catch (e) {
              console.error(`[POS] Failed to fetch positions for ${venue}:`, e.message);
          }

          return positions
              .filter(p => {
                  const rawSize = parseFloat(p.contracts || p.info.size || p.size || 0);
                  if (!(rawSize > 0)) return false;
                  if (venue !== 'okx') return true;
                  const amt = parseFloat(p.amount || 0);
                  if (amt > 0) return true;
                  let m;
                  try {
                      const instId = p.info?.instId;
                      if (instId && ex.marketsById?.[instId]) m = ex.marketsById[instId];
                      else m = ex.market(p.symbol);
                  } catch (e) {}
                  const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
                  return ctVal > 0;
              })
              .map(p => ({
                  _id: `${acc._id}-${p.symbol}`,
                  symbol: p.symbol,
                  venue: venue,
                  label: acc.label,
                  side: p.side || (parseFloat(p.contracts || p.info.size || p.size || 0) > 0 ? 'long' : 'short'),
                  size: (() => {
                      const rawSize = parseFloat(p.contracts || p.info.size || p.size || 0);
                      if (!(rawSize > 0)) return 0;
                      if (venue !== 'okx') return rawSize;
                      const amt = parseFloat(p.amount || 0);
                      if (amt > 0) return amt;
                      let m;
                      try {
                          const instId = p.info?.instId;
                          if (instId && ex.marketsById?.[instId]) m = ex.marketsById[instId];
                          else m = ex.market(p.symbol);
                      } catch (e) {}
                      const ctVal = Number(m?.contractSize || m?.info?.ctVal || 0);
                      if (ctVal > 0) return rawSize * ctVal;
                      return rawSize;
                  })(),
                  price: p.entryPrice,
                  entryPrice: p.entryPrice,
                  markPrice: p.markPrice,
                  pnl: p.unrealizedPnl,
                  leverage: (function() {
                      if (p.info && p.info.leverage !== undefined) {
                          const val = parseFloat(p.info.leverage);
                          if (!isNaN(val) && val >= 1) return val;
                      }
                      
                      if (p.leverage !== undefined) {
                          const val = parseFloat(p.leverage);
                          if (!isNaN(val) && val >= 1) return val;
                      }

                      const size = parseFloat(p.amount || p.contracts || 0);
                      const price = parseFloat(p.markPrice || p.entryPrice || 0);
                      const margin = parseFloat(p.initialMargin || p.info?.initialMargin || p.info?.positionInitialMargin || 0);
                      
                      if (size > 0 && price > 0 && margin > 0) {
                          const calcLev = (size * price) / margin;
                          return Math.round(calcLev); 
                      }

                      return 1;
                  })(),
                  margin: p.initialMargin || p.maintenanceMargin || 0,
                  timestamp: p.timestamp || Date.now(),
              }));

      } catch (e) {
          console.error(`Error fetching positions for account ${acc._id} (${acc.venue}):`, e.message);
          return [];
      }
  }));

  const allPositions = results.flat();
  allPositions.sort((a, b) => b.timestamp - a.timestamp);
  return allPositions;
}

async function getCachedPositions(userId, symbolQuery) {
  const key = `${userId}:${Array.isArray(symbolQuery) ? symbolQuery.join(',') : (symbolQuery || 'all')}`;
  const now = Date.now();
  const existing = positionsCache.get(key);
  if (existing && existing.data && (now - existing.ts) < POS_CACHE_MS) {
    return existing.data;
  }
  if (existing?.inFlight) {
    return existing.inFlight;
  }
  const inFlight = fetchPositionsForUser(userId, symbolQuery)
    .then(data => {
      positionsCache.set(key, { ts: Date.now(), data });
      return data;
    })
    .catch(err => {
      positionsCache.delete(key);
      throw err;
    });
  positionsCache.set(key, { ts: now, inFlight });
  return inFlight;
}

router.get('/stats', authRequired, async (req, res) => {
    try {
        const flw = await Follower.find({ user: req.user.id }).select('_id').lean();
        const ids = flw.map(f => f._id);
        
        if (ids.length === 0) {
            return res.json({ todayPnl: 0, totalPnl: 0 });
        }

        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);

        // Aggregate stats directly from DB for performance
        const stats = await Order.aggregate([
            { 
                $match: { 
                    follower: { $in: ids },
                    status: { $in: ['filled', 'closed'] },
                    realizedPnl: { $ne: 0 },
                    $or: [
                        { tag: { $in: ['tp', 'sl', 'cut_loss'] } },
                        { isManual: true },
                        { type: 'manual' }
                    ],
                } 
            },
            {
                $group: {
                    _id: null,
                    totalPnl: { $sum: '$realizedPnl' },
                    todayPnl: {
                        $sum: {
                            $cond: [
                                { $gte: ['$updatedAt', startOfDay] },
                                '$realizedPnl',
                                0
                            ]
                        }
                    }
                }
            }
        ]);

        if (stats.length > 0) {
            res.json({
                todayPnl: stats[0].todayPnl || 0,
                totalPnl: stats[0].totalPnl || 0
            });
        } else {
            res.json({ todayPnl: 0, totalPnl: 0 });
        }
    } catch (err) {
        console.error('GET /api/orders/stats error:', err);
        res.status(500).json({ error: err.message });
    }
});

router.get('/profit-logs', authRequired, async (req, res) => {
  try {
    const flw = await Follower.find({ user: req.user.id }).select('_id').lean();
    const ids = flw.map(f => f._id);
    const logs = await ProfitLog.find({ follower: { $in: ids } })
      .sort({ createdAt: -1, _id: -1 })
      .limit(200)
      .lean();
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/', authRequired, async (req,res)=>{
  const flw = await Follower.find({ user: req.user.id }).select('_id').lean();
  const ids = flw.map(f=>f._id);
  const rows = await Order.find({ follower: { $in: ids } })
    .sort({ createdAt: -1, _id: -1 })
    .limit(100)
    .populate({
      path: 'follower',
      populate: { path: 'exchangeAccount', select: 'venue label' }
    })
    .populate('linkedTp', 'status price profitFee realizedPnl feeCharged filledPrice filledQty updatedAt createdAt meta')
    .lean();
  for (const r of rows) {
    const venue = r?.follower?.exchangeAccount?.venue;
    if (String(venue || '').toLowerCase() !== 'okx') continue;
    if (Number(r.filledQty || 0) > 0) {
      r.qty = Number(r.filledQty);
    }
    if (r.linkedTp && Number(r.linkedTp.filledQty || 0) > 0) {
      r.linkedTp.qty = Number(r.linkedTp.filledQty);
    }
  }
  res.json(rows);
});

// New endpoint: fetch live positions from connected exchanges
router.get('/positions', authRequired, async (req, res) => {
  try {
    const allPositions = await getCachedPositions(req.user.id, req.query.symbol);
    res.json(allPositions);

  } catch (err) {
    console.error("Error in /positions:", err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/positions/stream', authRequired, async (req, res) => {
  try {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    let isClosed = false;
    const send = async () => {
      if (isClosed) return;
      try {
        const positions = await getCachedPositions(req.user.id, req.query.symbol);
        res.write(`data: ${JSON.stringify({ ts: Date.now(), positions })}\n\n`);
      } catch (e) {
        res.write(`event: error\ndata: ${JSON.stringify({ message: e.message })}\n\n`);
      }
    };

    await send();
    const interval = setInterval(send, 2000);

    req.on('close', () => {
      isClosed = true;
      clearInterval(interval);
    });
  } catch (err) {
    res.status(500).end();
  }
});

// Helper to find account
async function getAccount(userId, accountId) {
    const acc = await ExchangeAccount.findOne({ _id: accountId, user: userId });
    if (!acc) throw new Error('Account not found');
    return acc;
}

router.post('/close', authRequired, async (req, res) => {
    try {
        const { accountId, symbol, side, size } = req.body;
        // side is the CURRENT position side (e.g. 'long'). We need to 'sell'.
        const orderSide = (side === 'long' || side === 'buy') ? 'sell' : 'buy';

        const acc = await getAccount(req.user.id, accountId);
        const { venue, apiKey, apiSecret, apiPass } = acc;
        
        const ex = getClient(venue, { apiKey, apiSecret, apiPass });
        const marketSymbol = await normalizeSymbol(ex, venue, symbol);

        const symbolToSend = (venue === 'okx' && ex.markets?.[marketSymbol]?.id) 
           ? ex.markets[marketSymbol].id 
           : marketSymbol;

        // reduceOnly ensures we don't open a new opposite position if size is slightly off
        const order = await ex.createOrder(symbolToSend, 'market', orderSide, size, undefined, { reduceOnly: true });
        res.json({ ok: true, order });
    } catch (e) {
        console.error('Close position error:', e);
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.post('/tpsl', authRequired, async (req, res) => {
    try {
        const { accountId, symbol, side, type, triggerPrice, size } = req.body; 
        // type: 'TP' or 'SL'
        // side: CURRENT position side. 
        // If Long: TP/SL is Sell.
        const orderSide = (side === 'long' || side === 'buy') ? 'sell' : 'buy';
        
        const acc = await getAccount(req.user.id, accountId);
        const { venue, apiKey, apiSecret, apiPass } = acc;
        
        const ex = getClient(venue, { apiKey, apiSecret, apiPass });
        const marketSymbol = await normalizeSymbol(ex, venue, symbol);

        // Map to CCXT types
        let ccxtType = 'market'; 
        const params = { reduceOnly: true };

        // Bitget specific fix for reduceOnly
        if (venue.includes('bitget')) {
             // If reduceOnly is true, we must be careful with other params.
             // CCXT for Bitget handles reduceOnly by adding tradeSide: close if mapped correctly.
             // However, passing specific params often helps avoid ambiguity.
             // But for Bitget, 'reduceOnly' parameter in CCXT should be enough if not conflicting.
             // The 400172 error suggests a conflict or missing param.
        }

        // CCXT Unified Trigger Price: 'triggerPrice' or 'stopPrice'
        // Some exchanges need 'stopPrice' in params for createOrder
        params.stopPrice = triggerPrice;
        params.triggerPrice = triggerPrice;

        if (type === 'SL') {
            ccxtType = 'stop_market'; 
        } else if (type === 'TP') {
             ccxtType = 'take_profit_market';
        }

        // Bitget doesn't support 'take_profit_market' / 'stop_market' with reduceOnly in the same way?
        // Actually Bitget uses 'triggerPrice' with normal plan orders.
        // Let's use CCXT's unified fields, but for Bitget we might need to be careful.
        
        // Fix for Bitget 400172:
        if (venue.includes('bitget')) {
             // For Bitget, 'stop_market' and 'take_profit_market' map to plan orders.
             // 1. Remove reduceOnly for trigger orders (it often conflicts with plan order params).
             if (ccxtType !== 'market' && ccxtType !== 'limit') {
                 delete params.reduceOnly;
             }

             // 2. Add productType and marginCoin if missing (assuming USDT perps for now)
             // CCXT usually infers this from the symbol (BTC/USDT:USDT), but sometimes explicit params help.
             // We can check if marketSymbol implies linear USDT.
             if (marketSymbol.endsWith(':USDT')) {
                params.productType = 'USDT-FUTURES';
                params.marginCoin = 'USDT';
             }
        }

        console.log(`[orders/tpsl] ${venue} ${ccxtType} ${orderSide} ${size} params=`, params);

        const symbolToSend = (venue === 'okx' && ex.markets?.[marketSymbol]?.id) 
           ? ex.markets[marketSymbol].id 
           : marketSymbol;

        const order = await ex.createOrder(symbolToSend, ccxtType, orderSide, size, undefined, params);
        res.json({ ok: true, order });

    } catch (e) {
        console.error('TP/SL error:', e);
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
