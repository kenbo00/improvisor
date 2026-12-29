import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePieces, polygonArea } from '../src/lib/polygonOps.js';

const P = (...a) => a.map(([col, row]) => ({ col, row }));

test('a rectangle stays one piece', () => {
  const r = rectanglePieces(P([0, 0], [10, 0], [10, 6], [0, 6]));
  assert.equal(r.length, 1);
  assert.equal(polygonArea(r[0]), 60);
});

test('an L splits into two rectangles covering it, biggest first', () => {
  const L = P([0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]);
  const r = rectanglePieces(L);
  assert.equal(r.length, 2);
  assert.equal(r.reduce((s, q) => s + polygonArea(q), 0), polygonArea(L));
  assert.ok(polygonArea(r[0]) >= polygonArea(r[1]));
});

test('a T splits into three or fewer and pieces under minArea drop', () => {
  const T = P([0, 0], [12, 0], [12, 3], [7, 3], [7, 10], [5, 10], [5, 3], [0, 3]);
  const r = rectanglePieces(T);
  assert.ok(r.length <= 3);
  assert.equal(r.reduce((s, q) => s + polygonArea(q), 0), polygonArea(T));
  const big = rectanglePieces(T, 20);
  assert.ok(big.every((q) => polygonArea(q) >= 20));
});
