// src/execWebhook.js
import express from 'express';
import { Strategy, StrategyState } from './models.js';
import { routeTriggersToFollowers } from './runner.js';
import cuanterusRunner from './sources/cuanterusV2.js';

const router = express.Router();

/**
 * Existing generic trade endpoint (kept for backward compatibility).
 * You can still POST /api/exec/trade with side/price if you want.
 */
router.post('/trade', async (req, res) => {
  try {
    const {
      secret,
      strategyId,
      strategyName,
      side,
      price,
      symbol,
      cancelOpposite = true,
      tpPct,
      slPct,
      ts,
      batch,
    } = req.body || {};

    if (!secret) return res.status(400).json({ error: 'Missing secret' });

    const q = strategyId
      ? { _id: strategyId, status: 'active' }
      : { name: strategyName, status: 'active' };

    const strategy = await Strategy.findOne(q).lean();
    if (!strategy) return res.status(404).json({ error: 'Strategy not found or inactive' });
    if (!strategy.secret || strategy.secret !== secret) {
      return res.status(403).json({ error: 'Invalid secret' });
    }

    let triggers = [];
    if (Array.isArray(batch) && batch.length) {
      triggers = batch.map((t) => ({
        side: String(t.side || '').toLowerCase() === 'sell' ? 'sell' : 'buy',
        limitPrice: (t.price != null) ? Number(t.price) : undefined,
        cancelOpposite: t.cancelOpposite !== false,
        tpHintPct: (t.tpPct != null) ? Number(t.tpPct) : undefined,
        slHintPct: (t.slPct != null) ? Number(t.slPct) : undefined,
        ts: t.ts ? Number(t.ts) : Date.now(),
        symbolOverride: t.symbol,
      }));
    } else {
      if (!side) return res.status(400).json({ error: 'Missing side' });
      const trig = {
        side: String(side).toLowerCase() === 'sell' ? 'sell' : 'buy',
        limitPrice: (price != null) ? Number(price) : undefined,
        cancelOpposite: cancelOpposite !== false,
        tpHintPct: (tpPct != null) ? Number(tpPct) : undefined,
        slHintPct: (slPct != null) ? Number(slPct) : undefined,
        ts: ts ? Number(ts) : Date.now(),
        symbolOverride: symbol,
      };
      triggers.push(trig);
    }

    const tvSymbol = symbol || strategy?.config?.symbol || 'BTCUSDT';
    const lastPrice = (price != null) ? Number(price) : undefined;

    const summary = triggers.map(t => `${t.side}${t.limitPrice ? '@'+t.limitPrice : ''}`).join(', ');
    console.log(`[trigger] strategy="${strategy.name}" tvSymbol=${tvSymbol} → ${summary}`);

    await routeTriggersToFollowers(strategy, tvSymbol, lastPrice, triggers);
    return res.json({ ok: true, routed: triggers.length });
  } catch (e) {
    console.error('[execWebhook/trade] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

/**
 * NEW: POST /api/exec/strategy
 * Body:
 *  {
 *    "secret": "LONG_RANDOM_SECRET",   // required (Strategy.secret)
 *    "strategyId": "..." ,             // required
 *    "side": "buy" | "sell"            // optional; if omitted we place both sides (mirrors Pine "arm both")
 *  }
 *
 * Behavior:
 *  - Runs the native CUANTERUS runner once to compute the freshest levels (limit, TP, SL).
 *  - If runner yields no triggers, we synthesize mirrored BUY+SELL entries using lastPrice & ATR4H/6.
 *  - Routes triggers to all live followers (so cancel-opposite, TP/SL wiring etc. happens downstream).
 */
router.post('/strategy', async (req, res) => {
  try {
    const { secret, strategyId, side } = req.body || {};
    if (!secret) return res.status(400).json({ error: 'Missing secret' });
    if (!strategyId) return res.status(400).json({ error: 'Missing strategyId' });

    const strategy = await Strategy.findOne({ _id: strategyId, status: 'active' }).lean();
    if (!strategy) return res.status(404).json({ error: 'Strategy not found or inactive' });
    if (!strategy.secret || strategy.secret !== secret) {
      return res.status(403).json({ error: 'Invalid secret' });
    }

    // 1) Run the CUANTERUS logic once — it returns { triggered, triggers[], tvSymbol, lastPrice, debug }
    const run = await cuanterusRunner(strategy, { oneShot: true });

    // Prefer the runner’s own symbol/price; fall back to StrategyState or config
    const tvSymbol = String(run?.tvSymbol || strategy?.config?.symbol || 'BTCUSDT');
    let lastPrice = Number.isFinite(run?.lastPrice) ? Number(run.lastPrice) : undefined;
    if (!Number.isFinite(lastPrice)) {
      const st = await StrategyState.findOne({ strategyId: strategy._id }).lean();
      if (Number.isFinite(st?.json?.lastPrice)) lastPrice = Number(st.json.lastPrice);
    }

    // Helper: build one trigger object
    const mkTrig = (sd, px, atrPct) => ({
      side: sd,                        // 'buy' | 'sell'
      limitPrice: px,                  // computed entry limit
      cancelOpposite: true,            // mirror: cancel opposite on fill
      tpHintPct: atrPct,               // hint to downstream for TP
      slHintPct: atrPct,               // hint to downstream for SL (your runner/router uses this)
      ts: Date.now(),
      symbolOverride: tvSymbol,        // ensure symbol is carried through
    });

    // Extract ATR4H%/6 the runner computed (if provided)
    const atrPct =
      Number(run?.debug?.atr4hPctDiv6) ||   // exact field if you exposed it
      Number(run?.debug?.atr4hPct) ||       // or raw 4H% if you used it directly
      Number(strategy?.config?.atr4hDivisorPct) || // optional custom cfg
      0;

    let triggers = [];

    // 2) Use runner’s computed triggers if present
    if (Array.isArray(run?.triggers) && run.triggers.length) {
      triggers = run.triggers.map(t => ({
        side: (String(t.side).toLowerCase() === 'sell') ? 'sell' : 'buy',
        limitPrice: Number(t.limitPrice ?? lastPrice),
        cancelOpposite: t.cancelOpposite !== false,
        tpHintPct: Number.isFinite(t.tpHintPct) ? Number(t.tpHintPct) : (atrPct || undefined),
        slHintPct: Number.isFinite(t.slHintPct) ? Number(t.slHintPct) : (atrPct || undefined),
        ts: t.ts ? Number(t.ts) : Date.now(),
        symbolOverride: t.symbol || tvSymbol
      }));
    }

    // 3) If no triggers from runner, synthesize BUY & SELL around lastPrice using ATR4H/6
    if (!triggers.length) {
      if (!Number.isFinite(lastPrice)) {
        return res.status(503).json({ error: 'No last price available to synthesize orders' });
      }
      // If atrPct is missing, assume a conservative 0.2% typical BTC (~ your notes)
      const useAtrPct = atrPct && atrPct > 0 ? atrPct : 0.2;

      const limBuy  = lastPrice * (1 - useAtrPct / 100);
      const limSell = lastPrice * (1 + useAtrPct / 100);

      const wantSide = String(side || '').toLowerCase();
      if (!wantSide || wantSide === 'buy')  triggers.push(mkTrig('buy',  limBuy,  useAtrPct));
      if (!wantSide || wantSide === 'sell') triggers.push(mkTrig('sell', limSell, useAtrPct));
    } else {
      // If caller specified side, filter to that side only
      if (side) {
        const wantSide = String(side).toLowerCase();
        triggers = triggers.filter(t => t.side === (wantSide === 'sell' ? 'sell' : 'buy'));
        if (!triggers.length) {
          return res.status(409).json({ error: `Runner produced no "${wantSide}" trigger` });
        }
      }
    }

    // Log summary
    const summary = triggers.map(t => `${t.side}@${Number(t.limitPrice).toFixed(6)} (tp/sl≈${t.tpHintPct || 'n/a'}%)`).join(', ');
    console.log(`[trigger/by-strategy] "${strategy.name}" ${tvSymbol} → ${summary}`);

    // 4) Route to followers (downstream will place orders, set leverage/hedge, cancel opposite, wire TP/SL)
    await routeTriggersToFollowers(strategy, tvSymbol, lastPrice, triggers);

    return res.json({ ok: true, symbol: tvSymbol, routed: triggers.length, lastPrice, usedAtrPct: atrPct || null });
  } catch (e) {
    console.error('[execWebhook/strategy] error:', e);
    return res.status(500).json({ error: e.message || 'Internal error' });
  }
});

export default router;
