'use strict';

// Uçuş planı haritasının çizim katmanı. Bütün çizim (yol, çit, işaretler, bindirmeler, tarama önizlemesi) tek tuvalde yapılır:
// 3B küre ve 2B harita aynı arayüzü (project / unproject) verdiği için ikisinde de aynı görünür. Tutamaçlar tuvalde isabet denetimiyle bulunur.
//   new FPView({ map, host, scene() → çizilecek durum }) ; dirty() ; hit(x, y) → { key, kind } | null ; destroy()
window.FP = window.FP || {};
FP.View = class {
  constructor({ map, host, scene }) {
    this.map = map; this.host = host; this.scene = scene; this.hits = []; this.sig = ''; this.need = true; this.images = new Map();
    this.cv = document.createElement('canvas'); this.cv.className = 'fp-canvas'; host.appendChild(this.cv);
    this.mq = matchMedia('(prefers-color-scheme: light)'); this.onTheme = () => { this.colors = null; this.need = true; }; this.mq.addEventListener('change', this.onTheme);
    const loop = () => { if (this.dead) return; this.raf = requestAnimationFrame(loop); if (!host.clientWidth) return; const s = this.signature(); if (this.need || s !== this.sig) { this.sig = s; this.need = false; this.draw(); } };
    this.raf = requestAnimationFrame(loop);
  }
  destroy() { this.dead = true; cancelAnimationFrame(this.raf); this.mq.removeEventListener('change', this.onTheme); this.cv.remove(); }
  dirty() { this.need = true; }
  // Görünüm değişti mi: sabit iki noktanın ekrandaki yeri + tuval boyu
  signature() {
    if (!this.ref) { const c = this.map.getCenter(); this.ref = [c.lng, c.lat]; }
    const [a, b] = this.ref; const p = this.map.project(a, b); const q = this.map.project(a + 0.01, b + 0.01);
    if (!(Math.abs(p[0]) < 3000 && Math.abs(p[1]) < 3000)) this.ref = null;
    return `${p.map((v) => v.toFixed(1))}|${q.map((v) => v.toFixed(1))}|${this.host.clientWidth}x${this.host.clientHeight}`;
  }
  P(lat, lon) { return this.map.project(lon, lat); }
  get C() {
    if (!this.colors) { const c = Kit.css; this.colors = { accent: c('--accent'), ok: c('--ok'), warn: c('--warn'), err: c('--err'), accent2: c('--accent-2'), on: c('--on-accent'), surface: c('--surface'), text: c('--text'), path: '#fbbf24', roi: '#a78bfa', land: '#fb923c', rally: '#60a5fa', poi: '#f472b6', zone: '#a855f7' }; }
    return this.colors;
  }
  hit(x, y, kinds) { for (let i = this.hits.length - 1; i >= 0; i--) { const h2 = this.hits[i]; if ((!kinds || kinds.includes(h2.kind)) && Math.hypot(h2.x - x, h2.y - y) <= h2.r) return h2; } return null; }

  line(pts, { color, width = 2, dash = null, close = false, fill = null, halo = true } = {}) {
    const g = this.g; if (pts.length < 2) return; let any = false; g.beginPath();
    pts.forEach((q, i) => { const [x, y] = this.P(q[0], q[1]); if (x > -9000) { any = true; if (i) g.lineTo(x, y); else g.moveTo(x, y); } }); if (!any) return; if (close) g.closePath();
    if (fill) { g.globalAlpha = 0.16; g.fillStyle = fill; g.fill(); g.globalAlpha = 1; }
    if (halo) { g.setLineDash([]); g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = width + 2; if (!dash) g.stroke(); }
    g.setLineDash(dash || []); g.strokeStyle = color; g.lineWidth = width; g.stroke(); g.setLineDash([]);
  }
  dot(x, y, r, fill, { label = '', ring = '#fff', sel = false, key = null, kind = '', square = false, text = '#111827', hr = 0 } = {}) {
    const g = this.g; if (x < -60 || y < -60 || x > this.w + 60 || y > this.hh + 60) return;
    if (sel) { g.beginPath(); g.arc(x, y, r + 6, 0, 7); g.globalAlpha = 0.4; g.fillStyle = this.C.accent; g.fill(); g.globalAlpha = 1; }
    g.beginPath(); if (square) g.roundRect(x - r, y - r, r * 2, r * 2, 5); else g.arc(x, y, r, 0, 7);
    g.fillStyle = sel ? this.C.accent : fill; g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 5; g.fill(); g.shadowBlur = 0; g.lineWidth = r > 7 ? 2 : 1.5; g.strokeStyle = ring; g.stroke();
    if (label !== '') { g.fillStyle = sel ? this.C.on : text; g.font = `700 ${String(label).length > 2 ? 10 : 12}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, x, y + 0.5); }
    if (key) this.hits.push({ x, y, r: Math.max(hr, r + 3), key, kind });
  }
  tag(x, y, text, color = '#fff') { const g = this.g; if (x < -200 || y < -50 || x > this.w + 200 || y > this.hh + 50) return; g.font = '600 11px system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle'; const w = g.measureText(text).width; g.fillStyle = 'rgba(8,14,24,.78)'; g.beginPath(); g.roundRect(x, y - 9, w + 10, 18, 5); g.fill(); g.fillStyle = color; g.fillText(text, x + 5, y + 0.5); }
  circle(lat, lon, r, o) { this.line(Array.from({ length: 49 }, (_, i) => FP.geo.newpos(lat, lon, i * 7.5, r)), o); }
  image(im) {
    let e = this.images.get(im.url); if (!e) { e = new Image(); e.onload = () => this.dirty(); e.src = im.url; this.images.set(im.url, e); } if (!e.complete || !e.naturalWidth) return;
    const [sw, se, , nw] = im.corners.map((c) => this.P(c[0], c[1])); const g = this.g; g.save(); g.transform((se[0] - sw[0]) / e.naturalWidth, (se[1] - sw[1]) / e.naturalWidth, (sw[0] - nw[0]) / e.naturalHeight, (sw[1] - nw[1]) / e.naturalHeight, nw[0], nw[1]); g.globalAlpha = 0.75; g.drawImage(e, 0, 0); g.restore();
  }
  // Spline bacağı: komşu noktalardan Catmull-Rom (araç da komşu noktaların doğrultusunu kullanır)
  spline(p0, p1, p2, p3) { const out = []; for (let i = 0; i <= 16; i++) { const t2 = i / 16; const f = (a, b, c, d) => 0.5 * (2 * b + (c - a) * t2 + (2 * a - 5 * b + 4 * c - d) * t2 * t2 + (3 * b - a - 3 * c + d) * t2 ** 3); out.push([f(p0.lat, p1.lat, p2.lat, p3.lat), f(p0.lon, p1.lon, p2.lon, p3.lon)]); } return out; }

  draw() {
    const w = this.host.clientWidth; const hh = this.host.clientHeight; const dpr = Math.min(devicePixelRatio || 1, 2); this.w = w; this.hh = hh; const cv = this.cv;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hh * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr); }
    const g = this.g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh); g.lineJoin = 'round'; g.lineCap = 'round'; this.hits = [];
    const s = this.scene(); const C = this.C; const doc = s.doc;
    for (const o of s.overlays) if (o.on) for (const im of o.data.images) if (im.url) this.image(im);
    if (s.shade) for (const c of s.shade.cells) { const a = this.P(c[0], c[1]); const b = this.P(c[2], c[3]); g.fillStyle = c[4]; g.fillRect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(a[0] - b[0]) + 0.6, Math.abs(a[1] - b[1]) + 0.6); }
    if (s.sight) this.line(s.sight.ring, { color: C.ok, width: 2, close: true, fill: C.ok });
    for (const z of s.zones) this.line(z.pts, { color: C.zone, width: 1.5, close: z.closed, fill: z.closed ? C.zone : null, halo: false });
    for (const o of s.overlays) if (o.on) {
      for (const p of o.data.polygons) this.line(p.pts, { color: p.color || '#38bdf8', width: Math.min(6, p.width || 2), close: true, fill: p.color || '#38bdf8' });
      for (const p of o.data.lines) this.line(p.pts, { color: p.color || '#38bdf8', width: Math.min(6, p.width || 2) });
      for (const p of o.data.points.slice(0, 2000)) { const [x, y] = this.P(p.lat, p.lon); this.dot(x, y, 4, '#38bdf8'); if (p.name) this.tag(x + 8, y, p.name.slice(0, 40)); }
    }
    for (const a of s.airports) { const [x, y] = this.P(a[0], a[1]); this.dot(x, y, a[2] === 0 ? 10 : 8, a[2] === 4 ? '#fda4af' : '#e2e8f0', { label: a[2] === 4 ? 'H' : '✈', key: `a${a[3]}`, kind: 'airport' }); if (a[2] === 0 || s.zoom > 10) this.tag(x + 14, y, `${a[3]} ${a[4]}`.slice(0, 44)); if (a[2] < 2) this.circle(a[0], a[1], a[2] === 0 ? 5000 : 3000, { color: C.err, width: 1, dash: [4, 5], halo: false }); }
    // çalışma çokgeni
    if (s.poly.length) { this.line(s.poly, { color: C.accent, width: 2, close: s.poly.length > 2, fill: C.accent, dash: [7, 5], halo: false }); s.poly.forEach((q, i) => { const [x, y] = this.P(q[0], q[1]); this.dot(x, y, 6, C.accent, { key: `v${i}`, kind: 'poly', sel: s.sel.has(`v${i}`), hr: 12 }); }); this.mids(s.poly, s.poly.length > 2, 'v', 'polymid', C.accent, s); }
    // çit
    const edit = s.mode === 'fence';
    doc.fence.polygons.forEach((pg, k) => { const col = pg.inclusion ? C.ok : C.err; this.line(pg.points, { color: col, width: edit ? 3 : 2, close: true, fill: pg.inclusion ? null : col, dash: pg.inclusion ? null : [8, 5] }); if (edit) { pg.points.forEach((q, i) => { const [x, y] = this.P(q[0], q[1]); this.dot(x, y, 7, col, { key: `p${k}.${i}`, kind: 'fence', sel: s.sel.has(`p${k}.${i}`), hr: 12 }); }); this.mids(pg.points, true, `p${k}.`, 'fencemid', col, s); } });
    doc.fence.circles.forEach((c, k) => { const col = c.inclusion ? C.ok : C.err; this.circle(c.lat, c.lon, c.radius, { color: col, width: edit ? 3 : 2, fill: c.inclusion ? null : col, dash: c.inclusion ? null : [8, 5] }); if (edit) { const [x, y] = this.P(c.lat, c.lon); this.dot(x, y, 8, col, { key: `c${k}`, kind: 'fence', sel: s.sel.has(`c${k}`), hr: 12 }); const e = FP.geo.newpos(c.lat, c.lon, 90, c.radius); const [ex, ey] = this.P(e[0], e[1]); this.dot(ex, ey, 6, '#fff', { key: `c${k}.r`, kind: 'fence', hr: 11 }); } });
    this.mission(s, C, doc);
    doc.rally.forEach((q, i) => { const [x, y] = this.P(q.lat, q.lon); this.dot(x, y, s.mode === 'rally' ? 12 : 9, C.rally, { label: 'R', square: true, key: s.mode === 'rally' ? `r${i}` : null, kind: 'rally', sel: s.sel.has(`r${i}`) }); });
    if (s.preview) this.preview(s.preview, C);
    s.pois.forEach((q, i) => { const [x, y] = this.P(q.lat, q.lon); this.dot(x, y, 7, C.poi, { key: `o${i}`, kind: 'poi', hr: 12 }); this.tag(x + 11, y, q.name || 'POI'); });
    if (s.tracker) { const [x, y] = this.P(s.tracker.lat, s.tracker.lon); this.dot(x, y, 11, '#e2e8f0', { label: 'T', square: true, key: 't', kind: 'tracker' }); }
    if (s.measure.length) { this.line(s.measure, { color: '#fff', width: 2, dash: [6, 4] }); s.measure.forEach((q) => { const [x, y] = this.P(q[0], q[1]); this.dot(x, y, 4, '#fff'); }); }
    if (s.draft && s.draft.pts.length) { const pts = s.cursor ? [...s.draft.pts, [s.cursor.lat, s.cursor.lng]] : s.draft.pts; if (s.draft.kind === 'circle') { if (pts.length > 1) this.circle(pts[0][0], pts[0][1], FP.geo.distance(...pts[0], ...pts[1]), { color: C.accent, width: 2 }); } else this.line(pts, { color: C.accent, width: 2, dash: [6, 4], close: s.draft.kind !== 'line' && pts.length > 2, fill: s.draft.kind !== 'line' ? C.accent : null }); s.draft.pts.forEach((q) => { const [x, y] = this.P(q[0], q[1]); this.dot(x, y, 5, C.accent); }); }
    for (const v of s.vehicles) { const [x, y] = this.P(v.lat, v.lon); const [nx, ny] = this.P(...FP.geo.newpos(v.lat, v.lon, v.heading || 0, 5)); const a = Math.atan2(ny - y, nx - x) + Math.PI / 2; g.save(); g.translate(x, y); g.rotate(a); g.beginPath(); g.moveTo(0, -14); g.lineTo(10, 11); g.lineTo(0, 5); g.lineTo(-10, 11); g.closePath(); g.fillStyle = v.color || C.err; g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 6; g.fill(); g.shadowBlur = 0; g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); g.restore(); if (v.label) this.tag(x + 15, y, v.label); }
    if (s.box) { const b = s.box; g.strokeStyle = C.accent; g.setLineDash([5, 4]); g.lineWidth = 1.5; g.strokeRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); g.globalAlpha = 0.12; g.fillStyle = C.accent; g.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0); g.globalAlpha = 1; g.setLineDash([]); }
    if (s.profileAt) { const [x, y] = this.P(s.profileAt[0], s.profileAt[1]); this.dot(x, y, 6, '#fff', { ring: C.accent }); }
  }
  // Kenar ortası tutamaçları (araya ekle)
  mids(pts, close, pre, kind, color, s) { if (s.tool !== 'select' && kind !== 'polymid') return; const n = pts.length; for (let i = 0; i < (close ? n : n - 1); i++) { const a = this.P(...pts[i]); const b = this.P(...pts[(i + 1) % n]); if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 48) this.plus((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, color, `${pre}${i}+`, kind); } }
  plus(x, y, color, key, kind) { if (x < 0 || y < 0 || x > this.w || y > this.hh) return; const g = this.g; g.globalAlpha = 0.85; g.beginPath(); g.arc(x, y, 6, 0, 7); g.fillStyle = 'rgba(8,14,24,.8)'; g.fill(); g.lineWidth = 1.5; g.strokeStyle = color; g.stroke(); g.beginPath(); g.moveTo(x - 3, y); g.lineTo(x + 3, y); g.moveTo(x, y - 3); g.lineTo(x, y + 3); g.stroke(); g.globalAlpha = 1; this.hits.unshift({ x, y, r: 9, key, kind }); }

  mission(s, C, doc) {
    const g = this.g; const p = s.path; const edit = s.mode === 'mission';
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1]; const b = p[i]; const it = doc.items[b.index]; const grp = it && it.group; const ret = it && it.type === 'rtl'; const col = s.bad.has(b.index) ? C.err : ret ? '#94a3b8' : C.path;
      const pts = it && it.type === 'spline' ? this.spline(p[i - 2] || a, a, b, p[i + 1] || b) : [[a.lat, a.lon], [b.lat, b.lon]]; this.line(pts, { color: col, width: edit ? 3 : 2, dash: ret ? [7, 6] : null });
      const A = this.P(a.lat, a.lon); const B = this.P(b.lat, b.lon); const len = Math.hypot(A[0] - B[0], A[1] - B[1]);
      if (len > 70 && A[0] > -9000 && B[0] > -9000) {
        const t2 = 0.62; const x = A[0] + (B[0] - A[0]) * t2; const y = A[1] + (B[1] - A[1]) * t2; g.save(); g.translate(x, y); g.rotate(Math.atan2(B[1] - A[1], B[0] - A[0])); g.beginPath(); g.moveTo(7, 0); g.lineTo(-5, -5.5); g.lineTo(-5, 5.5); g.closePath(); g.fillStyle = col; g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 1; g.fill(); g.stroke(); g.restore();
        if (edit && !grp && !ret && s.tool === 'select' && b.index >= 0) this.plus((A[0] + B[0]) / 2, (A[1] + B[1]) / 2, C.path, `m${b.index}`, 'mid');
      }
    }
    doc.items.forEach((it, i) => {
      if (it.type !== 'jump') return; const a = [...p].reverse().find((q) => q.index >= 0 && q.index < i); const b = p.find((q) => q.index >= it.p.item - 1); if (!a || !b) return; const A = this.P(a.lat, a.lon); const B = this.P(b.lat, b.lon); const mx = (A[0] + B[0]) / 2 + (B[1] - A[1]) * 0.22; const my = (A[1] + B[1]) / 2 - (B[0] - A[0]) * 0.22; g.beginPath(); g.moveTo(A[0], A[1]); g.quadraticCurveTo(mx, my, B[0], B[1]); g.setLineDash([3, 5]); g.strokeStyle = C.roi; g.lineWidth = 2; g.stroke(); g.setLineDash([]); this.tag((A[0] + B[0] + 2 * mx) / 4, (A[1] + B[1] + 2 * my) / 4, `↻ ${it.p.repeat < 0 ? '∞' : it.p.repeat}`, C.roi);
    });
    const selOnly = doc.items.length > 300; let big = null; // üst üste binen numaralar yerine küçük nokta
    doc.items.forEach((it, i) => {
      if (it.lat === null || it.lon === null) return; const key = `i${i}`; const sel = s.sel.has(key); const [x, y] = this.P(it.lat, it.lon); const loiter = ['loiterTime', 'loiterTurns', 'loiterUnlim', 'loiterAlt'].includes(it.type);
      const rad = loiter ? Math.abs(it.p.radius || s.loiterRadius || 0) : it.type === 'waypoint' || it.type === 'spline' ? it.p.radius || (edit && !selOnly ? s.wpRadius : 0) : 0; if (rad > 0 && (loiter || edit)) this.circle(it.lat, it.lon, rad, { color: loiter ? C.path : 'rgba(255,255,255,.65)', width: loiter ? 2 : 1, halo: false });
      const roi = it.type === 'roi' || (it.type === 'cmd' && !FP.tools.flies(it.p.command)); const land = ['land', 'vtolLand', 'landStart'].includes(it.type);
      const crowded = big && Math.hypot(big[0] - x, big[1] - y) < 19; if (!crowded) big = [x, y]; const small = ((!edit || it.group) && !sel) || (crowded && !(sel && s.sel.size === 1)); this.dot(x, y, small ? (edit ? 5 : 4) : 12, roi ? C.roi : land ? C.land : it.type === 'spline' ? '#a3e635' : it.group ? '#fde68a' : C.path, { label: small ? '' : i + 1, key: edit ? key : null, kind: 'item', sel, text: roi ? '#fff' : '#1b1300', hr: small ? 9 : 0 });
      if (i === s.current) { g.beginPath(); g.arc(x, y, 18, 0, 7); g.lineWidth = 2.5; g.strokeStyle = C.err; g.stroke(); }
    });
    if (doc.home) { const [x, y] = this.P(doc.home.lat, doc.home.lon); this.dot(x, y, 12, C.ok, { label: 'H', key: 'h', kind: 'home', sel: s.sel.has('h'), text: '#04130c' }); }
  }
  preview(pv, C) {
    const g = this.g;
    if (pv.footprints) for (const f of pv.footprints) { g.beginPath(); f.forEach((q, i) => { const [x, y] = this.P(q[0], q[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.closePath(); g.globalAlpha = 0.07; g.fillStyle = C.accent2; g.fill(); g.globalAlpha = 0.5; g.strokeStyle = C.accent2; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1; }
    this.line(pv.points.map((q) => [q.lat, q.lon]), { color: '#fde047', width: 2 });
    for (const q of pv.points) if (q.tag === 'M') { const [x, y] = this.P(q.lat, q.lon); if (x > -5 && y > -5 && x < this.w + 5 && y < this.hh + 5) { g.fillStyle = '#fff'; g.fillRect(x - 1.5, y - 1.5, 3, 3); } }
    const a = pv.points[0]; const z = pv.points[pv.points.length - 1]; if (a) { this.dot(...this.P(a.lat, a.lon), 7, C.ok); this.dot(...this.P(z.lat, z.lon), 7, C.err); }
  }
};
