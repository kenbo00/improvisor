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

import { mergeThinRectangles } from '../src/lib/polygonOps.js';
const R = (c0, r0, c1, r1, name = '') => ({ name, pts: P([c0, r0], [c1, r0], [c1, r1], [c0, r1]) });

test('two thin strips along a room fold into it', () => {
  // A kitchen 0-26 wide, 0-20 deep; under it a counter strip and a floor strip, 3 deep.
  const out = mergeThinRectangles([R(0, 0, 26, 20, 'Kitchen'), R(0, 20, 10, 23), R(10, 20, 26, 23)], { col: 4, row: 4 }, (a, b) => ({ ...a, name: a.name || b.name }));
  assert.equal(out.length, 1);
  assert.equal(out[0].name, 'Kitchen');
  assert.equal(polygonArea(out[0].pts), 26 * 23);
});

test('rooms that are not thin, or do not line up, stay apart', () => {
  const two = mergeThinRectangles([R(0, 0, 12, 12), R(12, 0, 24, 12)], { col: 4, row: 4 });
  assert.equal(two.length, 2);
  const off = mergeThinRectangles([R(0, 0, 12, 12), R(0, 12, 8, 14)], { col: 4, row: 4 });
  assert.equal(off.length, 2);
});

test('strips with a wall between them stay apart', () => {
  // Two 3-deep strips, 0.4 apart (a wall), lined up end to end.
  const out = mergeThinRectangles([R(0, 0, 6, 3), R(6.4, 0, 12, 3)], { col: 4, row: 4 }, (a) => a, { col: 0.5, row: 0.5 }, { col: 0.2, row: 0.2 });
  assert.equal(out.length, 2);
});
