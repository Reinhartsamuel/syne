import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGridCfg, buildLevels } from '../sources/gridAtr.js';

test('long grid: N buy legs below base, spacing = atrMult × ATR/close', () => {
  const cfg = normalizeGridCfg({ gridMode: 'long', gridLevels: 3, atrMult: 2, tpAtrMult: 1, slAtrMult: 1 });
  const levels = buildLevels(cfg, 100000, 1000, 100000); // atrFrac = 1%
  assert.equal(levels.length, 3);
  assert.equal(levels[0].price, 98000);            // 2×1% below base
  assert.equal(levels[0].tpPrice, 98000 * 1.01);   // +1×ATR
  assert.equal(levels[0].slPrice, 98000 * 0.99);   // −1×ATR
});

test('neutral grid lays both sides, capped at 16 legs', () => {
  const cfg = normalizeGridCfg({ gridMode: 'neutral', gridLevels: 8 });
  assert.equal(buildLevels(cfg, 100000, 1000, 100000).length, 16);
});