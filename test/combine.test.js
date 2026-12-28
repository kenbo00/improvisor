// Tests for Combine (joinTouching / wallsTouch in src/lib/polygonOps.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinTouching, wallsTouch, polygonArea } from '@/lib/polygonOps';

const P = (pts) => pts.map(([col, row]) => ({ col, row }));
const rect = (c, r, w, h) => P([[c, r], [c + w, r], [c + w, r + h], [c, r + h]]);

test('two rooms side by side join into one rectangle', () => {
  const out = joinTouching([rect(0, 0, 10, 10), rect(10, 0, 5, 10)]);
  assert.equal(out.length, 4);
  assert.equal(polygonArea(out), 150);
});

test('rooms sharing only part of a wall join into an L', () => {
  const out = joinTouching([rect(0, 0, 10, 10), rect(10, 0, 5, 4)]);
  assert.equal(out.length, 6);
  assert.equal(polygonArea(out), 120);
});

test('an L-shaped Auto Room room joins the room in its corner', () => {
  const L = P([[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]]);
  const out = joinTouching([L, rect(4, 4, 6, 6)]);
  assert.equal(out.length, 4);
  assert.equal(polygonArea(out), 100);
});

test('three rooms in a row join', () => {
  const out = joinTouching([rect(0, 0, 4, 4), rect(4, 0, 4, 4), rect(8, 0, 4, 4)]);
  assert.equal(polygonArea(out), 48);
  assert.equal(out.length, 4);
});

test('fractional coordinates (as plans give) still match', () => {
  const out = joinTouching([rect(25.375, 51.666666666666664, 21.625, 26.395833333333336), rect(47, 51.666666666666664, 24, 26.395833333333336)]);
  assert.equal(out.length, 4);
});

test('rooms that do not touch, overlap, or meet only at a corner are refused', () => {
  assert.equal(joinTouching([rect(0, 0, 4, 4), rect(5, 0, 4, 4)]), null); // gap
  assert.equal(joinTouching([rect(0, 0, 4, 4), rect(2, 0, 4, 4)]), null); // overlap
  assert.equal(joinTouching([rect(0, 0, 4, 4), rect(4, 4, 4, 4)]), null); // corner only
});

test('rooms ringing a courtyard (a hole) are refused', () => {
  const ring = [rect(0, 0, 9, 3), rect(0, 3, 3, 3), rect(6, 3, 3, 3), rect(0, 6, 9, 3)];
  assert.equal(joinTouching(ring), null);
});

test('wallsTouch: a shared stretch counts, a shared corner does not', () => {
  assert.equal(wallsTouch(rect(0, 0, 4, 4), rect(4, 1, 4, 2)), true);
  assert.equal(wallsTouch(rect(0, 0, 4, 4), rect(4, 4, 4, 4)), false);
  assert.equal(wallsTouch(rect(0, 0, 4, 4), rect(5, 0, 4, 4)), false);
});
