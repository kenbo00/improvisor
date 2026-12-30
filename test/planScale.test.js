// Tests for the plan's scale with an up-and-down stretch (src/lib/planUnderlay.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calibrateUnderlay, ftToPx, gridToFit } from '@/lib/planUnderlay';

const u = { xFt: 10, yFt: 20, ftPerPx: 0.1, yScale: 1.02, widthPx: 1000, heightPx: 500 };

test('a stretched sheet maps feet to picture pixels with its stretch', () => {
  const p = ftToPx(u, 10 + 5, 20 + 5.1);
  assert.ok(Math.abs(p.px - 50) < 1e-9 && Math.abs(p.py - 50) < 1e-9);
});

test('setting the scale across keeps the up-and-down stretch', () => {
  // A line across, 100 px long, said to be 12 ft.
  const a = { x: 10, y: 20 }, b = { x: 20, y: 20 };
  const c = calibrateUnderlay(u, a, b, 12);
  assert.equal(c.yScale, 1.02);
  assert.ok(Math.abs(c.ftPerPx - 0.12) < 1e-9);
  assert.ok(Math.abs(c.xFt - 10) < 1e-9 && Math.abs(c.yFt - 20) < 1e-9);
});

test('the canvas grows to the stretched sheet', () => {
  const g = gridToFit(u, 1, 1);
  assert.equal(g.rows, Math.ceil(20 + 500 * 0.1 * 1.02 + 2));
});
