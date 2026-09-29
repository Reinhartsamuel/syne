// test/handleEntryFill.tpEngine.test.js
// Covers the tp_ob / 3level_tp / 5level_tp delegation added to handleEntryFill
// (they used to fall through to a single flat 0.2% TP on the runner path), plus
// regression guards for per_entry, aggregated and unknown rules.
//
// node:test native runner, mocks only — no deps, no I/O.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { handleEntryFill } from '../src/services/handleEntryFill.js';

const queryMock = (resolveTo) =>
  mock.fn(() => ({ lean: mock.fn(async () => resolveTo) }));

function makeHarness(overrides = {}) {
  const calls = {
    engine: [],
    perEntry: [],
    immediateTp: [],
    noteFill: [],
    orderUpdate: [],
  };

  const deps = {
    _awaitFilled: mock.fn(async () => ({ status: 'closed', average: 77.86, filled: 10 })),
    _cancelPendingEntriesOfSide: mock.fn(async () => {}),
    _handlePerEntryTP: mock.fn(async (args) => { calls.perEntry.push(args); }),
    _placeImmediateReduceOnlyTpUnified: mock.fn(async (...args) => {
      calls.immediateTp.push(args);
      return { id: 'tp-legacy', price: 78.02 };
    }),
    _watchFillAndPlaceTp: mock.fn(async (args) => { calls.engine.push(args); }),
    _logTradeEvent: mock.fn(async () => {}),
    _noteFill: mock.fn((...args) => { calls.noteFill.push(args); }),
    _maybeAdjustTpAfterN: mock.fn(async () => null),
    _Order: {
      findOne: queryMock({ _id: 'entry-doc-1', venueOrderId: 'order-abc-123', symbol: 'SOL/USDT', side: 'buy' }),
      create: mock.fn(async (doc) => ({ _id: 'tp-doc-1', ...doc })),
      updateOne: mock.fn(async (...args) => { calls.orderUpdate.push(args); }),
    },
  };

  const ctx = {
    ex: { id: 'binanceusdm' },
    venue: 'binanceusdm',
    symbol: 'SOL/USDT',
    side: 'buy',
    orderId: 'order-abc-123',
    pre: { qtyRounded: 10, pxRounded: 78.0 },
    f: { _id: 'follower-1', hedgeMode: false, marginMode: 'cross', takeProfitPct: null },
    strategy: { _id: 'strategy-gtr', name: 'GTR Strategy', tp_rules: 'per_entry', config: {} },
    tp_rules: 'per_entry',
    credentials: { apiKey: 'k', apiSecret: 's', apiPass: 'p' },
    tpOffsetPct: 0.002,
    marginMode: 'cross',
    hedgeMode: false,
    logPfx: '[Test] ',
    ...deps,
    ...overrides,
  };

  return { ctx, deps, calls };
}

describe('handleEntryFill — TP engine delegation', () => {
  describe('tp_ob / 3level_tp / 5level_tp are delegated to watchFillAndPlaceTp', () => {
    const cases = [
      ['tp_ob', 'tp_ob'],
      ['3level_tp', '3level_tp'],
      ['3_level_tp', '3level_tp'],
      ['5level_tp', '5level_tp'],
      ['TP_OB', 'tp_ob'],
    ];

    for (const [input, expected] of cases) {
      it(`routes ${input} -> ${expected}`, async () => {
        const { ctx, deps, calls } = makeHarness({ tp_rules: input });
        await handleEntryFill(ctx);

        assert.equal(calls.engine.length, 1, 'engine called exactly once');
        assert.equal(calls.engine[0].tpRules, expected);
        assert.equal(deps._handlePerEntryTP.mock.calls.length, 0, 'per_entry must not run');
        assert.equal(
          deps._placeImmediateReduceOnlyTpUnified.mock.calls.length,
          0,
          'legacy flat TP must not run',
        );
      });
    }

    it('passes fill, credentials and follower/strategy identity through', async () => {
      const { ctx, calls } = makeHarness({ tp_rules: 'tp_ob', tpOffsetPct: 0.004 });
      await handleEntryFill(ctx);

      const arg = calls.engine[0];
      assert.equal(arg.venue, 'binanceusdm');
      assert.deepEqual(arg.credentials, { apiKey: 'k', apiSecret: 's', apiPass: 'p' });
      assert.equal(arg.symbol, 'SOL/USDT');
      assert.equal(arg.side, 'buy');
      assert.equal(arg.orderId, 'order-abc-123');
      assert.equal(arg.entryPrice, 77.86, 'uses the real fill price');
      assert.equal(arg.qty, 10, 'uses the real filled qty');
      assert.equal(arg.followerId, 'follower-1');
      assert.equal(arg.strategyId, 'strategy-gtr');
      assert.equal(arg.hedgeMode, false);
      assert.equal(arg.marginMode, 'cross');
      assert.equal(arg.tpOffsetPct, 0.004, 'strategy TP offset honoured');
    });

    it('defaults tpOffsetPct to 0.002 and slOffsetPct to null when absent', async () => {
      const { ctx, calls } = makeHarness({
        tp_rules: '3level_tp',
        tpOffsetPct: undefined,
        slOffsetPct: undefined,
      });
      await handleEntryFill(ctx);

      assert.equal(calls.engine[0].tpOffsetPct, 0.002);
      assert.equal(calls.engine[0].slOffsetPct, null);
    });

    it('ignores a zero/NaN tpOffsetPct and forwards a valid slOffsetPct', async () => {
      const { ctx, calls } = makeHarness({
        tp_rules: 'tp_ob',
        tpOffsetPct: 0,
        slOffsetPct: 0.01,
      });
      await handleEntryFill(ctx);

      assert.equal(calls.engine[0].tpOffsetPct, 0.002);
      assert.equal(calls.engine[0].slOffsetPct, 0.01);
    });

    it('cancels the opposite pending entry before delegating', async () => {
      const { ctx, deps } = makeHarness({ tp_rules: 'tp_ob' });
      await handleEntryFill(ctx);

      assert.equal(deps._cancelPendingEntriesOfSide.mock.calls.length, 1);
      assert.equal(deps._cancelPendingEntriesOfSide.mock.calls[0].arguments[2], 'sell');
    });

    it('does not delegate when the fill quantity is zero', async () => {
      const { ctx, calls, deps } = makeHarness({ tp_rules: 'tp_ob' });
      deps._awaitFilled.mock.mockImplementation(async () => ({
        status: 'closed',
        average: 77.86,
        filled: 0,
      }));

      await handleEntryFill(ctx);

      assert.equal(calls.engine.length, 0);
      assert.equal(deps._handlePerEntryTP.mock.calls.length, 0);
    });

    it('still marks the entry order filled when the engine throws (error isolation)', async () => {
      const { ctx, deps, calls } = makeHarness({ tp_rules: 'tp_ob' });
      deps._watchFillAndPlaceTp.mock.mockImplementation(async () => {
        throw new Error('exchange exploded');
      });

      await assert.doesNotReject(() => handleEntryFill(ctx));

      // Read the mock's own call records (arguments[]) rather than the harness
      // array, which stores the spread argument list.
      const markedFilled = deps._Order.updateOne.mock.calls.some(
        (c) => c.arguments[1]?.$set?.status === 'filled',
      );
      assert.ok(markedFilled, 'entry order must be marked filled even if TP failed');
      // The engine mock's implementation was overridden to throw, which also
      // replaces the harness recorder — so assert on the mock's call count.
      assert.equal(
        deps._watchFillAndPlaceTp.mock.calls.length,
        1,
        'engine was attempted before failing',
      );
    });

    it('logs instead of throwing when the engine dependency is missing', async () => {
      const { ctx, calls } = makeHarness({ tp_rules: 'tp_ob', _watchFillAndPlaceTp: undefined });

      await assert.doesNotReject(() => handleEntryFill(ctx));
      assert.equal(calls.engine.length, 0);
      assert.equal(calls.immediateTp.length, 0, 'must not silently fall back to a flat TP');
    });
  });

  describe('existing rules keep their old behaviour (regression guards)', () => {
    it('per_entry still uses handlePerEntryTP and never the engine', async () => {
      const { ctx, deps, calls } = makeHarness({ tp_rules: 'per_entry' });
      await handleEntryFill(ctx);

      assert.equal(deps._handlePerEntryTP.mock.calls.length, 1);
      assert.equal(calls.engine.length, 0);
      assert.equal(calls.immediateTp.length, 0);
    });

    it('aggregated is still downgraded to per_entry', async () => {
      const { ctx, deps, calls } = makeHarness({ tp_rules: 'aggregated' });
      await handleEntryFill(ctx);

      assert.equal(deps._handlePerEntryTP.mock.calls.length, 1);
      assert.equal(calls.engine.length, 0);
    });

    it('an unknown rule still uses the legacy flat reduce-only TP', async () => {
      const { ctx, deps, calls } = makeHarness({ tp_rules: 'other' });
      await handleEntryFill(ctx);

      assert.equal(calls.immediateTp.length, 1);
      assert.equal(calls.engine.length, 0, 'unknown rules must not be delegated');
      assert.equal(deps._handlePerEntryTP.mock.calls.length, 0);
    });

    it('undefined rule still uses the legacy flat reduce-only TP', async () => {
      const { ctx, deps, calls } = makeHarness({ tp_rules: undefined });
      await handleEntryFill(ctx);

      assert.equal(calls.immediateTp.length, 1);
      assert.equal(calls.engine.length, 0);
      assert.equal(deps._handlePerEntryTP.mock.calls.length, 0);
    });
  });
});