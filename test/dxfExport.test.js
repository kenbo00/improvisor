// Tests for the DXF export (src/lib/dxfExport.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFloorDxf, dxfOrigin } from '@/lib/dxfExport';

// The LINE entities of a DXF file: [{ layer, x1, y1, x2, y2 }].
function lines(text) {
  const t = text.split('\r\n');
  const out = [];
  for (let i = 0; i < t.length - 1; i++) {
    if (t[i] !== '0' || t[i + 1] !== 'LINE') continue;
    const g = {};
    for (let j = i + 2; t[j] !== '0'; j += 2) g[t[j]] = t[j + 1];
    out.push({ layer: g[8], x1: +g[10], y1: +g[20], x2: +g[11], y2: +g[21] });
  }
  return out;
}
// The text strings of a DXF file (group code 1 of each TEXT entity).
function texts(text) {
  const t = text.split('\r\n');
  const out = [];
  for (let i = 0; i < t.length - 1; i++) {
    if (t[i] !== '0' || t[i + 1] !== 'TEXT') continue;
    for (let j = i + 2; t[j] !== '0'; j += 2) if (t[j] === '1') out.push(t[j + 1]);
  }
  return out;
}

const room = (id, col, row, w, h, extra = {}) => ({ id, col, row, w, h, floorId: 'f1', label: id, ...extra });

test('every wall of two rooms side by side, the shared one once', () => {
  const rooms = [room('A', 0, 0, 10, 10), room('B', 10, 0, 10, 10)];
  const { text, roomCount } = buildFloorDxf({ rooms, floorId: 'f1' });
  assert.equal(roomCount, 2);
  const walls = lines(text).filter((l) => l.layer === 'WALLS');
  assert.equal(walls.length, 7); // 4 + 4, less the shared wall
});

test('coordinates are positive, with the plan two feet in from 0,0', () => {
  const rooms = [room('A', 30, 40, 10, 5)];
  const { text } = buildFloorDxf({ rooms, floorId: 'f1', origin: dxfOrigin(rooms) });
  for (const l of lines(text)) for (const v of [l.x1, l.y1, l.x2, l.y2]) assert.ok(v >= 0, `negative coordinate ${v}`);
  const walls = lines(text).filter((l) => l.layer === 'WALLS');
  assert.equal(Math.min(...walls.flatMap((l) => [l.x1, l.x2])), 24);
  assert.equal(Math.min(...walls.flatMap((l) => [l.y1, l.y2])), 24);
  assert.equal(Math.max(...walls.flatMap((l) => [l.x1, l.x2])), 24 + 120); // 10 ft
});

test('two corner marks sit past the walls (Wrightsoft keeps the outer walls)', () => {
  const { text } = buildFloorDxf({ rooms: [room('A', 0, 0, 10, 10)], floorId: 'f1' });
  const frame = lines(text).filter((l) => l.layer === 'FRAME');
  const walls = lines(text).filter((l) => l.layer === 'WALLS');
  assert.equal(frame.length, 2);
  const maxWall = Math.max(...walls.flatMap((l) => [l.x2, l.x1]));
  assert.ok(Math.max(...frame.flatMap((l) => [l.x1, l.x2])) > maxWall);
});

test('room names only, no square footage', () => {
  const { text } = buildFloorDxf({ rooms: [room('Kitchen', 0, 0, 10, 10)], floorId: 'f1' });
  assert.deepEqual(texts(text), ['Kitchen']);
});

test('the boundary fills in outside walls no room covers', () => {
  // Room covers the left half; the boundary is the whole 20 x 10 house.
  const rooms = [room('A', 0, 0, 10, 10)];
  const boundary = [[{ col: 0, row: 0 }, { col: 20, row: 0 }, { col: 20, row: 10 }, { col: 0, row: 10 }]];
  const walls = lines(buildFloorDxf({ rooms, floorId: 'f1', boundary }).text).filter((l) => l.layer === 'WALLS');
  // Room: 4 walls. Boundary adds the top and bottom right halves and the right side.
  assert.equal(walls.length, 7);
});

test('a window gets a line on the WINDOWS layer and its size label', () => {
  const rooms = [room('A', 0, 0, 10, 10)];
  const openings = [{ id: 'w1', type: 'window', roomId: 'A', wallIdx: 0, t: 0.5, width: 36, height: 48 }];
  const { text } = buildFloorDxf({ rooms, openings, floorId: 'f1' });
  assert.ok(lines(text).some((l) => l.layer === 'WINDOWS'));
  assert.ok(texts(text).includes('3-0 x 4-0'));
});

test('text is plain ASCII on one line', () => {
  const { text } = buildFloorDxf({ rooms: [room('Bed\r\n1 ✓', 0, 0, 10, 10)], floorId: 'f1' });
  assert.deepEqual(texts(text), ['Bed 1']);
});

test('only the chosen floor is exported', () => {
  const rooms = [room('A', 0, 0, 10, 10), room('B', 0, 0, 10, 10, { floorId: 'f2' })];
  assert.equal(buildFloorDxf({ rooms, floorId: 'f2' }).roomCount, 1);
});

test('windows are blue with long end ticks', () => {
  const rooms = [room('A', 0, 0, 10, 10)];
  const openings = [{ id: 'w1', type: 'window', roomId: 'A', wallIdx: 0, t: 0.5, width: 36, height: 48 }];
  const { text } = buildFloorDxf({ rooms, openings, floorId: 'f1' });
  const wl = lines(text).filter((l) => l.layer === 'WINDOWS');
  assert.equal(wl.length, 3);
  // The two end ticks run 16" across the wall.
  const ticks = wl.filter((l) => Math.abs(Math.hypot(l.x2 - l.x1, l.y2 - l.y1) - 16) < 0.01);
  assert.equal(ticks.length, 2);
  assert.match(text, /LAYER\r\n2\r\nWINDOWS\r\n70\r\n0\r\n62\r\n5\r\n/);
});

test('doors get the same long end ticks as windows', () => {
  const rooms = [room('A', 0, 0, 10, 10)];
  const openings = [{ id: 'd1', type: 'door', doorType: 'single', roomId: 'A', wallIdx: 0, t: 0.5, width: 36, height: 80 }];
  const dl = lines(buildFloorDxf({ rooms, openings, floorId: 'f1' }).text).filter((l) => l.layer === 'DOORS');
  assert.equal(dl.filter((l) => Math.abs(Math.hypot(l.x2 - l.x1, l.y2 - l.y1) - 16) < 0.01).length, 2);
});
