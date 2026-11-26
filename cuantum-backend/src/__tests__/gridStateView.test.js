import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGridStateView, pickGridVenue } from '../services/gridStateView.js';

const grid = {
  active: true, mode: 'long', base: 90000, baseTs: 1, atr: 800, atrFrac: 0.0089,
  tpFrac: 0.0089, slFrac: 0, laidBarTs: 1, lastBarTs: 2, recenters: 3, recentersDay: 4,
  recentersDayKey: '2026-11-26',
  levels: [
    { leg: 1, side: 'buy', price: 89200, tpPrice: 89993, slPrice: 0, status: 'pending' },
    { leg: 2, side: 'buy', price: 88400, tpPrice: 89189, slPrice: 0, status: 'filled' },
  ],
  openOrders: { '507f1f77bcf86cd799439011': { 1: 'ord-123' } }, // followerId — must not leak
};
const stateJson = { venues: { bitget: { grid }, binance: { gridPreview: grid } } };

test('prefers the live grid venue over preview', () => {
  assert.deepEqual(pickGridVenue(stateJson), { venue: 'bitget', kind: 'live' });
});

test('falls back to preview when no live grid', () => {
  const only = { venues: { binance: { gridPreview: grid } } };
  assert.deepEqual(pickGridVenue(only), { venue: 'binance', kind: 'preview' });
});

test('exposes ladder geometry, never follower ids', () => {
  const view = buildGridStateView({
    stateJson, strategyConfig: { atrMult: 1, gridLevels: 4, maxRecenters: 12, atrTf: '4h' },
    lastPrice: 90100, heartbeatAt: null,
  });
  assert.equal(view.venue, 'bitget');
  assert.equal(view.mode, 'live');
  assert.equal(view.base, 90000);
  assert.equal(view.levels.length, 2);
  assert.deepEqual(Object.keys(view.levels[0]).sort(),
    ['leg', 'price', 'side', 'slPrice', 'status', 'tpPrice']);
  assert.equal(view.openOrders, undefined);
  assert.ok(!JSON.stringify(view).includes('507f1f77bcf86cd799439011'));
  assert.equal(view.recentersDay, 4);
  assert.equal(view.maxRecenters, 12);
  assert.equal(view.atrTf, '4h');
  assert.equal(view.lastPrice, 90100);
});

test('null when strategy has no grid state yet', () => {
  assert.equal(buildGridStateView({ stateJson: {}, strategyConfig: {} }), null);
});