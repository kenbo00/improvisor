// Tests for room areas (src/lib/geometry.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roomFootprintAreaFt } from '@/lib/geometry';

test('a 10 x 12 cell room on half-foot cells is 30 sq ft', () => {
  assert.equal(roomFootprintAreaFt({ col: 0, row: 0, w: 10, h: 12 }, 0.5, 0.5), 30);
});

test('an L-shaped room counts only its own floor', () => {
  const polyPts = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]].map(([col, row]) => ({ col, row }));
  assert.equal(roomFootprintAreaFt({ polyPts }, 1, 1), 64);
});
