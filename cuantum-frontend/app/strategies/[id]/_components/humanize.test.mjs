import { test } from 'node:test';
import assert from 'node:assert/strict';
import { humanizeSignal } from './humanize.mjs';

test('heartbeat row explains dry-run liveness', () => {
  const s = humanizeSignal({ type: 'signal', meta: { heartbeat: true } });
  assert.match(s, /engine is running/i);
  assert.match(s, /no orders/i);
});

test('lay row explains levels, base and spacing', () => {
  const s = humanizeSignal({
    type: 'lay', side: 'buy', price: 90000,
    meta: { levels: 4, atrFrac: 0.009 },
  });
  assert.match(s, /4 limit orders/i);
  assert.match(s, /90,000/);
  assert.match(s, /0\.90%/);
});

test('recenter row translates the reason', () => {
  const s = humanizeSignal({ type: 'recenter', price: 91000, meta: { reason: 'deviation' } });
  assert.match(s, /moved too far/i);
});

test('close row says grid is flat', () => {
  assert.match(humanizeSignal({ type: 'close', meta: {} }), /flat/i);
});

test('unknown type falls back to raw detail', () => {
  assert.equal(humanizeSignal({ type: 'whatever', detail: 'raw text' }), 'raw text');
  assert.equal(humanizeSignal(null), '');
});