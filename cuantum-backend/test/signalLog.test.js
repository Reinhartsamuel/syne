// test/signalLog.test.js
// Unit tests for the pure parts of the signal log (node:test, no deps).
//
// Covers the row builders that the runner feeds (`triggerSignalRows` for
// V2/V3 entries, `gridEventSignalRows` for ATR-grid events), the validation
// in `buildSignalRow` (nothing half-empty reaches the UI table) and the
// public read shape in `toPublicSignal` (no `payload`, stable fields).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildSignalRow,
  triggerSignalRows,
  gridEventSignalRows,
  heartbeatSignalRow,
  heartbeatDue,
  SIGNAL_HEARTBEAT_MS,
  toPublicSignal,
  normalizeSide,
  fmtPrice,
} from '../src/services/signalLog.js';

import { normalizeGridCfg } from '../src/sources/gridAtr.js';

const CFG = normalizeGridCfg({
  symbol: 'BTCUSDT',
  atrTf: '4h',
  gridLevels: 4,
  gridMode: 'long',
});

describe('triggerSignalRows', () => {
  it('maps one row per trigger, preferring the limit price', () => {
    const rows = triggerSignalRows(
      [
        { side: 'buy', limitPrice: 91250.5 },
        { side: 'SELL', limitPrice: 93100 },
      ],
      {
        price: 92000,
        symbol: 'BTC/USDT:USDT',
        timeframe: '240m',
        barTs: Date.UTC(2026, 9, 22, 12, 0, 0),
        label: 'EMA cross',
      },
    );

    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((r) => [r.type, r.side, r.price]),
      [
        ['entry', 'buy', 91250.5],
        ['entry', 'sell', 93100],
      ],
    );
    assert.match(rows[0].detail, /EMA cross · limit 91,250\.5 · bar 2026-10-22T12:00:00\.000Z/);
    assert.equal(rows[0].symbol, 'BTC/USDT:USDT');
    assert.equal(rows[0].timeframe, '240m');
    assert.equal(rows[0].barTs, Date.UTC(2026, 9, 22, 12, 0, 0));
    assert.equal(rows[0].meta.refPrice, 92000);
  });

  it('falls back to the reference price and calls out a market entry', () => {
    const rows = triggerSignalRows([{ side: 'buy' }], { price: 50000 });
    assert.equal(rows[0].price, 50000);
    assert.equal(rows[0].meta.limitPrice, undefined);
    assert.match(rows[0].detail, /market/);
  });

  it('returns an empty array for missing triggers', () => {
    assert.deepEqual(triggerSignalRows(undefined, {}), []);
    assert.deepEqual(triggerSignalRows([], {}), []);
  });
});

describe('gridEventSignalRows', () => {
  const marketCtx = { barTs: Date.UTC(2026, 9, 22, 8, 0, 0), close: 92000, atr: 900 };
  const base = { cfg: CFG, ctx: marketCtx, symbol: 'BTC/USDT:USDT', timeframe: '4h', venue: 'binance' };

  it('records a fresh lay with the leg count and ATR fraction', () => {
    const rows = gridEventSignalRows(
      [{ type: 'lay', reason: null, base: 92000, atr: 900, atrFrac: 0.00978, levels: 4, recenters: 1 }],
      base,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, 'lay');
    assert.equal(rows[0].side, 'buy'); // long mode lays buys only
    assert.equal(rows[0].price, 92000);
    assert.equal(rows[0].venue, 'binance');
    assert.match(rows[0].detail, /4 leg\(s\) · base 92,000 · ATR 0\.978%/);
    assert.equal(rows[0].meta.levels, 4);
  });

  it('records a recenter with its reason', () => {
    const rows = gridEventSignalRows(
      [{ type: 'recenter', reason: 'deviation', base: 88000, levels: 4, atrFrac: 0.01 }],
      base,
    );
    assert.equal(rows[0].type, 'recenter');
    assert.match(rows[0].detail, /reason deviation/);
    assert.equal(rows[0].meta.reason, 'deviation');
  });

  it('records a close', () => {
    const rows = gridEventSignalRows([{ type: 'close', base: 88500, reason: 'all_legs_resolved' }], base);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, 'close');
    assert.equal(rows[0].price, 88500);
    assert.match(rows[0].detail, /all legs resolved · base 88,500/);
  });

  it('keeps a blocking skip but drops noise (degenerate ATR)', () => {
    const rows = gridEventSignalRows(
      [
        { type: 'skip', reason: 'atr_degenerate' },
        { type: 'skip', reason: 'trend_filter' },
        { type: 'skip', reason: 'max_recenters', want: 'recenter' },
      ],
      base,
    );
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => r.meta.reason), ['trend_filter', 'max_recenters']);
    assert.match(rows[1].detail, /no recenter — max_recenters/);
  });

  it('sets side from the grid mode', () => {
    const shortCfg = normalizeGridCfg({ gridMode: 'short' });
    const rows = gridEventSignalRows([{ type: 'lay', base: 1, levels: 2 }], { ...base, cfg: shortCfg });
    assert.equal(rows[0].side, 'sell');
    const neutralCfg = normalizeGridCfg({ gridMode: 'neutral' });
    const rows2 = gridEventSignalRows([{ type: 'lay', base: 1, levels: 2 }], { ...base, cfg: neutralCfg });
    assert.equal(rows2[0].side, undefined);
  });
});

describe('heartbeatSignalRow', () => {
  it('builds a signal-only liveness row tagged in meta', () => {
    const row = heartbeatSignalRow({
      source: 'cuanterus_grid_atr',
      side: 'buy',
      price: 92000,
      symbol: 'BTC/USDT:USDT',
      timeframe: '4h',
      venue: 'binance',
      barTs: 123,
      detail: 'grid holding · 4 leg(s)',
      meta: { engine: 'grid_atr' },
    });
    assert.equal(row.type, 'signal');
    assert.equal(row.side, undefined);
    assert.equal(row.price, 92000);
    assert.equal(row.meta.heartbeat, true);
    assert.equal(row.meta.engine, 'grid_atr');
    assert.match(row.detail, /grid holding/);
  });

  it('returns null without a detail string', () => {
    assert.equal(heartbeatSignalRow({ price: 1 }), null);
    assert.equal(heartbeatSignalRow({}), null);
  });

  it('survives buildSignalRow as a signal-only heartbeat row', () => {
    const doc = buildSignalRow('68c79fa9084d59bf78747a9f', {
      ...heartbeatSignalRow({ price: 1, detail: 'hb', meta: { engine: 'v2' } }),
      mode: 'signal-only',
    });
    assert.equal(doc.type, 'signal');
    assert.equal(doc.meta.heartbeat, true);
    assert.equal(doc.meta.engine, 'v2');
    assert.equal(doc.mode, 'signal-only');
    // TTL marker is set only on heartbeat rows (drives the Signal TTL index).
    assert.ok(doc.heartbeatExpireAt instanceof Date);
    assert.ok(doc.heartbeatExpireAt.getTime() > Date.now());
  });

  it('does not stamp the TTL marker on regular signal rows', () => {
    const doc = buildSignalRow('68c79fa9084d59bf78747a9f', {
      type: 'entry',
      price: 10,
      detail: 'x',
    });
    assert.equal(doc.heartbeatExpireAt, undefined);
  });
});

describe('heartbeatDue', () => {
  const now = 1_000_000_000;

  it('is due only after the configured interval', () => {
    assert.equal(heartbeatDue(now - SIGNAL_HEARTBEAT_MS, now), true);
    assert.equal(heartbeatDue(now - SIGNAL_HEARTBEAT_MS + 1, now), false);
  });

  it('treats a never-emitted strategy (0/undefined) as due', () => {
    assert.equal(heartbeatDue(0, now), true);
    assert.equal(heartbeatDue(undefined, now), true);
    assert.equal(heartbeatDue(null, now), true);
  });
});

describe('buildSignalRow', () => {
  const strategyId = '68c79fa9084d59bf78747a9f';

  it('drops rows with neither price nor detail', () => {
    assert.equal(buildSignalRow(strategyId, { type: 'entry' }), null);
    assert.equal(buildSignalRow(null, { type: 'entry', price: 1 }), null);
  });

  it('normalizes side, type and mode', () => {
    const row = buildSignalRow(strategyId, {
      type: 'not-a-type',
      side: 'LONG',
      price: 10,
      mode: 'live',
      detail: 'x',
    });
    assert.equal(row.type, 'signal');
    assert.equal(row.side, 'buy');
    assert.equal(row.mode, 'live');
    assert.equal(buildSignalRow(strategyId, { price: 10 }).mode, 'signal-only');
  });

  it('caps the detail length and string fields', () => {
    const row = buildSignalRow(strategyId, {
      type: 'entry',
      price: 1,
      detail: 'x'.repeat(1000),
      symbol: 'y'.repeat(100),
    });
    assert.equal(row.detail.length, 200);
    assert.equal(row.symbol.length, 32);
  });

  it('keeps meta objects and rejects arrays for meta', () => {
    assert.deepEqual(buildSignalRow(strategyId, { price: 1, meta: { a: 1 } }).meta, { a: 1 });
    assert.deepEqual(buildSignalRow(strategyId, { price: 1, meta: [1, 2] }).meta, [1, 2]);
    assert.deepEqual(buildSignalRow(strategyId, { price: 1 }).meta, {});
  });
});

describe('toPublicSignal', () => {
  it('maps a doc to the UI shape and drops the raw payload', () => {
    const out = toPublicSignal({
      _id: 'abc',
      createdAt: '2026-10-22T08:00:00.000Z',
      type: 'lay',
      mode: 'signal-only',
      source: 'cuanterus_grid_atr',
      side: 'buy',
      symbol: 'BTC/USDT:USDT',
      timeframe: '4h',
      venue: 'binance',
      price: '92000',
      qty: null,
      barTs: 1,
      detail: '4 leg(s)',
      meta: { levels: 4 },
      payload: { secret: 'nope' },
      heartbeatExpireAt: new Date(),
    });
    assert.equal(out.id, 'abc');
    assert.equal(out.ts, '2026-10-22T08:00:00.000Z');
    assert.equal(out.price, 92000);
    assert.equal(out.qty, null);
    assert.equal(out.meta.levels, 4);
    assert.equal(out.payload, undefined);
    assert.equal(out.heartbeatExpireAt, undefined);
    assert.equal(out.mode, 'signal-only');
  });

  it('defaults an unknown mode to signal-only and tolerates empty docs', () => {
    assert.equal(toPublicSignal({ _id: 'x' }).mode, 'signal-only');
    assert.equal(toPublicSignal(null), null);
  });
});

describe('helpers', () => {
  it('normalizeSide and fmtPrice', () => {
    assert.equal(normalizeSide('SHORT'), 'sell');
    assert.equal(normalizeSide('weird'), undefined);
    assert.equal(fmtPrice(62605.8), '62,605.8');
    assert.equal(fmtPrice(0.0123), '0.0123');
    assert.equal(fmtPrice(null), '—');
  });
});
