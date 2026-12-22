'use strict';

// Uçuş planı: tarama (Survey Grid) üreteçleri — Mission Planner ExtLibs/Utilities/Grid.cs + Grid/GridUI.cs + plugins/FaceMap karşılığı (saf).
//   Üretilen noktalar: { lat, lon, alt, tag }; tag: S hat başı, SM çekim başı, M fotoğraf, ME çekim sonu, E hat sonu, R dönüş yolu.
//   buildMission() bu noktalardan mission.js öğeleri üretir. DO_JUMP hedefleri üretilen listenin 1 tabanlı sırasıdır.
(function (root) {
  const node = typeof module !== 'undefined' && module.exports;
  const G = node ? require('./geo') : root.FP.geo;
  const M = node ? require('../mav/mission') : root.MISSION;
  const RAD = Math.PI / 180;
  const D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const np = (p, brg, d) => ({ x: p.x + d * Math.sin(brg * RAD), y: p.y + d * Math.cos(brg * RAD) });
  const mod = (a, n) => ((a % n) + n) % n;
  const clampN = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);

  // En uzun kenarın yönü (getAngleOfLongestSide)
  function longestAngle(poly) {
    let best = 0; let angle = 0; let last = poly[poly.length - 1];
    for (const q of poly) { const d = G.distance(q[0], q[1], last[0], last[1]); if (d > best) { best = d; angle = G.bearing(q[0], q[1], last[0], last[1]); } last = q; }
    return mod(angle, 360);
  }

  function cross(a, b, c, d, extend) {
    const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x); if (den === 0) return null;
    const r = ((a.y - c.y) * (d.x - c.x) - (a.x - c.x) * (d.y - c.y)) / den; const s = ((a.y - c.y) * (b.x - a.x) - (a.x - c.x) * (b.y - a.y)) / den;
    if (!extend && (r < 0 || r > 1 || s < 0 || s > 1)) return null;
    return { x: a.x + r * (b.x - a.x), y: a.y + r * (b.y - a.y) };
  }
  const nearest = (p, list) => list.reduce((a, b) => (D(p, b) < D(p, a) ? b : a));

  // En yakın hat; minD > 0 ise başlangıca dik uzaklığı en az minD olan en yakını (hat atlama: uçaklarda dönüş payı), yoksa en uzağı
  function closestLine(start, list, minD, angle) {
    if (!minD) return list.reduce((a, b) => (Math.min(D(start, b.p1), D(start, b.p2)) < Math.min(D(start, a.p1), D(start, a.p2)) ? b : a));
    const p1 = np(start, angle + 90, -5000); const p2 = np(start, angle + 90, 5000);
    const s = list.map((l) => { const x = cross(l.p1, l.p2, p1, p2, true); return { l, d: x ? D(start, x) : Infinity }; }).sort((a, b) => a.d - b.d);
    // aynı uzaklıktaki parçalardan (girintili çokgen) ucu en yakın olan
    const hit = s.find((q) => q.d >= minD) || s[s.length - 1];
    return s.filter((q) => Math.abs(q.d - hit.d) < 1e-3).map((q) => q.l).reduce((a, b) => (Math.min(D(start, b.p1), D(start, b.p2)) < Math.min(D(start, a.p1), D(start, a.p2)) ? b : a));
  }

  function startPoint(o, pts, zone) {
    const xs = pts.map((p) => p.x); const ys = pts.map((p) => p.y);
    const l = Math.min(...xs); const r = Math.max(...xs); const b = Math.min(...ys); const t = Math.max(...ys);
    const s = { BottomLeft: { x: l, y: b }, BottomRight: { x: r, y: b }, TopLeft: { x: l, y: t }, TopRight: { x: r, y: t } }[o.startFrom];
    if (s) return s;
    const q = o.startFrom === 'Point' ? o.startAt : o.home;
    return q ? G.toUTM(q[0], q[1], zone) : { x: l, y: b };
  }

  // Alan taraması. o: { polygon, alt, distance (hat aralığı), spacing (fotoğraf aralığı; 0: yok), angle, overshoot1, overshoot2, leadin1, leadin2,
  //   startFrom: Home | BottomLeft | TopLeft | BottomRight | TopRight | Point, home, startAt, minLane, useExtended }
  function createGrid(o) {
    const poly = o.polygon || []; if (poly.length < 3) return [];
    const angle = clampN(o.angle, 0); const alt = clampN(o.alt, 100);
    let spacing = clampN(o.spacing, 0); if (spacing < 0.1 && spacing !== 0) spacing = 0.1;
    const distance = Math.max(0.1, clampN(o.distance, 30));
    const [os1, os2, li1, li2] = [o.overshoot1, o.overshoot2, o.leadin1, o.leadin2].map((v) => clampN(v, 0));
    const minLane = clampN(o.minLane, 0) ? (clampN(o.minLane, 0) + 0.5) * distance : 0;
    const { zone, pts } = G.plane(poly);
    const ring = D(pts[0], pts[pts.length - 1]) > 1e-9 ? [...pts, pts[0]] : pts;
    const xs = ring.map((p) => p.x); const ys = ring.map((p) => p.y);
    const [l, r, b, t] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const diag = Math.hypot(r - l, t - b);
    if ((diag / distance) > 20000 || (spacing && (diag / distance) * (diag / spacing) > 4e5)) return []; // aşırı sık ızgara: arayüz uyarır
    let p = np(np({ x: (l + r) / 2, y: (b + t) / 2 }, angle - 90, diag / 2 + distance), angle + 180, diag / 2 + distance);
    let lines = [];
    for (let n = 0; n < (diag + distance * 2) / distance; n++) {
      const end = np(p, angle, diag + distance * 2); const hits = [];
      for (let i = 1; i < ring.length; i++) { const x = cross(ring[i - 1], ring[i], p, end); if (x && !hits.some((h) => D(h, x) < 1e-6)) hits.push(x); }
      const base = p; hits.sort((m, q) => D(base, m) - D(base, q));
      for (let i = 0; i + 1 < hits.length; i += 2) lines.push({ p1: hits[i], p2: hits[i + 1], base });
      p = np(p, angle + 90, distance);
    }
    if (!lines.length) return [];
    const out = []; const add = (q, tag) => out.push({ x: q.x, y: q.y, tag });
    const s0 = nearest(startPoint(o, ring, zone), ring);
    let cur = closestLine(s0, lines, 0, angle);
    let last = D(cur.p1, s0) < D(cur.p2, s0) ? cur.p1 : cur.p2;
    for (;;) {
      const fwd = D(cur.p1, last) < D(cur.p2, last);
      const a = fwd ? cur.p1 : cur.p2; const e = fwd ? cur.p2 : cur.p1;
      const dir = fwd ? angle : angle + 180; const li = fwd ? li1 : li2; const os = fwd ? os1 : os2;
      const s = np(a, dir, -li); const f = np(e, dir, os); const len = D(a, e);
      add(s, 'S'); add(li < 0 ? s : a, 'SM');
      if (spacing > 0) {
        // fotoğraflar bütün hatlarda aynı dik çizgiye hizalanır; eksi taşmada çekim bölgesinin dışındakiler atlanır
        const off = fwd ? spacing - (D(cur.base, a) % spacing) : D(cur.base, a) % spacing;
        for (let d = off; d < len; d += spacing) if (d >= -Math.min(0, li) - 1e-6 && d <= len + Math.min(0, os) + 1e-6) add(np(a, dir, d), 'M');
      }
      add(os < 0 ? f : e, 'ME'); add(f, 'E');
      last = e; const done = cur; lines = lines.filter((q) => q !== done);
      if (!lines.length) break;
      cur = closestLine(o.useExtended === false ? e : f, lines, minLane, angle);
    }
    return out.map((q) => { const [lat, lon] = G.toLL(q, zone); return { lat, lon, alt, tag: q.tag }; });
  }
  // Çapraz tarama: ikinci ızgara 90° dönük, ilkinin son noktasından başlar
  function createCross(o) {
    const a = createGrid(o); if (!a.length || !o.crossgrid) return a;
    const z = a[a.length - 1];
    return a.concat(createGrid({ ...o, angle: clampN(o.angle, 0) + 90, startFrom: 'Point', startAt: [z.lat, z.lon] }));
  }

  // Yolu d metre sağa (eksi: sola) öteler; her köşe komşu kenarların öteleme doğrularının kesişimi
  function offsetPath(pts, d) {
    if (pts.length < 2) return [];
    const n = pts.length; const brg = []; for (let i = 0; i + 1 < n; i++) brg.push(Math.atan2(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y) / RAD);
    const out = [np(pts[0], brg[0] + 90, d)];
    for (let i = 1; i + 1 < n; i++) {
      const a = np(pts[i - 1], brg[i - 1] + 90, d); const b = np(pts[i], brg[i - 1] + 90, d);
      out.push(cross(a, b, np(pts[i], brg[i] + 90, d), np(pts[i + 1], brg[i] + 90, d), true) || b);
    }
    out.push(np(pts[n - 1], brg[n - 2] + 90, d));
    return out;
  }
  // Koridor (yol, boru hattı, şerit): genişlik/hat aralığı kadar paralel hat, gidiş dönüş. o: { line, width, distance, spacing, alt, reverse }
  function createCorridor(o) {
    const line = o.line || []; if (line.length < 2) return [];
    const distance = Math.max(0.1, clampN(o.distance, 30)); const spacing = clampN(o.spacing, 0) ? Math.max(1, clampN(o.spacing, 0)) : 0;
    const side = Math.trunc(clampN(o.width, 60) / distance / 2); if (side > 200) return [];
    let { zone, pts } = G.plane(line); if (o.reverse) pts = pts.slice().reverse();
    const out = [];
    for (let lane = -side; lane <= side; lane++) {
      const path = offsetPath(pts, distance * lane); if ((lane + side) % 2) path.reverse();
      path.forEach((q, i) => {
        if (i === 0) { out.push({ ...q, tag: 'S' }, { ...q, tag: 'SM' }); return; }
        const a = path[i - 1]; const len = D(a, q); const brg = Math.atan2(q.x - a.x, q.y - a.y) / RAD;
        if (spacing) for (let d = len % spacing; d < len; d += spacing) out.push({ ...np(a, brg, d), tag: 'M' });
        if (i === path.length - 1) out.push({ ...q, tag: 'ME' }, { ...q, tag: 'E' }); else out.push({ ...q, tag: 'S' });
      });
    }
    return out.map((q) => { const [lat, lon] = G.toLL(q, zone); return { lat, lon, alt: clampN(o.alt, 100), tag: q.tag }; });
  }
  // Sarmal: çokgeni her turda hat aralığı kadar içe öteler. o: { polygon, distance, alt, laps, clockwiseLaps, matchPerimeter, startFrom, home }
  function createSpiral(o) {
    const poly = o.polygon || []; if (poly.length < 3) return [];
    const { zone, pts } = G.plane(poly); const distance = Math.max(0.1, clampN(o.distance, 30));
    const laps = Math.max(1, Math.min(500, Math.round(clampN(o.laps, 1)))); const cw = Math.round(clampN(o.clockwiseLaps, 0));
    let s = nearest(startPoint(o, pts, zone), pts); const out = [];
    for (let lane = 0; lane < laps; lane++) {
      const rings = G.offsetXY(pts, -distance * lane); if (!rings.length) break;
      for (let ring of rings) { // saat yönü tersine gelir
        if (lane < cw || cw < 0) ring = ring.slice().reverse();
        s = nearest(s, ring); const k = ring.indexOf(s); ring = [...ring.slice(k), ...ring.slice(0, k)];
        if (lane === 0 && cw !== 1 && o.matchPerimeter) ring.unshift(ring[ring.length - 1]);
        if (lane === cw - 1) ring.push(ring[0]);
        out.push(...ring); s = ring[ring.length - 1];
      }
    }
    return out.map((q) => { const [lat, lon] = G.toLL(q, zone); return { lat, lon, alt: clampN(o.alt, 100), tag: 'S' }; });
  }
  // Cephe / şev taraması (FaceMap). o: { line (yüzün dibi), height (basamak yüksekliği), vertSpacing, distance (yüze uzaklık), faceAngle, camPitch, flip, bermDepth,
  //   benches, toeHeight, toepoint, toeRuns, pathHome }. İrtifalar çizginin (dip) yüksekliğine görelidir.
  function createFace(o) {
    const line = o.line || []; const benches = Math.round(clampN(o.benches, 1)); if (line.length < 2 || benches < 1) return [];
    const { zone, pts } = G.plane(line); const height = clampN(o.height, 20); const ang = Math.max(1, Math.min(90, clampN(o.faceAngle, 90)));
    const inc = Math.max(0.1, clampN(o.vertSpacing, 5)) * Math.sin(ang * RAD); const dist = clampN(o.distance, 15); const pitch = clampN(o.camPitch, 0) * RAD;
    const toe = clampN(o.toepoint, 0); const runs = Math.max(0, Math.round(clampN(o.toeRuns, 0)));
    const tan = Math.tan(ang * RAD); const lanes = Math.max(1, Math.round((height - toe) / inc) + runs + 1); if (lanes * benches > 1000) return [];
    let dir = o.flip ? -1 : 1; let path = pts; let toeDone = 0; let up = 0; let out = 0; const ans = [];
    const emit = (p, tagged) => p.forEach((q, i) => { const n = p.length - 1; const add = (tag) => ans.push({ ...q, alt: up, tag: tagged || tag }); if (i === 0) { add('S'); add('SM'); } else if (i === n) { add('ME'); add('E'); } else add('M'); });
    for (let bench = 0; bench < benches; bench++) for (let lane = 0; lane < lanes; lane++) {
      const at = toeDone < runs ? toe : toe + (lane - runs) * inc; if (toeDone < runs) toeDone++;
      const rise = Math.max(toe, at);
      up = dist * Math.sin(pitch) + rise + bench * height + clampN(o.toeHeight, 0);
      out = dist * Math.cos(pitch) - rise / tan - bench * (clampN(o.bermDepth, 0) + height / tan);
      if (lane === 0 && ans.length) ans.push({ ...ans[ans.length - 1], alt: up, tag: 'S' });
      emit(offsetPath(path, out * dir)); path = path.slice().reverse(); dir = -dir;
    }
    if (o.pathHome && (lanes * benches) % 2 === 1) emit(offsetPath(path, out * dir), 'R');
    return ans.map((q) => { const [lat, lon] = G.toLL(q, zone); return { lat, lon, alt: Math.round(q.alt * 100) / 100, tag: q.tag }; });
  }

  // ---- Kamera ----
  // cam: { focal (mm), imageW, imageH (piksel), sensorW, sensorH (mm) }; topDown: görüntünün üst kenarı uçuş yönünde (yatay çekim)
  function camera(cam, alt, { overlap = 80, sidelap = 60, topDown = true } = {}) {
    const footW = (cam.sensorW * alt) / cam.focal; const footH = (cam.sensorH * alt) / cam.focal;
    const [along, side] = topDown ? [footH, footW] : [footW, footH];
    return { footW, footH, gsd: (footH / cam.imageH) * 100, spacing: (1 - overlap / 100) * along, distance: (1 - sidelap / 100) * side,
      fovH: (2 * Math.atan(cam.sensorW / (2 * cam.focal))) / RAD, fovV: (2 * Math.atan(cam.sensorH / (2 * cam.focal))) / RAD };
  }
  const altForGsd = (cam, gsd) => ((gsd / 100) * cam.imageH * cam.focal) / cam.sensorH;
  // Fotoğrafın yerdeki izi: köşeler [[lat, lon]×4]; heading görüntünün üst kenarının yönü
  function footprint(lat, lon, w, h, heading) {
    const zone = G.utmZone(lat, lon); const c = G.toUTM(lat, lon, zone); const s = Math.sin(heading * RAD); const k = Math.cos(heading * RAD);
    return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([i, j]) => { const dx = (i * w) / 2; const dy = (j * h) / 2; return G.toLL({ x: c.x + dx * k + dy * s, y: c.y - dx * s + dy * k }, zone); });
  }

  // İstatistikler. ctx: { polygon, home, speed, spacing, gsd (cm/piksel) }
  function stats(points, ctx) {
    if (!points.length) return null;
    const home = ctx.home; const f = points[0]; const l = points[points.length - 1]; let dist = 0;
    for (let i = 1; i < points.length; i++) { const a = points[i - 1]; const b = points[i]; dist += Math.hypot(G.distance(a.lat, a.lon, b.lat, b.lon), b.alt - a.alt); }
    if (home) dist += G.distance(home[0], home[1], f.lat, f.lon) + G.distance(home[0], home[1], l.lat, l.lon);
    const v = Math.max(0.1, ctx.speed || 5);
    const has = points.some((q) => q.tag === 'M');
    return { area: ctx.polygon && ctx.polygon.length > 2 ? G.area(ctx.polygon) : 0, distance: dist, photos: has ? points.filter((q) => q.tag === 'M').length : ctx.spacing > 0 ? Math.floor(dist / ctx.spacing) : 0,
      strips: Math.max(1, points.filter((q) => q.tag === 'E').length), time: dist / (v * 0.8), photoEvery: ctx.spacing > 0 ? ctx.spacing / v : 0,
      shutter: ctx.gsd > 0 ? Math.floor(v / ((ctx.gsd * 0.01) / 2)) : 0, turnDiameter: (2 * v * v) / 9.808 };
  }

  // Cephe hatlarında (SM … ME) fotoğraf noktaları: her spacing metrede bir 'M' eklenir → { points, photos }
  function facePhotos(points, spacing) {
    const out = []; let photos = 0; let on = false;
    points.forEach((q, i) => {
      const a = points[i - 1];
      if (on && a && spacing > 0) { const d = G.distance(a.lat, a.lon, q.lat, q.lon); const n = Math.min(2000, Math.ceil(d / spacing - 1e-6)); for (let k = 1; k < n; k++) { const f = k / n; out.push({ lat: a.lat + (q.lat - a.lat) * f, lon: a.lon + (q.lon - a.lon) * f, alt: a.alt + (q.alt - a.alt) * f, tag: 'M' }); photos++; } }
      out.push(q); if (q.tag === 'SM') on = true; if (['SM', 'M', 'ME'].includes(q.tag)) photos++; if (q.tag === 'ME') on = false;
    });
    return { points: out, photos };
  }

  // ---- Görev öğeleri ----
  // mk(komut, [p1..p4], { lat, lon, alt, frame, p5, p6 }) → mission.js öğesi (bilinen türde, değilse 'cmd'; kayıpsız)
  function mk(command, p = [], at = {}) {
    const geo = at.lat !== undefined; const frame = at.frame || (geo || at.alt !== undefined ? 'rel' : 'mission');
    const o = { frame: M.FRAME[frame], command, param1: p[0] || 0, param2: p[1] || 0, param3: p[2] || 0, param4: p[3] || 0, x: geo ? Math.round(at.lat * 1e7) : at.p5 || 0, y: geo ? Math.round(at.lon * 1e7) : at.p6 || 0, z: at.alt || 0 };
    if (command === 16 && !o.param4) o.param4 = NaN; // yön verilmedi
    const it = M.itemFromMav(o); if (at.frame && it.frame !== undefined && at.frame !== 'mission') it.frame = at.frame;
    return it;
  }
  const PHOTO = () => mk(203, [0, 0, 0, 0], { p5: 1 });

  // Izgaradan görev (GridUI.BUT_Accept_Click). o: { trigger: none|dist|digicam|repeatservo|setservo|relay, spacing, breakTrigger, repeat: { servo, pwm, cycle }, servo: { no, low, high },
  //   relay: { no }, speed (0: değiştirme), speedType (0 hava, 1 yer), restoreSpeed, takeoff, takeoffAlt, land: 'rtl'|'land'|'', home, split, delay, headingHold (null: yok), spline, frame }
  function buildMission(points, o = {}) {
    if (!points.length) return [];
    const split = Math.max(1, Math.round(clampN(o.split, 1)));
    if (split > 1 && !(o.takeoff && o.land)) throw new Error('split_needs_land');
    const items = []; const starts = []; const frame = o.frame || 'rel'; const trig = o.trigger || 'none';
    const cmd = (c, p, at) => items.push(mk(c, p, at));
    const wp = (q) => {
      if (Number.isFinite(o.headingHold) && o.headingHold !== null) cmd(115, [o.headingHold]);
      const at = { lat: q.lat, lon: q.lon, alt: Math.round(q.alt * 100) / 100, frame };
      if (o.delay > 0) cmd(16, [o.delay], at); else cmd(o.spline && (q.tag === 'S' || q.tag === 'SM') ? 82 : 16, [], at);
    };
    const part = Math.round(points.length / split); const cuts = [0];
    // Bölmeler hat sonu/başı arasına denk gelir (hiçbir hat ortadan bölünmez, nokta atlanmaz)
    for (let k = 1; k < split; k++) { let i = Math.min(points.length - 1, part * k); while (i > 0 && !(points[i].tag === 'S' && (points[i - 1].tag === 'E' || points[i - 1].tag === 'S'))) i--; if (i > cuts[cuts.length - 1]) cuts.push(i); }
    cuts.push(points.length);
    for (let c = 0; c + 1 < cuts.length; c++) {
      starts.push(items.length);
      if (o.takeoff) cmd(22, [20], { alt: clampN(o.takeoffAlt, 30), frame: 'rel' });
      if (o.speed > 0) cmd(178, [o.speedType ? 1 : 0, o.speed, o.speedType ? -1 : 0]);
      let started = false; let last = null;
      for (let i = cuts[c]; i < cuts[c + 1]; i++) {
        const q = points[i]; const moved = !last || q.lat !== last.lat || q.lon !== last.lon || q.alt !== last.alt; const brk = o.breakTrigger;
        const go = () => { if (moved) wp(q); };
        if (q.tag === 'M') {
          if (trig === 'digicam') { wp(q); cmd(203, [1, 0, 0, 0], { p5: 1 }); } else if (trig === 'repeatservo' && !brk) { wp(q); cmd(184, [o.repeat.servo, o.repeat.pwm, 1, o.repeat.cycle]); } else if (trig === 'relay' && !brk) { wp(q); cmd(182, [o.relay.no, 1, o.relay.cycle || 1]); } else if (o.keepM) wp(q); else continue;
        } else if (q.tag === 'SM' && ((brk && ['dist', 'repeatservo', 'relay'].includes(trig)) || trig === 'setservo')) {
          go();
          if (trig === 'dist') cmd(206, [o.spacing, 0, 1]);
          if (trig === 'repeatservo') cmd(184, [o.repeat.servo, o.repeat.pwm, 999, o.repeat.cycle]);
          if (trig === 'relay') cmd(181, [o.relay.no, 1]);
          if (trig === 'setservo') cmd(183, [o.servo.no, o.servo.low]);
        } else if (q.tag === 'ME' && ((brk && ['dist', 'repeatservo', 'relay'].includes(trig)) || trig === 'setservo')) {
          wp(q);
          if (trig === 'dist') cmd(206, [0, 0, 1]);
          if (trig === 'repeatservo') cmd(184, [o.repeat.servo, o.repeat.pwm, 0, o.repeat.cycle]);
          if (trig === 'relay') cmd(181, [o.relay.no, 0]);
          if (trig === 'setservo') cmd(183, [o.servo.no, o.servo.high]);
        } else if (['S', 'E', 'R', 'T'].includes(q.tag) || !q.tag) {
          go();
          if (trig === 'dist' && !brk && !started) { cmd(206, [o.spacing, 0, 1]); started = true; }
        } else continue; // SM / ME: tetikleme yoksa yolda gereksiz ara nokta
        last = q;
      }
      if (trig === 'dist') cmd(206, [0, 0, 1]);
      if (o.speed > 0 && o.restoreSpeed > 0) cmd(178, [o.speedType ? 1 : 0, o.restoreSpeed, o.speedType ? -1 : 0]);
      if (o.land === 'rtl') cmd(20); else if (o.land === 'land') items.push(o.home ? mk(21, [], { lat: o.home[0], lon: o.home[1], alt: 0, frame: 'rel' }) : mk(21, [], { alt: 0 }));
    }
    // Bölünmüş uçuş: öndeki DO_JUMP'lar her parçayı bir kez çalıştırır (inişten sonra görev yeniden başlatılınca sıradaki parça uçulur)
    if (starts.length > 1) items.unshift(...starts.map((i) => mk(177, [i + starts.length + 1, 1])));
    return items;
  }
  // Cephe görevi: her noktada yüze dönülür (CONDITION_YAW), gimbal -eğim. (FaceMapUI)
  function buildFace(points, o = {}) {
    if (!points.length) return [];
    const items = []; const cmd = (c, p, at) => items.push(mk(c, p, at));
    if (o.takeoff) cmd(22, [20], { alt: Math.max(2, points[0].alt), frame: 'rel' });
    if (o.speed > 0) cmd(178, [1, o.speed, -1]);
    cmd(205, [-clampN(o.camPitch, 0), 0, 0, 0], { alt: 2, frame: 'mission' });
    let dir = o.flip ? -1 : 1; let head = null; let last = null;
    points.forEach((q, i) => {
      const nx = points.slice(i + 1).find((z) => z.lat !== q.lat || z.lon !== q.lon);
      // yüz, hattın ötelendiği yanın tersindedir: sağa ötelemede (dir 1) solda
      if (q.tag !== 'S' && last && (last.lat !== q.lat || last.lon !== q.lon)) head = mod(G.bearing(last.lat, last.lon, q.lat, q.lon) - 90 * dir, 360);
      else if (q.tag === 'S' && nx) head = null;
      if (!last || q.lat !== last.lat || q.lon !== last.lon || q.alt !== last.alt) {
        const face = head === null && nx ? mod(G.bearing(q.lat, q.lon, nx.lat, nx.lon) - 90 * dir, 360) : head;
        if (q.tag !== 'R' && face !== null) cmd(115, [Math.round(face)]);
        cmd(16, [clampN(o.delay, 0)], { lat: q.lat, lon: q.lon, alt: q.alt, frame: 'rel' });
      }
      if (o.trigger === 'dist' && q.tag === 'SM') cmd(206, [o.spacing, 0, 1]);
      if (o.trigger === 'dist' && q.tag === 'ME') cmd(206, [0, 0, 1]);
      if (o.trigger === 'digicam' && ['SM', 'M', 'ME'].includes(q.tag)) items.push(PHOTO());
      if (q.tag === 'E') dir = -dir;
      last = q;
    });
    cmd(205, [0, 0, 0, 0], { alt: 2, frame: 'mission' });
    if (o.land === 'rtl') cmd(20); else if (o.land === 'land' && o.home) cmd(21, [], { lat: o.home[0], lon: o.home[1], alt: 0, frame: 'rel' });
    return items;
  }

  // ---- .grid dosyası (XmlSerializer GridData) ----
  const FIELDS = [['camera', 's', 'camera'], ['alt', 'n', 'alt'], ['angle', 'n', 'angle'], ['camdir', 'b', 'topDown'], ['speed', 'n', 'speed'], ['usespeed', 'b', 'useSpeed'], ['autotakeoff', 'b', 'takeoff'], ['autotakeoff_RTL', 'b', 'rtl'],
    ['splitmission', 'n', 'split'], ['internals', 'b', 'internals'], ['footprints', 'b', 'footprints'], ['advanced', 'b', 'advanced'], ['dist', 'n', 'distance'], ['overshoot1', 'n', 'overshoot1'], ['overshoot2', 'n', 'overshoot2'], ['leadin', 'n', 'leadin1'], ['leadin2', 'n', 'leadin2'],
    ['startfrom', 's', 'startFrom'], ['overlap', 'n', 'overlap'], ['sidelap', 'n', 'sidelap'], ['spacing', 'n', 'spacing'], ['crossgrid', 'b', 'crossgrid'], ['spiral', 'b', 'spiral'], ['copter_delay', 'n', 'delay'], ['copter_headinghold_chk', 'b', 'useHeading'], ['copter_headinghold', 'n', 'heading'], ['copter_spline', 'b', 'spline'],
    ['alternateLanes', 'b', 'alternateLanes'], ['minlaneseparation', 'n', 'minLane'], ['clockwiseLaps', 'n', 'clockwiseLaps'], ['laps', 'n', 'laps'], ['matchPerimeter', 'b', 'matchPerimeter'],
    ['trigdist', 'b', 'trigDist'], ['digicam', 'b', 'trigDigicam'], ['repeatservo', 'b', 'trigRepeat'], ['breaktrigdist', 'b', 'breakTrigger'], ['repeatservo_no', 'n', 'repeatNo'], ['repeatservo_pwm', 'n', 'repeatPwm'], ['repeatservo_cycle', 'n', 'repeatCycle'], ['setservo_no', 'n', 'servoNo'], ['setservo_low', 'n', 'servoLow'], ['setservo_high', 'n', 'servoHigh']];
  const xesc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const xun = (s) => String(s).replace(/&(lt|gt|quot|apos|amp);/g, (_m, c) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[c]));
  function toGridXml(o) {
    const v = { ...o, trigDist: o.trigger === 'dist', trigDigicam: o.trigger === 'digicam', trigRepeat: o.trigger === 'repeatservo', takeoff: !!o.land, rtl: o.land === 'rtl' };
    return ['<?xml version="1.0" encoding="utf-8"?>', '<GridData xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">', '  <poly>',
      ...(o.polygon || []).map((q) => `    <PointLatLngAlt>\n      <Lat>${q[0]}</Lat>\n      <Lng>${q[1]}</Lng>\n      <Alt>0</Alt>\n      <Tag />\n      <Tag2 />\n    </PointLatLngAlt>`), '  </poly>',
      ...FIELDS.map(([n, k, key]) => `  <${n}>${k === 'b' ? !!v[key] : k === 'n' ? clampN(v[key], 0) : xesc(v[key] || '')}</${n}>`), '</GridData>', ''].join('\r\n');
  }
  function fromGridXml(text) {
    if (!/<GridData[\s>]/.test(text)) throw new Error('not_grid');
    const get = (src, n) => { const m = new RegExp(`<${n}>([^<]*)</${n}>`).exec(src); return m ? xun(m[1].trim()) : undefined; };
    const poly = (/<poly>([\s\S]*?)<\/poly>/.exec(text) || [])[1] || ''; const rest = text.replace(/<poly>[\s\S]*?<\/poly>/, '');
    const out = { polygon: [...poly.matchAll(/<PointLatLngAlt>([\s\S]*?)<\/PointLatLngAlt>/g)].map((m) => [Number(get(m[1], 'Lat')), Number(get(m[1], 'Lng'))]).filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1])) };
    for (const [n, k, key] of FIELDS) { const v = get(rest, n); if (v === undefined) continue; out[key] = k === 'b' ? v === 'true' : k === 'n' ? Number(v) : v; }
    out.trigger = out.trigDist ? 'dist' : out.trigDigicam ? 'digicam' : out.trigRepeat ? 'repeatservo' : 'setservo';
    out.land = out.takeoff ? (out.rtl ? 'rtl' : 'land') : '';
    for (const k of ['trigDist', 'trigDigicam', 'trigRepeat', 'rtl']) delete out[k];
    return out;
  }

  const api = { longestAngle, createGrid, createCross, createCorridor, createSpiral, createFace, facePhotos, offsetPath, camera, altForGsd, footprint, stats, mk, buildMission, buildFace, toGridXml, fromGridXml };
  if (node) module.exports = api; else (root.FP = root.FP || {}).grid = api;
})(typeof self !== 'undefined' ? self : this);
