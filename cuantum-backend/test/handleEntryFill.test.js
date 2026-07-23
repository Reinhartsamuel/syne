// test/handleEntryFill.test.js
// Comprehensive tests for the detached fill handler.
// Uses Node v24 native test runner with mock.fn for full isolation.
// No external npm packages required — 100% self-contained.

import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { handleEntryFill } from '../src/services/handleEntryFill.js';

// Helper: emulates Mongoose Query chain (findOne({...}).lean())
// Mongoose returns a Query object with a .lean() method that returns a Promise.
const queryMock = (resolveTo) =>
  mock.fn(() => ({ lean: mock.fn(async () => resolveTo) }));

const queryReject = (err) =>
  mock.fn(() => ({ lean: mock.fn(async () => { throw err; }) }));

const makeCtx = (overrides = {}) => ({
  ex: { id: 'binanceusdm' },
  venue: 'binanceusdm',
  symbol: 'SOL/USDT',
  side: 'buy',
  orderId: 'order-abc-123',
  pre: { qtyRounded: 10, pxRounded: 78.00 },
  f: {
    _id: 'follower-1',
    hedgeMode: false,
    marginMode: 'cross',
    takeProfitPct: null,
  },
  strategy: {
    _id: 'strategy-gtr',
    name: 'GTR Strategy',
    tp_rules: 'per_entry',
    config: {},
  },
  tp_rules: 'per_entry',
  marginMode: 'cross',
  hedgeMode: false,
  logPfx: '[Test] ',
  ...overrides,
});

// ---------------------------------------------------------------------------
describe('handleEntryFill', () => {

  // --- Happy path: per_entry TP ---

  describe('fill → TP (per_entry)', () => {
    /** @type {{ _awaitFilled, _cancelPendingEntriesOfSide, _Order, _handlePerEntryTP, tpPlacedWith }} */
    let state;

    beforeEach(async () => {
      const _awaitFilled = mock.fn(async () => ({
        status: 'closed', average: 77.86, filled: 10, price: 77.86,
      }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      let tpPlacedWith = null;
      const _handlePerEntryTP = mock.fn(async (args) => { tpPlacedWith = args; });
      const _Order = {
        findOne: queryMock({ _id: 'entry-doc-1', venueOrderId: 'order-abc-123', symbol: 'SOL/USDT', side: 'buy' }),
        create: mock.fn(async (doc) => ({ _id: 'tp-doc-1', ...doc })),
        updateOne: mock.fn(async () => {}),
      };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => true);

      await handleEntryFill(makeCtx({
        _awaitFilled, _cancelPendingEntriesOfSide, _Order,
        _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified,
        _logTradeEvent, _noteFill, _maybeAdjustTpAfterN,
      }));

      state = { _awaitFilled, _cancelPendingEntriesOfSide, _Order, _handlePerEntryTP, tpPlacedWith };
    });

    it('calls awaitFilled with correct arguments', () => {
      const calls = state._awaitFilled.mock.calls;
      assert.equal(calls.length, 1);
      const [_ex, sym, oid, opts] = calls[0].arguments;
      assert.equal(sym, 'SOL/USDT');
      assert.equal(oid, 'order-abc-123');
      assert.equal(opts.timeoutMs, 90_000);
      assert.equal(opts.pollMs, 1500);
    });

    it('cancels the opposite (sell) side after fill', () => {
      const calls = state._cancelPendingEntriesOfSide.mock.calls;
      assert.equal(calls.length, 1);
      assert.equal(calls[0].arguments[2], 'sell'); // opposite of 'buy'
    });

    it('passes correct filled price/qty to the entry doc', () => {
      assert.ok(state.tpPlacedWith);
      assert.equal(state.tpPlacedWith.entry.avgFillPrice, 77.86);
      assert.equal(state.tpPlacedWith.entry.filledQty, 10);
      assert.equal(state.tpPlacedWith.entry.side, 'buy');
    });

    it('calls handlePerEntryTP with tpOffsetPct=0.002', () => {
      assert.equal(state.tpPlacedWith.tpOffsetPct, 0.002);
    });

    it('marks the entry order as filled in DB', () => {
      const fillUpdates = state._Order.updateOne.mock.calls.filter(
        c => c.arguments[1]?.$set?.status === 'filled'
      );
      assert.ok(fillUpdates.length > 0, 'status=filled was not persisted');
      assert.equal(fillUpdates[0].arguments[1].$set.status, 'filled');
    });
  });

  // --- Aggregated TP path ---

  describe('fill → aggregated TP', () => {
    it('places reduce-only TP and calls noteFill + maybeAdjustTpAfterN', async () => {
      let noteFillCalled = false, adjustCalled = false;
      let tpPlacedArgs = null;

      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 77.86, filled: 10 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => {});
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async (...args) => {
        tpPlacedArgs = args;
        return { id: 'tp-order-99', price: 78.02 };
      });
      const _Order = {
        findOne: queryMock(null),
        create: mock.fn(async (doc) => ({ _id: 'tp-doc-1', ...doc })),
        updateOne: mock.fn(async () => {}),
      };
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => { noteFillCalled = true; });
      const _maybeAdjustTpAfterN = mock.fn(async () => { adjustCalled = true; return true; });

      await handleEntryFill(makeCtx({
        tp_rules: 'custom_tp',
        side: 'sell',
        _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP,
        _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN,
      }));

      assert.ok(tpPlacedArgs, 'TP was not placed');
      assert.equal(tpPlacedArgs[3], 'sell');
      assert.ok(noteFillCalled, 'noteFill should be called');
      assert.ok(adjustCalled, 'maybeAdjustTpAfterN should be called');
    });
  });

  // --- Error isolation ---

  describe('error isolation', () => {
    it('does not throw when awaitFilled times out', async () => {
      const _awaitFilled = mock.fn(async () => { throw new Error('not filled'); });
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => {});
      const _Order = { findOne: mock.fn(), create: mock.fn(), updateOne: mock.fn() };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      await assert.doesNotReject(() =>
        handleEntryFill(makeCtx({ _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN }))
      );
      assert.equal(_cancelPendingEntriesOfSide.mock.callCount(), 0);
      assert.equal(_handlePerEntryTP.mock.callCount(), 0);
    });

    it('does not throw when cancel throws (fill preceded but cancel fails)', async () => {
      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 77.86, filled: 10 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => { throw new Error('Network error'); });
      const _handlePerEntryTP = mock.fn(async () => {});
      const _Order = { findOne: mock.fn(), create: mock.fn(), updateOne: mock.fn() };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      // Cancel failure propagates through the outer catch — function should not throw
      await assert.doesNotReject(() =>
        handleEntryFill(makeCtx({ _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN }))
      );
    });

    it('does not throw when handlePerEntryTP fails', async () => {
      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 77.86, filled: 10 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => { throw new Error('TP failed'); });
      const _Order = {
        findOne: queryMock({ _id: 'e1', venueOrderId: 'order-abc-123', symbol: 'SOL', side: 'buy' }),
        create: mock.fn(async () => ({ _id: 'x' })),
        updateOne: mock.fn(async () => {}),
      };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      await assert.doesNotReject(() =>
        handleEntryFill(makeCtx({ _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN }))
      );
      // Order should still be marked filled
      const fillUpdates = _Order.updateOne.mock.calls.filter(c => c.arguments[1]?.$set?.status === 'filled');
      assert.ok(fillUpdates.length > 0);
    });

    it('survives complete DB outage (all Order ops throw)', async () => {
      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 77.86, filled: 10 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => {});
      const dbError = new Error('MongoNetworkError');
      const _Order = {
        findOne: queryReject(dbError),
        create: mock.fn(() => Promise.reject(dbError)),
        updateOne: mock.fn(() => Promise.reject(dbError)),
      };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      await assert.doesNotReject(async () => {
        await handleEntryFill(makeCtx({
          _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP,
          _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN,
        }));
      });

      // let any lingering promise rejections flush
      await new Promise(r => setImmediate(r));
    });
  });

  // --- Concurrency ---

  describe('concurrency', () => {
    it('multiple calls run concurrently without cross-contamination', async () => {
      const tracker = [];
      const _awaitFilled = mock.fn(async (_ex, _sym, orderId) => {
        const delay = orderId === 'order-fast' ? 5 : orderId === 'order-slow' ? 50 : 20;
        await new Promise(r => setTimeout(r, delay));
        tracker.push(orderId);
        return { status: 'closed', average: 78, filled: 5 };
      });
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => {});
      const _Order = {
        findOne: queryMock({ _id: 'ex', symbol: 'SOL/USDT', side: 'buy' }),
        create: mock.fn(async () => ({ _id: 'tp-x' })),
        updateOne: mock.fn(async () => {}),
      };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      const deps = { _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN };

      await Promise.all([
        handleEntryFill(makeCtx({ ...deps, orderId: 'order-fast' })),
        handleEntryFill(makeCtx({ ...deps, orderId: 'order-slow' })),
        handleEntryFill(makeCtx({ ...deps, orderId: 'order-mid' })),
      ]);

      assert.equal(tracker[0], 'order-fast');
      assert.equal(tracker[2], 'order-slow');
      assert.equal(tracker.length, 3);
      assert.equal(_cancelPendingEntriesOfSide.mock.callCount(), 3);
    });
  });

  // --- Edge cases ---

  describe('edge cases', () => {
    it('uses default qty/price when filled.average is missing', async () => {
      let tpPlacedWith = null;
      const _awaitFilled = mock.fn(async () => ({ status: 'closed' }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async (args) => { tpPlacedWith = args; });
      const _Order = {
        findOne: queryMock({ _id: 'ex', symbol: 'SOL/USDT', side: 'buy' }),
        create: mock.fn(async () => ({ _id: 'x' })),
        updateOne: mock.fn(async () => {}),
      };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      await handleEntryFill(makeCtx({
        pre: { qtyRounded: 12, pxRounded: 77.5 },
        _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN,
      }));

      assert.equal(tpPlacedWith.entry.avgFillPrice, 77.5);
      assert.equal(tpPlacedWith.entry.filledQty, 12);
    });

    it('skips TP when filled qty is 0', async () => {
      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 78, filled: 0 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => {});
      const _Order = { findOne: mock.fn(), create: mock.fn(), updateOne: mock.fn(async () => {}) };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      await handleEntryFill(makeCtx({ _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN }));

      assert.equal(_handlePerEntryTP.mock.callCount(), 0, 'TP should not be attempted');
      const fillUpdates = _Order.updateOne.mock.calls.filter(c => c.arguments[1]?.$set?.status === 'filled');
      assert.ok(fillUpdates.length > 0);
    });

    it('builds fallback entryDoc when DB query returns null', async () => {
      let tpPlacedWith = null;
      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 77.86, filled: 10 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async (args) => { tpPlacedWith = args; });
      const _Order = {
        findOne: queryMock(null),
        create: mock.fn(async () => ({ _id: 'x' })),
        updateOne: mock.fn(async () => {}),
      };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      await handleEntryFill(makeCtx({ _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN }));

      assert.ok(tpPlacedWith);
      assert.equal(tpPlacedWith.entry.symbol, 'SOL/USDT');
      assert.equal(tpPlacedWith.entry.venueOrderId, 'order-abc-123');
      assert.equal(tpPlacedWith.entry._id, null);
    });

    it('uses follower takeProfitPct when set', async () => {
      let tpArgs = null;
      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 100, filled: 5 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => {});
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async (...args) => {
        tpArgs = args;
        return { id: 'tp-1', price: 100.5 };
      });
      const _Order = {
        findOne: queryMock(null),
        create: mock.fn(async (doc) => ({ _id: 'tp-1', ...doc })),
        updateOne: mock.fn(async () => {}),
      };
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      await handleEntryFill(makeCtx({
        tp_rules: 'other',
        f: { _id: 'f1', hedgeMode: false, marginMode: 'cross', takeProfitPct: 0.5 },
        _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN,
      }));

      assert.equal(tpArgs[6], 0.005);
    });

    it('correctly derives posKey: LONG for hedge-buy, BOTH for non-hedge', async () => {
      let noteFillArgs = [];
      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 100, filled: 5 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => {});
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => ({ id: 'tp-1', price: 100.2 }));
      const _Order = {
        findOne: queryMock(null),
        create: mock.fn(async (doc) => ({ _id: 'tp-1', ...doc })),
        updateOne: mock.fn(async () => {}),
      };
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn((...args) => { noteFillArgs = args; });
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      const deps = { _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN };

      await handleEntryFill(makeCtx({ ...deps, tp_rules: 'other', side: 'buy', f: { _id: 'f1', hedgeMode: true, marginMode: 'cross', takeProfitPct: null } }));
      assert.equal(noteFillArgs[3], 'LONG');

      await handleEntryFill(makeCtx({ ...deps, tp_rules: 'other', side: 'sell', f: { _id: 'f1', hedgeMode: false, marginMode: 'cross', takeProfitPct: null }, orderId: 'order-2' }));
      assert.equal(noteFillArgs[3], 'BOTH');
    });
  });

  // --- Non-blocking (performance) ---

  describe('fire-and-forget non-blocking', () => {
    it('resolves in < 100ms with mocked deps (no real I/O)', async () => {
      const _awaitFilled = mock.fn(async () => ({ status: 'closed', average: 77.86, filled: 10 }));
      const _cancelPendingEntriesOfSide = mock.fn(async () => {});
      const _handlePerEntryTP = mock.fn(async () => {});
      const _Order = {
        findOne: queryMock({ _id: 'ex', symbol: 'SOL/USDT', side: 'buy' }),
        create: mock.fn(async () => ({ _id: 'x' })),
        updateOne: mock.fn(async () => {}),
      };
      const _placeImmediateReduceOnlyTpUnified = mock.fn(async () => null);
      const _logTradeEvent = mock.fn(async () => {});
      const _noteFill = mock.fn(() => {});
      const _maybeAdjustTpAfterN = mock.fn(async () => null);

      const start = performance.now();
      await handleEntryFill(makeCtx({ _awaitFilled, _cancelPendingEntriesOfSide, _handlePerEntryTP, _placeImmediateReduceOnlyTpUnified, _Order, _logTradeEvent, _noteFill, _maybeAdjustTpAfterN }));
      const elapsed = performance.now() - start;

      assert.ok(elapsed < 100, `Expected <100ms, got ${elapsed.toFixed(1)}ms — fill handler too slow even with mocks`);
    });
  });

});
