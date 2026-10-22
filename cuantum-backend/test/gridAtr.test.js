// test/gridAtr.test.js
// Unit tests for the pure Grid ATR decision module (node:test, no deps).
//
// Covers: indicator math (Wilder ATR, EMA), config/state normalization,
// the lay/recenter/close state machine, trend filter, idle recenter,
// and the daily recenter budget (including the fresh-lay gating that
// prevents close->re-lay from bypassing the budget).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID_SOURCE,
  tfToMs,
  atrWilder,
  ema,
  clampSpacingFrac,
  normalizeGridCfg,
  normalizeGridState,
  gridStep,
  resolveLegStatus,
} from '../src/sources/gridAtr.js';

// Synthetic OHLCV helper: rows are [ts, o, h, l, c, v].
const bars = (close, n = 30, range = 10, ts0 = 0) =>
  Array.from({ length: n }, (_, i) => {
    const c = close;
    return [ts0 + i * 14400e3, c, c + range / 2, c - range / 2, c, 1];
  });

const baseCfg = normalizeGridCfg({});
// ctx with close=100, 4h bars, ATR ~ 10 (1% of price), no trend filter.
const ctx = (over = {}) => ({
  barTs: 1_000_000_000_000,
  close: 100,
  atr: 10,
  atrFrac: 0.1,
  ...over,
});

describe('GRID_SOURCE', () => {
  it('is the cuanterus_grid_atr discriminator', () => {
    assert.equal(GRID_SOURCE, 'cuanterus_grid_atr');
  });
});

describe('tfToMs', () => {
  it('maps known timeframes and falls back to 4h', () => {
    assert.equal(tfToMs('4h'), 14400e3);
    assert.equal(tfToMs('1d'), 86400e3);
    assert.equal(tfToMs('nope'), 14400e3);
    assert.equal(tfToMs(undefined), 14400e3);
  });
});

describe('atrWilder', () => {
  it('returns a constant true range for constant-range bars', () => {
    const ohlc = bars(100, 30, 10);
    const a = atrWilder(ohlc, 20);
    assert.ok(a > 0);
    assert.equal(a, 10); // constant TR -> RMA stays at 10
  });

  it('tracks rising volatility', () => {
    const ohlc = bars(100, 30, 10);
    for (let i = 20; i < ohlc.length; i++) ohlc[i][2] += 5; // widen highs
    const a = atrWilder(ohlc, 20);
    assert.ok(a > 10);
  });

  it('returns null without enough data', () => {
    assert.equal(atrWilder(bars(100, 10), 20), null);
    assert.equal(atrWilder(null, 20), null);
  });
});

describe('ema', () => {
  it('is null with not enough values', () => {
    assert.equal(ema([1, 2], 5), null);
  });

  it('follows a rising series from above and lags behind it', () => {
    const values = Array.from({ length: 40 }, (_, i) => i + 1);
    const e = ema(values, 10);
    // EMA(10) on a +1/step ramp lags by ~(period-1)/2 ≈ 4.5 steps
    assert.ok(e > 30 && e < 40, `ema=${e}`);
  });
});

describe('clampSpacingFrac', () => {
  it('clamps into [0.0005, 0.1]', () => {
    assert.equal(clampSpacingFrac(0), 0.0005);
    assert.equal(clampSpacingFrac(0.5), 0.1);
    assert.equal(clampSpacingFrac(0.01), 0.01);
    assert.equal(clampSpacingFrac('x'), 0.0005);
  });
});

describe('normalizeGridCfg', () => {
  it('fills defaults and coerces junk', () => {
    const c = normalizeGridCfg({ atrTf: '4H', gridLevels: 'x', atrMult: 'x' });
    assert.equal(c.atrTf, '4h');
    assert.equal(c.gridLevels, 4);
    assert.equal(c.atrMult, 1);
    assert.equal(c.mode, 'long');
  });

  it('clamps out-of-range numerics', () => {
    const c = normalizeGridCfg({
      atrPeriod: 9999,
      gridLevels: 99,
      atrMult: 99,
      recenterMult: 99,
      idleBars: 999,
      tpAtrMult: 99,
      slAtrMult: -5,
      maxRecenters: 0,
    });
    assert.equal(c.atrPeriod, 100);
    assert.equal(c.gridLevels, 8);
    assert.equal(c.atrMult, 5);
    assert.equal(c.recenterMult, 10);
    assert.equal(c.idleBars, 48);
    assert.equal(c.tpAtrMult, 3);
    assert.equal(c.slAtrMult, 0);
    assert.equal(c.maxRecenters, 1);
  });

  it('rejects unknown modes and timeframes', () => {
    const c = normalizeGridCfg({ gridMode: 'sideways', atrTf: '7h' });
    assert.equal(c.mode, 'long');
    assert.equal(c.atrTf, '4h');
  });
});

describe('normalizeGridState', () => {
  it('returns a default state for undefined/garbage', () => {
    const s = normalizeGridState(undefined);
    assert.equal(s.active, false);
    assert.deepEqual(s.levels, []);
    assert.deepEqual(s.openOrders, {});
    const g = normalizeGridState({ levels: 'garbage', openOrders: [1] });
    assert.deepEqual(g.levels, []);
    assert.deepEqual(g.openOrders, {});
  });

  it('keeps valid legs and normalizes statuses', () => {
    const s = normalizeGridState({
      active: true,
      base: 100,
      levels: [
        { leg: 1, side: 'buy', price: 99, tpPrice: 100, status: 'pending' },
        { leg: 2, side: 'junk', price: 0, status: 'bogus' }, // dropped
        { leg: 3, side: 'sell', price: 101, status: 'weird' },
      ],
      openOrders: { f1: { 1: 'o1' } },
    });
    assert.equal(s.levels.length, 2);
    assert.equal(s.levels[0].side, 'buy');
    assert.equal(s.levels[1].side, 'sell'); // 'junk' -> buy
    assert.equal(s.levels[1].status, 'pending');
    assert.deepEqual(s.openOrders, { f1: { 1: 'o1' } });
  });
});

describe('gridStep — fresh lay', () => {
  it('lays on the first valid tick when no trend filter blocks it', () => {
    const { state, lay, events } = gridStep(undefined, ctx(), baseCfg);
    assert.equal(state.active, true);
    assert.equal(lay.length, baseCfg.gridLevels); // long mode: buys only
    assert.ok(lay.every((l) => l.side === 'buy'));
    assert.ok(lay.every((l) => l.price < 100)); // buys sit below base
    assert.ok(events.some((e) => e.type === 'lay'));
    assert.equal(lay[0].tpPrice > lay[0].price, true); // buy TP above price
  });

  it('neutral mode lays both sides, capped at 16 legs', () => {
    const c = normalizeGridCfg({ gridMode: 'neutral', gridLevels: 8 });
    const { lay } = gridStep(undefined, ctx(), c);
    assert.equal(lay.length, 16);
    assert.ok(lay.some((l) => l.side === 'sell'));
  });

  it('short mode lays sell legs above base', () => {
    const c = normalizeGridCfg({ gridMode: 'short' });
    const { lay } = gridStep(undefined, ctx(), c);
    assert.ok(lay.every((l) => l.side === 'sell'));
    assert.ok(lay.every((l) => l.price > 100));
  });

  it('does not re-lay within the same bar (no mid-bar re-fire)', () => {
    const first = gridStep(undefined, ctx(), baseCfg);
    const second = gridStep(first.state, ctx(), baseCfg);
    assert.equal(second.lay, null);
    assert.equal(second.state.active, true); // still active
  });

  it('skips a fresh lay when the trend filter blocks it', () => {
    const c = normalizeGridCfg({ trendEmaSlow: 50 });
    // long mode: close must be >= emaSlow
    const { lay, events } = gridStep(undefined, ctx({ emaSlow: 105 }), c);
    assert.equal(lay, null);
    assert.ok(events.some((e) => e.type === 'skip' && e.reason === 'trend_filter'));
  });

  it('lays a fresh grid when price is above the trend EMA', () => {
    const c = normalizeGridCfg({ trendEmaSlow: 50 });
    const { lay } = gridStep(undefined, ctx({ emaSlow: 90 }), c);
    assert.equal(lay.length, baseCfg.gridLevels);
  });
});

describe('gridStep — recenter triggers', () => {
  const activeState = () => gridStep(undefined, ctx(), baseCfg).state;

  it('recenters on deviation beyond recenterMult ATRs', () => {
    const s = activeState();
    s.base = 100;
    const { lay, state: s2, events } = gridStep(s, ctx({ close: 140 }), baseCfg); // 4 ATR away
    assert.ok(lay);
    assert.ok(events.some((e) => e.type === 'recenter' && e.reason === 'deviation'));
    // gridStep mutates a normalized copy — assert on the returned state
    assert.equal(s2.recenters, 2); // fresh lay (1) + this recenter (2)
    assert.equal(s2.base, 140);
  });

  it('recenters on a trend flip for long grids', () => {
    const c = normalizeGridCfg({ trendEmaSlow: 50 });
    const { state: s } = gridStep(undefined, ctx({ emaSlow: 90 }), c); // laid
    const { lay, events } = gridStep(s, ctx({ close: 100, emaSlow: 105 }), c);
    assert.ok(lay);
    assert.ok(events.some((e) => e.type === 'recenter' && e.reason === 'trend_flip'));
  });

  it('recenters after idle bars with no filled legs', () => {
    const s = activeState();
    s.laidBarTs = 900_000_000_000;
    const nowTs = 1_000_000_000_000;
    const idleMs = 6 * tfToMs('4h'); // idleBars default
    const { lay, events } = gridStep(s, ctx({ barTs: nowTs, close: s.base }), baseCfg);
    assert.ok(lay);
    assert.ok(events.some((e) => e.type === 'recenter' && e.reason === 'idle'));
    assert.ok(nowTs - 900_000_000_000 >= idleMs);
  });

  it('does NOT idle-recenter when a leg is filled', () => {
    const s = activeState();
    s.laidBarTs = 0; // far in the past
    s.levels[0].status = 'filled';
    const { lay } = gridStep(s, ctx({ close: s.base, barTs: 1_000_000_000_000 }), baseCfg);
    assert.equal(lay, null);
  });

  it('degenerate ATR is skipped, never laid', () => {
    const { lay, events } = gridStep(undefined, ctx({ atr: 0 }), baseCfg);
    assert.equal(lay, null);
    assert.ok(events.some((e) => e.reason === 'atr_degenerate'));
  });
});

describe('gridStep — close & daily budget', () => {
  it('closes itself when every leg is resolved', () => {
    const { state: s } = gridStep(undefined, ctx(), baseCfg);
    s.levels.forEach((l) => (l.status = 'tp_filled'));
    const { lay, state: s2, events } = gridStep(
      s,
      ctx({ close: 100, barTs: 1_000_000_001_000 }),
      baseCfg,
    );
    assert.equal(lay, null);
    // gridStep mutates a normalized copy — assert on the returned state
    assert.equal(s2.active, false);
    assert.deepEqual(s2.levels, []);
    assert.ok(events.some((e) => e.type === 'close'));
  });

  it('caps re-lays per UTC day (maxRecenters), fresh lays included', () => {
    const c = normalizeGridCfg({ maxRecenters: 2 });
    // 1st lay (fresh)
    let r = gridStep(undefined, ctx(), c);
    assert.ok(r.lay);
    // 2nd lay: deviation recenter
    r.state.base = 50; // 5 ATR away
    r = gridStep(r.state, ctx({ close: 100, barTs: 1_000_000_001_000 }), c);
    assert.ok(r.lay);
    assert.equal(r.state.recentersDay, 2);
    // 3rd action now blocked: deviation again, budget exhausted
    r.state.base = 50;
    r = gridStep(r.state, ctx({ close: 100, barTs: 1_000_000_002_000 }), c);
    assert.equal(r.lay, null);
    assert.ok(
      r.events.some((e) => e.type === 'skip' && e.reason === 'max_recenters' && e.want === 'deviation'),
    );
    // close the grid, then a FRESH lay must also be blocked
    r.state.levels.forEach((l) => (l.status = 'canceled'));
    r = gridStep(r.state, ctx({ barTs: 1_000_000_003_000 }), c); // self-close
    assert.equal(r.state.active, false);
    r = gridStep(r.state, ctx({ barTs: 1_000_000_004_000 }), c); // wants fresh lay
    assert.equal(r.lay, null);
    assert.ok(r.events.some((e) => e.reason === 'max_recenters' && e.want === 'fresh'));
  });

  it('budget resets on the UTC day rollover', () => {
    const c = normalizeGridCfg({ maxRecenters: 1 });
    const { state: s } = gridStep(undefined, ctx(), c);
    s.recentersDay = 1;
    s.recentersDayKey = '1999-01-01'; // stale day key -> rolls
    const nowKey = new Date().toISOString().slice(0, 10);
    assert.notEqual(s.recentersDayKey, nowKey);
    s.base = 50;
    const { lay, state: s2 } = gridStep(s, ctx({ close: 100, barTs: 1_000_000_002_000 }), c);
    assert.equal(s2.recentersDay, 1); // one recenter after reset
    assert.ok(lay);
  });
});

describe('resolveLegStatus', () => {
  const mk = (entry = [], tp = [], sl = []) => ({
    entryDocs: entry.map((status) => ({ status })),
    tpDocs: tp.map((status) => ({ status })),
    slDocs: sl.map((status) => ({ status })),
  });

  it('derives the platform status vocabulary', () => {
    assert.equal(resolveLegStatus(mk()), 'pending');
    assert.equal(resolveLegStatus(mk(['closed'])), 'filled');
    assert.equal(resolveLegStatus(mk(['open'], ['closed'])), 'tp_filled');
    assert.equal(resolveLegStatus(mk(['open'], [], ['filled'])), 'sl_filled');
    assert.equal(resolveLegStatus(mk(['canceled'])), 'canceled');
    assert.equal(resolveLegStatus(mk(['expired'])), 'dead');
    assert.equal(resolveLegStatus(mk(['open'], ['open'], ['canceled'])), 'pending');
    // SL closed wins over TP closed
    assert.equal(resolveLegStatus(mk(['open'], ['closed'], ['closed'])), 'sl_filled');
  });
});
