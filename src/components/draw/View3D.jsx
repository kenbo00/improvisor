import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, RotateCcw, Square, Layers } from 'lucide-react';
import { isVaulted } from '@/lib/geometry';
import SimpleModal from '@/components/draw/SimpleModal';
import { getOutlinePoints } from '@/components/draw/unionOutline';

/**
 * 3D view of one floor (or one room on it): each room's outline raised to its
 * ceiling height, with its windows and doors cut in, roof off. Drag to turn
 * it, Shift+drag (or right-drag) to slide it, wheel to zoom.
 *
 * Drawn on a canvas, nearest surfaces last (no 3D library needed for a floor
 * of rooms).
 *
 * rooms: every room; openings: every window and door; floors; cellWidthFt /
 * cellHeightFt: feet per grid cell; floorId / roomId: what to show first;
 * ceilingFrames: each room's ceiling (flat, or peaked / sloped / raised flat),
 * drawn see-through so the rooms still show (the Ceilings button hides them).
 */
// Roof color of a vaulted ceiling (Room Properties): dark, light or white.
const ROOF_TINT = { A: '#64748b', B: '#d6c7a1', C: '#f8fafc' };

const ROOM_COLORS = ['#93c5fd', '#86efac', '#fcd34d', '#f9a8d4', '#a5b4fc', '#5eead4', '#fdba74', '#c4b5fd', '#bef264', '#fda4af'];

// A room's corners in grid cells, in wall order.
const roomCorners = (r) => {
  if (r.polyPts?.length >= 3) return r.polyPts;
  if (r.parts?.length > 1) { const o = getOutlinePoints(r); return o?.length >= 3 ? o : null; }
  return [{ col: r.col, row: r.row }, { col: r.col + r.w, row: r.row }, { col: r.col + r.w, row: r.row + r.h }, { col: r.col, row: r.row + r.h }];
};

function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const f = (c) => Math.max(0, Math.min(255, Math.round(c * k)));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

export default function View3D({ open, onClose, rooms = [], openings = [], floors = [], cellWidthFt = 1, cellHeightFt = 1, floorId: floorIn, roomId: roomIn, defaultCeiling = 8, ceilingFrames = {} }) {
  const [showCeilings, setShowCeilings] = useState(true);
  const canvasRef = useRef(null);
  const wrapRef = useRef(null);
  const [floorId, setFloorId] = useState(floorIn);
  const [roomId, setRoomId] = useState(roomIn || null);
  const [view, setView] = useState({ yaw: -35, pitch: 35, zoom: 1, panX: 0, panY: 0 });
  const [size, setSize] = useState({ w: 800, h: 500 });
  useEffect(() => { if (open) { setFloorId(floorIn); setRoomId(roomIn || null); setView({ yaw: -35, pitch: 35, zoom: 1, panX: 0, panY: 0 }); } }, [open, floorIn, roomIn]);

  const floorRooms = useMemo(() => rooms.filter((r) => r.floorId === floorId && !r.openToBelow), [rooms, floorId]);
  const shown = useMemo(() => (roomId ? floorRooms.filter((r) => r.id === roomId) : floorRooms), [floorRooms, roomId]);

  // The model: floors, walls (with their openings) and labels, in feet.
  const model = useMemo(() => {
    const out = { floors: [], walls: [], labels: [], ceilings: [], min: [Infinity, Infinity], max: [-Infinity, -Infinity], top: 0 };
    shown.forEach((r, ri) => {
      const pts = roomCorners(r);
      if (!pts) return;
      const H = Number(r.ceilingHeight) > 0 ? Number(r.ceilingHeight) : (Number(floors.find((f) => f.id === r.floorId)?.defaults?.ceilingHeight) || defaultCeiling);
      const P = pts.map((p) => [p.col * cellWidthFt, p.row * cellHeightFt]);
      const color = ROOM_COLORS[ri % ROOM_COLORS.length];
      out.top = Math.max(out.top, H);
      P.forEach(([x, y]) => { out.min = [Math.min(out.min[0], x), Math.min(out.min[1], y)]; out.max = [Math.max(out.max[0], x), Math.max(out.max[1], y)]; });
      out.floors.push({ P, color });
      const cx = P.reduce((a, p) => a + p[0], 0) / P.length, cy = P.reduce((a, p) => a + p[1], 0) / P.length;
      // The ceiling: flat at the wall top, or a vaulted shape over the room's box
      // (ridge or high side along the long side unless turned).
      const cf = ceilingFrames[r.id];
      const vshape = isVaulted(cf) ? (['peaked', 'sloped', 'raised'].includes(cf.vaultShape) ? cf.vaultShape : 'raised') : 'flat';
      const R = vshape === 'flat' ? 0 : Math.max(0, Number(cf.vaultRise) || 0);
      const tint = vshape === 'flat' ? '#e2e8f0' : (ROOF_TINT[cf.roofColor] || ROOF_TINT.A);
      const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const roof = (pts) => out.ceilings.push({ pts, fill: tint, kind: 'roof' });
      const wallUp = (pts) => out.ceilings.push({ pts, fill: '#f1f5f9', kind: 'wall' });
      if (vshape === 'flat' || R <= 0) {
        out.ceilings.push({ pts: P.map(([x, y]) => [x, y, H]), fill: tint, kind: 'flat' });
      } else if (vshape === 'raised') {
        P.forEach((A, i) => { const B = P[(i + 1) % P.length]; wallUp([[A[0], A[1], H], [B[0], B[1], H], [B[0], B[1], H + R], [A[0], A[1], H + R]]); });
        roof(P.map(([x, y]) => [x, y, H + R]));
      } else {
        let alongX = (x1 - x0) >= (y1 - y0);
        if (cf.vaultTurn) alongX = !alongX;
        if (vshape === 'peaked') {
          if (alongX) {
            const ym = (y0 + y1) / 2;
            roof([[x0, y0, H], [x1, y0, H], [x1, ym, H + R], [x0, ym, H + R]]);
            roof([[x0, y1, H], [x1, y1, H], [x1, ym, H + R], [x0, ym, H + R]]);
            wallUp([[x0, y0, H], [x0, y1, H], [x0, ym, H + R]]);
            wallUp([[x1, y0, H], [x1, y1, H], [x1, ym, H + R]]);
          } else {
            const xm = (x0 + x1) / 2;
            roof([[x0, y0, H], [x0, y1, H], [xm, y1, H + R], [xm, y0, H + R]]);
            roof([[x1, y0, H], [x1, y1, H], [xm, y1, H + R], [xm, y0, H + R]]);
            wallUp([[x0, y0, H], [x1, y0, H], [xm, y0, H + R]]);
            wallUp([[x0, y1, H], [x1, y1, H], [xm, y1, H + R]]);
          }
        } else if (alongX) {
          // Sloped: low along the top edge, high along the bottom edge.
          roof([[x0, y0, H], [x1, y0, H], [x1, y1, H + R], [x0, y1, H + R]]);
          wallUp([[x0, y1, H], [x1, y1, H], [x1, y1, H + R], [x0, y1, H + R]]);
          wallUp([[x0, y0, H], [x0, y1, H], [x0, y1, H + R]]);
          wallUp([[x1, y0, H], [x1, y1, H], [x1, y1, H + R]]);
        } else {
          roof([[x0, y0, H], [x0, y1, H], [x1, y1, H + R], [x1, y0, H + R]]);
          wallUp([[x1, y0, H], [x1, y1, H], [x1, y1, H + R], [x1, y0, H + R]]);
          wallUp([[x0, y0, H], [x1, y0, H], [x1, y0, H + R]]);
          wallUp([[x0, y1, H], [x1, y1, H], [x1, y1, H + R]]);
        }
      }
      out.top = Math.max(out.top, H + R);
      const shapeName = { peaked: 'peaked', sloped: 'sloped', raised: 'raised flat' }[vshape];
      out.labels.push({ x: cx, y: cy, text: r.label || 'Room', sub: `${Math.round(H * 10) / 10}' walls${shapeName && R > 0 ? ` · ${shapeName} +${Math.round(R * 10) / 10}'` : ''}` });
      const isRect = !(r.polyPts?.length >= 3) && !(r.parts?.length > 1);
      // Which way round the outline goes, for each wall's outward side.
      const area2 = P.reduce((a, p, i) => { const q = P[(i + 1) % P.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0);
      const outSign = area2 >= 0 ? 1 : -1;
      P.forEach((A, i) => {
        const B = P[(i + 1) % P.length];
        // Openings on this wall (rect rooms number walls top, right, bottom, left).
        const ops = isRect || r.polyPts?.length >= 3
          ? openings.filter((o) => o.roomId === r.id && o.wallIdx === i).map((o) => {
            const len = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
            const w = (Number(o.width) || 36) / 12, h = (Number(o.height) || (o.type === 'door' ? 84 : 48)) / 12;
            const bottom = o.type === 'door' ? 0 : Math.max(0, Math.min(H - h, 80 / 12 - h));
            const half = Math.min(0.5, w / 2 / len);
            const t = Math.max(half, Math.min(1 - half, Number(o.t) || 0.5));
            return { t0: t - half, t1: t + half, z0: bottom, z1: Math.min(H, bottom + h), type: o.type, open: o.type === 'door' && o.doorType === 'opening' };
          })
          : [];
        // Outward normal (plan x right, y down).
        const ex = B[0] - A[0], ey = B[1] - A[1], el = Math.hypot(ex, ey) || 1;
        out.walls.push({ A, B, H, color, ops, nx: (ey / el) * outSign, ny: (-ex / el) * outSign });
      });
    });
    if (!Number.isFinite(out.min[0])) { out.min = [0, 0]; out.max = [10, 10]; }
    return out;
  }, [shown, openings, floors, cellWidthFt, cellHeightFt, defaultCeiling, ceilingFrames]);

  // Fit the canvas to its box.
  useEffect(() => {
    if (!open || !wrapRef.current || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(200, Math.floor(e.contentRect.width)), h: Math.max(200, Math.floor(e.contentRect.height)) }));
    ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, [open]);

  // Draw.
  useEffect(() => {
    const cv = canvasRef.current;
    if (!open || !cv) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = size.w * dpr; cv.height = size.h * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size.w, size.h);
    const grd = g.createLinearGradient(0, 0, 0, size.h);
    grd.addColorStop(0, '#f8fafc'); grd.addColorStop(1, '#e2e8f0');
    g.fillStyle = grd; g.fillRect(0, 0, size.w, size.h);

    const cx = (model.min[0] + model.max[0]) / 2, cy = (model.min[1] + model.max[1]) / 2;
    const span = Math.max(model.max[0] - model.min[0], model.max[1] - model.min[1], model.top, 1);
    const scale = (Math.min(size.w, size.h) / (span * 1.5)) * view.zoom;
    const yaw = (view.yaw * Math.PI) / 180, pitch = (view.pitch * Math.PI) / 180;
    const cyw = Math.cos(yaw), syw = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    // Plan x right, plan y down (toward the viewer at yaw 0), z up.
    const proj = (x, y, z) => {
      const dx = x - cx, dy = y - cy, dz = z - model.top / 2;
      const rx = dx * cyw - dy * syw;
      const ry = dx * syw + dy * cyw; // toward the viewer
      const sx = rx;
      const sy = -dz * cp + ry * sp;
      const depth = ry * cp + dz * sp; // larger = nearer
      return [size.w / 2 + view.panX + sx * scale, size.h / 2 + view.panY + sy * scale, depth];
    };
    const poly = (pts, fill, stroke, lw = 1) => {
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      g.closePath();
      if (fill) { g.fillStyle = fill; g.fill(); }
      if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw; g.stroke(); }
    };

    // Floors first (they're below everything).
    for (const f of model.floors) poly(f.P.map(([x, y]) => proj(x, y, 0)), shade(f.color, 1.05), '#475569', 1);
    // Walls far to near; each with its openings on top.
    const light = [0.5, 0.8];
    const items = model.walls.map((w) => {
      const mx = (w.A[0] + w.B[0]) / 2, my = (w.A[1] + w.B[1]) / 2;
      return { w, d: proj(mx, my, w.H / 2)[2] };
    }).sort((a, b) => a.d - b.d);
    for (const { w } of items) {
      const [ax, ay] = w.A, [bx, by] = w.B;
      const nx = by - ay, ny = -(bx - ax), nl = Math.hypot(nx, ny) || 1;
      const lit = 0.72 + 0.28 * Math.abs((nx * light[0] + ny * light[1]) / nl);
      const q = [proj(ax, ay, 0), proj(bx, by, 0), proj(bx, by, w.H), proj(ax, ay, w.H)];
      // Cutaway: a wall whose outside faces you is see-through, so the rooms
      // show; the far walls are solid.
      const facing = w.nx * syw + w.ny * cyw > 0.01 && view.pitch < 89;
      g.globalAlpha = facing ? 0.18 : 0.95;
      poly(q, shade('#f1f5f9', lit), null);
      g.globalAlpha = 1;
      poly(q, null, facing ? 'rgba(51,65,85,0.55)' : '#334155', 1);
      // The top edge, a touch heavier, so the room's outline reads.
      g.beginPath(); g.moveTo(q[2][0], q[2][1]); g.lineTo(q[3][0], q[3][1]); g.strokeStyle = '#0f172a'; g.lineWidth = 2; g.stroke();
    }
    // Windows and doors, after every wall (a door in a wall two rooms share
    // would otherwise hide behind the other room's side of it), far to near.
    for (const { w } of items) {
      const [ax, ay] = w.A, [bx, by] = w.B;
      for (const o of w.ops) {
        const at = (t, z) => proj(ax + (bx - ax) * t, ay + (by - ay) * t, z);
        const oq = [at(o.t0, o.z0), at(o.t1, o.z0), at(o.t1, o.z1), at(o.t0, o.z1)];
        // An open wall (a cased opening, no door) is just its outline.
        if (o.open) poly(oq, null, '#334155', 1.4);
        else poly(oq, o.type === 'door' ? '#a16207' : 'rgba(56, 189, 248, 0.75)', o.type === 'door' ? '#713f12' : '#0369a1', 1.2);
      }
    }
    // Ceilings, far to near, see-through so the rooms below still show: flat
    // ceilings faint, vaulted ones tinted by roof color, gable and raised walls
    // like the walls.
    if (showCeilings) {
      const cs = model.ceilings.map((c) => {
        const n = c.pts.length;
        const m = c.pts.reduce((a, p) => [a[0] + p[0] / n, a[1] + p[1] / n, a[2] + p[2] / n], [0, 0, 0]);
        return { c, d: proj(m[0], m[1], m[2])[2] };
      }).sort((a, b) => a.d - b.d);
      for (const { c } of cs) {
        g.globalAlpha = c.kind === 'flat' ? 0.22 : c.kind === 'wall' ? 0.45 : 0.55;
        poly(c.pts.map(([x, y, z]) => proj(x, y, z)), c.fill, null);
        g.globalAlpha = 1;
        poly(c.pts.map(([x, y, z]) => proj(x, y, z)), null, c.kind === 'flat' ? 'rgba(51,65,85,0.35)' : '#334155', c.kind === 'flat' ? 1 : 1.3);
      }
    }
    // Room names on the floor, over everything.
    g.textAlign = 'center';
    for (const l of model.labels) {
      const [x, y] = proj(l.x, l.y, 0);
      g.font = '600 13px system-ui, sans-serif';
      g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.strokeText(l.text, x, y);
      g.fillStyle = '#0f172a'; g.fillText(l.text, x, y);
      g.font = '11px system-ui, sans-serif';
      g.strokeText(l.sub, x, y + 14); g.fillStyle = '#475569'; g.fillText(l.sub, x, y + 14);
    }
  }, [open, model, view, size, showCeilings]);

  // Turn, slide, zoom.
  const onPointerDown = (e) => {
    const slide = e.shiftKey || e.button === 2;
    const start = { x: e.clientX, y: e.clientY, v: view };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      setView(slide
        ? { ...start.v, panX: start.v.panX + dx, panY: start.v.panY + dy }
        : { ...start.v, yaw: start.v.yaw - dx * 0.4, pitch: Math.max(5, Math.min(90, start.v.pitch - dy * 0.3)) });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const onWheel = (e) => {
    e.preventDefault();
    setView((v) => ({ ...v, zoom: Math.max(0.2, Math.min(8, v.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12))) }));
  };
  // The wheel listener goes on the canvas's box, which is there as soon as the
  // view opens (the canvas itself only appears once the floor's rooms are in,
  // a render later, so a listener tied to it could miss it).
  useEffect(() => {
    const el = wrapRef.current;
    if (!open || !el) return undefined;
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  const floorsWithRooms = floors.filter((f) => rooms.some((r) => r.floorId === f.id && !r.openToBelow));
  return (
    <SimpleModal open={open} onClose={onClose} movable storeKey="view3d" width={960} className="flex flex-col bg-slate-50 p-3" >
      <div data-drag-handle title="Drag to move · drag the bottom-right corner to resize" className="mb-2 flex cursor-move select-none flex-wrap items-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-white">
        <span className="text-[15px] font-semibold">3D view</span>
        <select className="rounded-md bg-white/10 px-2 py-1 text-[13px] text-white" value={floorId || ''} onChange={(e) => { setFloorId(e.target.value); setRoomId(null); }} aria-label="Floor">
          {floorsWithRooms.map((f) => <option key={f.id} value={f.id} className="text-black">{f.name || 'Floor'}</option>)}
        </select>
        <select className="rounded-md bg-white/10 px-2 py-1 text-[13px] text-white" value={roomId || ''} onChange={(e) => setRoomId(e.target.value || null)} aria-label="Room">
          <option value="" className="text-black">Whole floor</option>
          {floorRooms.map((r) => <option key={r.id} value={r.id} className="text-black">{r.label || 'Room'}</option>)}
        </select>
        <span className="text-[12px] text-slate-300">Drag to turn · Shift+drag to slide · wheel to zoom</span>
        <div className="flex-1" />
        <button type="button" onClick={() => setShowCeilings((v) => !v)} className={`flex items-center gap-1 rounded-md px-2 py-1 text-[12px] hover:bg-white/20 ${showCeilings ? 'bg-white/25' : 'bg-white/10'}`} title="Show or hide the ceilings"><Layers className="h-3.5 w-3.5" />Ceilings</button>
        <button type="button" onClick={() => setView((v) => ({ ...v, yaw: 0, pitch: 90 }))} className="flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[12px] hover:bg-white/20" title="Straight down"><Square className="h-3.5 w-3.5" />Top</button>
        <button type="button" onClick={() => setView({ yaw: -35, pitch: 35, zoom: 1, panX: 0, panY: 0 })} className="flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[12px] hover:bg-white/20" title="Back to the starting view"><RotateCcw className="h-3.5 w-3.5" />Reset</button>
        <button type="button" onClick={onClose} className="rounded p-1 text-slate-300 hover:bg-white/10" aria-label="Close"><X className="h-4 w-4" /></button>
      </div>
      <div ref={wrapRef} className="relative min-h-[420px] flex-1 overflow-hidden rounded-lg border bg-white">
        {shown.length === 0
          ? <div className="absolute inset-0 flex items-center justify-center text-[13px] text-muted-foreground">No rooms on this floor yet.</div>
          : <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: size.w, height: size.h, display: 'block', cursor: 'grab', touchAction: 'none' }}
              onPointerDown={onPointerDown} onContextMenu={(e) => e.preventDefault()} />}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: 'rgba(56,189,248,0.75)' }} />Window</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm align-middle" style={{ background: '#a16207' }} />Door</span>
        <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-sm border border-slate-600 align-middle" />Opening</span>
        <span>Windows shown with their tops at 6'-8".</span>
      </div>
    </SimpleModal>
  );
}
