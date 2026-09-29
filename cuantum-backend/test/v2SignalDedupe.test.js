// test/v2SignalDedupe.test.js
// Unit tests for the legacy V2 per-bar signal dedupe (node:test, no deps).
//
// Background: cuanterusV2.js recomputes its cross on every runner tick, so the same
// signal used to be routed every ~5s until the candle rolled. Observed live on a 4H
// strategy: checked=173107, triggered=12874.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeV2DedupeState,
  filterTriggersPerBar,
} from '../src/services/v2SignalDedupe.js';

const BAR_A = 1759140000000;
const BAR_B = BAR_A + 5 * 60 * 1000;

const buyTrigger = (ts = BAR_A) => ({ side: 'buy', limitPrice: 100, ts });
const sellTrigger = (ts = BAR_A) => ({ side: 'sell', limitPrice: 101, ts });

describe('v2SignalDedupe', () => {
  describe('normalizeV2DedupeState', () => {
    it('returns zeroed state for undefined/null/garbage', () => {
      for (const input of [undefined, null, 0, 'nonsense', [], 42]) {
        assert.deepEqual(normalizeV2DedupeState(input), { buyBarTs: 0, sellBarTs: 0 });
      }
    });

    it('keeps valid positive timestamps', () => {
      assert.deepEqual(
        normalizeV2DedupeState({ buyBarTs: BAR_A, sellBarTs: BAR_B }),
        { buyBarTs: BAR_A, sellBarTs: BAR_B },
      );
    });

    it('coerces numeric strings and rejects non-positive values', () => {
      assert.deepEqual(
        normalizeV2DedupeState({ buyBarTs: String(BAR_A), sellBarTs: -5 }),
        { buyBarTs: BAR_A, sellBarTs: 0 },
      );
    });
  });

  describe('filterTriggersPerBar', () => {
    it('passes the first trigger of a bar through and records the bar', () => {
      const res = filterTriggersPerBar({
        triggers: [buyTrigger()],
        barTs: BAR_A,
        state: undefined,
      });

      assert.equal(res.triggers.length, 1);
      assert.deepEqual(res.skipped, []);
      assert.equal(res.state.buyBarTs, BAR_A);
    });

    it('skips a repeat of the same (bar, side) — the core bug being fixed', () => {
      const first = filterTriggersPerBar({
        triggers: [buyTrigger()],
        barTs: BAR_A,
        state: undefined,
      });

      // Simulate the immediately following runner ticks within the same bar.
      const second = filterTriggersPerBar({
        triggers: [buyTrigger()],
        barTs: BAR_A,
        state: first.state,
      });
      const third = filterTriggersPerBar({
        triggers: [buyTrigger()],
        barTs: BAR_A,
        state: second.state,
      });

      assert.equal(first.triggers.length, 1, 'first tick routes');
      assert.equal(second.triggers.length, 0, 'second tick suppressed');
      assert.equal(third.triggers.length, 0, 'third tick suppressed');
      assert.equal(second.skipped.length, 1);
      assert.equal(second.skipped[0].side, 'buy');
    });

    it('routes again once the bar rolls over', () => {
      const first = filterTriggersPerBar({
        triggers: [buyTrigger()],
        barTs: BAR_A,
        state: undefined,
      });
      const nextBar = filterTriggersPerBar({
        triggers: [buyTrigger(BAR_B)],
        barTs: BAR_B,
        state: first.state,
      });

      assert.equal(nextBar.triggers.length, 1, 'new bar fires again');
      assert.equal(nextBar.state.buyBarTs, BAR_B);
    });

    it('does not let the buy side block the sell side on the same bar', () => {
      const res = filterTriggersPerBar({
        triggers: [buyTrigger(), sellTrigger()],
        barTs: BAR_A,
        state: undefined,
      });

      assert.equal(res.triggers.length, 2);
      assert.equal(res.state.buyBarTs, BAR_A);
      assert.equal(res.state.sellBarTs, BAR_A);
    });

    it('suppresses only the side that already fired', () => {
      // buy fired on this bar; now a sell cross shows up on the same bar.
      const res = filterTriggersPerBar({
        triggers: [buyTrigger(), sellTrigger()],
        barTs: BAR_A,
        state: { buyBarTs: BAR_A, sellBarTs: 0 },
      });

      assert.deepEqual(res.triggers.map((t) => t.side), ['sell']);
      assert.equal(res.skipped.length, 1);
      assert.equal(res.skipped[0].side, 'buy');
    });

    it('fails open when barTs is missing or invalid (never drops signals blindly)', () => {
      for (const barTs of [undefined, null, 0, -1, 'x', NaN]) {
        const res = filterTriggersPerBar({
          triggers: [buyTrigger(), sellTrigger()],
          barTs,
          state: { buyBarTs: BAR_A, sellBarTs: BAR_A },
        });
        assert.equal(res.triggers.length, 2, `barTs=${String(barTs)} must pass through`);
        assert.deepEqual(res.skipped, []);
      }
    });

    it('passes through triggers with an unknown/missing side', () => {
      const res = filterTriggersPerBar({
        triggers: [{ limitPrice: 1 }, { side: 'close' }],
        barTs: BAR_A,
        state: { buyBarTs: BAR_A, sellBarTs: BAR_A },
      });

      assert.equal(res.triggers.length, 2);
    });

    it('does not mutate the state object handed in', () => {
      const state = { buyBarTs: 0, sellBarTs: 0 };
      const res = filterTriggersPerBar({ triggers: [buyTrigger()], barTs: BAR_A, state });

      assert.equal(state.buyBarTs, 0, 'input state untouched');
      assert.equal(res.state.buyBarTs, BAR_A);
      assert.notEqual(res.state, state, 'returns a new object');
    });

    it('handles a non-array triggers argument without throwing', () => {
      for (const triggers of [undefined, null, 'nope', 7]) {
        const res = filterTriggersPerBar({ triggers, barTs: BAR_A, state: {} });
        assert.deepEqual(res.triggers, []);
      }
    });

    it('is idempotent for a repeated identical batch', () => {
      const state = { buyBarTs: 0, sellBarTs: 0 };
      const a = filterTriggersPerBar({ triggers: [buyTrigger(), sellTrigger()], barTs: BAR_A, state });
      const b = filterTriggersPerBar({
        triggers: [buyTrigger(), sellTrigger()],
        barTs: BAR_A,
        state: a.state,
      });

      assert.equal(a.triggers.length, 2);
      assert.equal(b.triggers.length, 0);
      assert.deepEqual(b.state, a.state);
    });
  });
});