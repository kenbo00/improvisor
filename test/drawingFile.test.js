// Tests for opening drawing files safely (parseDrawing in src/lib/drawingFile.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDrawing } from '@/lib/drawingFile';

// A drawing file's text around `drawing`.
const file = (drawing, extra = {}) => JSON.stringify({ _format: 'ccdraw', _version: 1, drawing, ...extra });
const room = { id: 'room-1', col: 0, row: 0, w: 10, h: 10, label: 'Kitchen', floorId: 'f1' };

test('a normal drawing opens', async () => {
  const r = await parseDrawing(file({ rooms: [room], floors: [{ id: 'f1', name: 'FIRST FLOOR' }] }));
  assert.equal(r.drawing.rooms.length, 1);
});

test('something that is not a drawing is refused', async () => {
  await assert.rejects(parseDrawing('not json'), /not an Improvisor drawing/);
  await assert.rejects(parseDrawing(JSON.stringify({ hello: 1 })), /not an Improvisor drawing/);
});

test('a file from a newer version asks for a reload', async () => {
  await assert.rejects(parseDrawing(file({ rooms: [] }, { _version: 99 })), /newer version/);
});

test('absurd geometry is refused before anything loads', async () => {
  await assert.rejects(parseDrawing(file({ rooms: [{ ...room, col: 1e9 }] })), /outside the supported limits/);
  await assert.rejects(parseDrawing(file({ rooms: [{ ...room, label: 'x'.repeat(5000) }] })), /outside the supported limits/);
  await assert.rejects(parseDrawing(file({ openings: [{ id: 'o', width: 'wide' }] })), /outside the supported limits/);
  await assert.rejects(parseDrawing(file({ rooms: Array(6000).fill(room) })), /outside the supported limits/);
});

test('only PNG, JPEG or WebP plan pictures are loaded back', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const svg = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
  const r = await parseDrawing(file({ rooms: [], underlays: { f1: { image: png }, f2: { image: svg } } }));
  assert.deepEqual(Object.keys(r.underlays), ['f1']);
  assert.equal(r.underlays.f1.blob.type, 'image/png');
});

test('a plan keeps its scale through save and open (so a new floor can copy it)', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const u = { image: png, name: 'set.pdf', page: 3, ptsPerPx: 0.5, ftPerPx: 0.036, xFt: 2, yFt: 3, calibrated: true };
  const r = await parseDrawing(file({ rooms: [], underlays: { f1: u } }));
  const { calibrated, ptsPerPx, ftPerPx, name } = r.underlays.f1;
  assert.deepEqual({ calibrated, ptsPerPx, ftPerPx, name }, { calibrated: true, ptsPerPx: 0.5, ftPerPx: 0.036, name: 'set.pdf' });
});
