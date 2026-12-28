// Tests for Auto Stairs' straight-run trim (stairRun in src/lib/drawingHelpers.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stairRun } from '@/lib/drawingHelpers';

const P = (pts) => pts.map(([col, row]) => ({ col, row }));

test('a fill that spilled through the doorway keeps just the stair run', () => {
  // Stairs 310–480 x 167–615, plus a piece of hall 190–480 x 55–167 above.
  const L = P([[190, 55], [480, 55], [480, 615], [310, 615], [310, 167], [190, 167]]);
  assert.deepEqual(stairRun(L, { col: 390, row: 300 }), P([[310, 167], [480, 167], [480, 615], [310, 615]]));
});

test('a plain rectangle comes back unchanged', () => {
  const R = P([[0, 0], [10, 0], [10, 5], [0, 5]]);
  assert.deepEqual(stairRun(R, { col: 3, row: 3 }), R);
});

test('a spill to the side at the bottom is cut off too', () => {
  const T = P([[0, 0], [4, 0], [4, 10], [9, 10], [9, 13], [0, 13]]);
  assert.deepEqual(stairRun(T, { col: 2, row: 4 }), P([[0, 0], [4, 0], [4, 10], [0, 10]]));
});

test('an outline with an angled wall is left alone', () => {
  const A = P([[0, 0], [10, 0], [12, 5], [0, 5], [0, 3]]);
  assert.deepEqual(stairRun(A, { col: 3, row: 3 }), A);
});
