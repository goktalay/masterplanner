'use strict';

// Uçuş planı: tablo ve düzenleme mantığı (FlightPlanner.cs Commands tablosu), irtifa doğrulama, benzetim, arazi profili, çakışma ve görüş hattı (saf).
(function (root) {
  const node = typeof module !== 'undefined' && module.exports;
  const G = node ? require('./geo') : root.FP.geo;
  const M = node ? require('../mav/mission') : root.MISSION;
  const fin = (v) => (Number.isFinite(v) ? v : 0);
  const COLS = ['param1', 'param2', 'param3', 'param4', 'x', 'y', 'z'];

  // ---- Komut etiketleri: veri fp-mavcmd.json → { byId, list }; Sub Copter etiketlerini kullanır (MP de öyle) ----
  function commands(db, vehicle) { const list = db[{ plane: 'plane', rover: 'rover' }[vehicle] || 'copter'] || []; return { list, byId: new Map(list.map((r) => [r[0], r])) }; }
  const cmdOf = (it) => (it.type === 'cmd' ? it.p.command : M.TYPES[it.type].cmd);
  // Komutun konumu / irtifası var mı (etiketlere göre; bilinmeyen komutta öğenin çerçevesine göre)
  const hasPos = (row, it) => (row ? row[6] === 'Lat' && row[7] === 'Long' : !it || it.frame !== 'mission');
  const hasAlt = (row, it) => (row ? /alt/i.test(row[8]) : !it || it.frame !== 'mission');
  const flies = (id) => id <= 95 || id > 240; // MAV_CMD.LAST = 95, DO_LAST = 240
  // Tablo satırı: MAVLink değerleri (x, y derece ya da ham)
  function cells(it) { const o = M.itemToMav(it); const geo = o.frame !== 2; return { command: o.command, frame: it.frame, v: [fin(o.param1), fin(o.param2), fin(o.param3), fin(o.param4), geo ? o.x / 1e7 : o.x, geo ? o.y / 1e7 : o.y, fin(o.z)] }; }
  // Hücre yaz: col 0..6. Yeni öğe döner (türü yeniden çözülür, küme bağı korunur)
  function setCell(it, col, value, row) {
    const o = M.itemToMav(it); let geo = hasPos(row, it) || hasAlt(row, it);
    if (geo && o.frame === 2) o.frame = M.FRAME[it.frame] !== undefined && it.frame !== 'mission' ? M.FRAME[it.frame] : 3;
    if (!geo) o.frame = 2;
    o[COLS[col]] = (col === 4 || col === 5) && geo ? Math.round(value * 1e7) : value;
    return keep(it, M.itemFromMav(o));
  }
  function keep(it, n) { if (it.group) n.group = it.group; if (it.frame && it.frame !== 'mission' && n.frame !== 'mission') n.frame = it.frame; return n; }
  // Komut değiştir: aynı anlamlı sütunlar (konum, irtifa) kalır, parametreler sıfırlanır
  function setCommand(it, id, row, defaults = {}) {
    const old = M.itemToMav(it); const pos = hasPos(row); const alt = hasAlt(row); const geo = pos || alt; const wasGeo = old.frame !== 2;
    const n = M.itemFromMav({ frame: geo ? M.FRAME[wasGeo && it.frame !== 'mission' ? it.frame : defaults.frame || 'rel'] : 2, command: id, param1: 0, param2: 0, param3: 0, param4: id === 16 ? NaN : 0, x: pos && it.lat !== null ? Math.round(it.lat * 1e7) : 0, y: pos && it.lon !== null ? Math.round(it.lon * 1e7) : 0, z: alt ? (wasGeo ? old.z : defaults.alt || 0) : 0 });
    if (M.TYPES[n.type].params && n.type !== 'cmd') for (const [k, , dv, lo] of M.TYPES[n.type].params) if (dv !== null && dv > 0 && lo > 0 && !(n.p[k] >= lo)) n.p[k] = dv;
    if (it.group) n.group = it.group; return n;
  }

  // Araçtan gelen, konumu olmayan DO_ komutları: x/y ham değerdir (frame ne olursa olsun) → konumsuz öğe
  const fixItem = (it, row) => { if (!row || it.type !== 'cmd' || it.frame === 'mission' || hasPos(row) || hasAlt(row)) return it; const n = { ...it, lat: null, lon: null, frame: 'mission', p: { ...it.p, p5: it.lat === null ? 0 : Math.round(it.lat * 1e7), p6: it.lon === null ? 0 : Math.round(it.lon * 1e7) } }; return n; };

  // Listeyi değiştiren her işlem DO_JUMP hedeflerini korur: fn listeyi yerinde değiştirir, öğe nesneleri aynı kalır
  function edit(items, fn) {
    const target = new Map(items.filter((it) => it.type === 'jump').map((it) => [it, items[it.p.item - 1]]));
    fn(items);
    for (const [j, t] of target) { const i = t ? items.indexOf(t) : -1; if (i >= 0) j.p.item = i + 1; }
    return items;
  }
  // Üreteç çıktısını ekle: kendi içindeki atlamalar eklenen yere göre kayar
  function insert(items, at, add) {
    const rel = add.filter((it) => it.type === 'jump');
    edit(items, (l) => l.splice(at, 0, ...add)); for (const j of rel) j.p.item += at;
    return items;
  }
  // Kullanıcının tek tek eklediği / çoğalttığı öğeler: DO_JUMP hedefleri görevin satır numarasıdır (blok içi değil), eklemeyle kayan hedefler düzeltilir
  function insertAbs(items, at, add) { const to = add.map((it) => (it.type === 'jump' ? it.p.item : 0)); insert(items, at, add); add.forEach((_it, k) => { if (to[k]) { const n = items[at + k]; items[at + k] = { ...n, p: { ...n.p, item: to[k] > at ? to[k] + add.length : to[k] } }; } }); return items; }
  // Ters çevir (konumlu öğeler ters sırada; aralarındaki komutlar MP gibi satırlarıyla birlikte döner)
  const reverse = (items, from = 0, to = items.length) => edit(items, (l) => l.splice(from, to - from, ...l.slice(from, to).reverse()));

  // "20" → +20, "-5" → -5, "*2" → çarp, "=50" → ata
  function modAlt(alt, text) { const m = /^\s*([*x×=]?)\s*([+-]?\d+(?:[.,]\d+)?)\s*$/.exec(String(text)); if (!m) return null; const v = Number(m[2].replace(',', '.')); return Math.round((m[1] === '=' ? v : m[1] ? alt * v : alt + v) * 100) / 100; }

  // Satır başına irtifa farkı, yatay uzaklık, eğim %, açı, eğik uzaklık, azimut (setgradanddistandaz). homeAlt AMSL.
  function derive(items, home, rowOf) {
    const out = []; let last = home ? { lat: home.lat, lon: home.lon, alt: 0 } : null; let total = 0;
    items.forEach((it, i) => {
      const id = cmdOf(it); let r = null;
      if (it.lat !== null && it.lon !== null && flies(id) && hasPos(rowOf(id), it)) {
        const alt = it.frame === 'amsl' ? it.alt - (home ? home.alt || 0 : 0) : it.alt;
        if (last) { const d = G.distance(last.lat, last.lon, it.lat, it.lon); const h = alt - last.alt; const s = Math.hypot(d, h); total += s; r = { dAlt: h, dist: d, slope: s, grad: d > 0 ? (h / d) * 100 : 0, angle: d > 0 ? Math.atan(h / d) / G.RAD : 0, az: G.bearing(last.lat, last.lon, it.lat, it.lon), total }; }
        last = { lat: it.lat, lon: it.lon, alt };
      }
      out[i] = r;
    });
    return out;
  }

  // İrtifa doğrulama: arazi yüksekliğine göre bütün satırların irtifasını yeniden yaz. ground[i]: satırın altındaki arazi (AMSL) | null
  const rnd = (v) => Math.sign(v) * Math.round(Math.abs(v));
  function verifyAlt(frame, target, ground, homeAlt) {
    if (frame === 'terrain') return target; if (ground === null || ground === undefined) return null;
    return frame === 'amsl' ? rnd(ground + target) : rnd(ground + target - (homeAlt || 0));
  }
  // Öğenin deniz seviyesine göre irtifası
  const amsl = (it, homeAlt, ground) => (it.frame === 'amsl' ? it.alt : it.frame === 'terrain' ? (ground === null || ground === undefined ? null : ground + it.alt) : (homeAlt || 0) + it.alt);

  // ---- Benzetim: uçuş sırası (DO_JUMP izlenir), hız, bekleme ----
  // → { segs: [{ t0, t1, a, b, index, kind: 'fly'|'wait'|'climb' }], duration, endless }; a/b: { lat, lon, alt, frame }
  function timeline(m, { climb = 2.5, limit = 6000 } = {}) {
    const segs = []; let t = 0; let speed = m.defaults.speed; let endless = false;
    let cur = m.home ? { lat: m.home.lat, lon: m.home.lon, alt: 0, frame: 'rel' } : null; const left = new Map(); const add = (kind, a, b, dt, index) => { if (dt > 0) { segs.push({ t0: t, t1: t + dt, a, b, index, kind }); t += dt; } };
    const fly = (b, i) => { if (cur) { const d = G.distance(cur.lat, cur.lon, b.lat, b.lon); add('fly', cur, b, Math.max(d / Math.max(0.1, speed), Math.abs(b.alt - cur.alt) / climb), i); } cur = b; };
    for (let i = 0, n = 0; i < m.items.length && n < limit; i++, n++) {
      const it = m.items[i]; const p = it.p;
      if (it.type === 'jump') { const to = p.item - 1; if (!(to >= 0 && to < m.items.length)) continue; if (p.repeat < 0) { endless = true; break; } if (!left.has(i)) left.set(i, p.repeat); if (left.get(i) > 0) { left.set(i, left.get(i) - 1); i = to - 1; } else left.delete(i); continue; }
      if (it.type === 'speed') { speed = p.speed; continue; }
      if (it.type === 'cmd' && p.command === 178) { if (p.p2 > 0 && p.p1 < 2) speed = p.p2; continue; }
      if (it.type === 'takeoff' || it.type === 'vtolTakeoff') { if (cur) { const b = { ...cur, alt: it.alt, frame: it.frame }; add('climb', cur, b, Math.abs(it.alt - cur.alt) / climb, i); cur = b; } continue; }
      if (it.type === 'rtl') { if (m.home) { fly({ lat: m.home.lat, lon: m.home.lon, alt: cur ? cur.alt : it.alt, frame: cur ? cur.frame : 'rel' }, i); const g = { ...cur, alt: 0, frame: 'rel' }; add('climb', cur, g, cur.alt / 1.5, i); cur = g; } break; }
      if (it.type === 'delay') { if (cur) add('wait', cur, cur, p.seconds, i); continue; }
      const id = cmdOf(it); if (id > 95) continue;
      if (it.type === 'land' || it.type === 'vtolLand') { if (it.lat !== null) fly({ lat: it.lat, lon: it.lon, alt: cur ? cur.alt : it.alt, frame: cur ? cur.frame : it.frame }, i); if (cur) { const g = { ...cur, alt: 0, frame: 'rel' }; add('climb', cur, g, Math.abs(cur.alt) / 1.5, i); cur = g; } continue; }
      if (it.lat !== null && it.lon !== null) fly({ lat: it.lat, lon: it.lon, alt: it.alt, frame: it.frame }, i);
      if (!cur) continue;
      if (p.hold > 0) add('wait', cur, cur, p.hold, i); if (it.type === 'loiterTime') add('wait', cur, cur, p.time, i);
      if (it.type === 'loiterTurns') add('orbit', cur, { ...cur, radius: p.radius || 50, turns: p.turns }, (p.turns * 2 * Math.PI * Math.abs(p.radius || 50)) / Math.max(0.1, speed), i);
      if (it.type === 'loiterUnlim') { endless = true; break; }
      if (n === limit - 1) endless = true;
    }
    return { segs, duration: t, endless };
  }
  function at(tl, t) {
    const s = tl.segs; if (!s.length) return null; let lo = 0; let hi = s.length - 1;
    while (lo < hi) { const k = (lo + hi) >> 1; if (s[k].t1 < t) lo = k + 1; else hi = k; }
    const q = s[lo]; const f = Math.max(0, Math.min(1, (t - q.t0) / (q.t1 - q.t0)));
    if (q.kind === 'orbit') { const dir = q.b.radius < 0 ? -1 : 1; const a = 360 * q.b.turns * f * dir; const [lat, lon] = G.newpos(q.a.lat, q.a.lon, a, Math.abs(q.b.radius)); return { lat, lon, alt: q.a.alt, frame: q.a.frame, heading: (((a + 90 * dir) % 360) + 360) % 360, index: q.index, kind: q.kind }; }
    let heading = 0; for (let k = lo; k >= 0; k--) if (s[k].kind === 'fly' && (s[k].a.lat !== s[k].b.lat || s[k].a.lon !== s[k].b.lon)) { heading = G.bearing(s[k].a.lat, s[k].a.lon, s[k].b.lat, s[k].b.lon); break; }
    return { lat: q.a.lat + (q.b.lat - q.a.lat) * f, lon: q.a.lon + (q.b.lon - q.a.lon) * f, alt: q.a.alt + (q.b.alt - q.a.alt) * f, frame: q.b.frame, heading, index: q.index, kind: q.kind };
  }

  // ---- Yükseklik profili ----
  // Uçuş yolu, irtifa çerçeveleriyle: kalkış komutu varsa evden o irtifada çıkılır; RTL ve inişe önceki irtifada gidilir (alçalma hedefin üstünde olur)
  function route(m) {
    const p = M.path(m).map((q) => ({ ...q, frame: q.index < 0 ? 'rel' : m.items[q.index].frame === 'mission' ? 'rel' : m.items[q.index].frame }));
    const first = p[1] ? p[1].index : m.items.length; const to = m.items.slice(0, first).find((it) => it.type === 'takeoff' || it.type === 'vtolTakeoff');
    if (to && p[0] && p[0].index < 0) { p[0].alt = to.alt; p[0].frame = to.frame === 'mission' ? 'rel' : to.frame; }
    p.forEach((q, i) => { if (i && q.index >= 0 && ['rtl', 'land', 'vtolLand'].includes(m.items[q.index].type)) { q.alt = p[i - 1].alt; q.frame = p[i - 1].frame; } });
    return p;
  }
  // Yol noktaları; en çok max örnek: [{ d, lat, lon, a, b, f, index }]
  function sample(m, { step = 10, max = 1500 } = {}) {
    const p = route(m); if (p.length < 2) return []; let total = 0; const len = []; for (let i = 1; i < p.length; i++) { const d = G.distance(p[i - 1].lat, p[i - 1].lon, p[i].lat, p[i].lon); len.push(d); total += d; }
    const st = Math.max(step, total / max); const out = []; let base = 0;
    for (let i = 1; i < p.length; i++) { const n = Math.max(1, Math.ceil(len[i - 1] / st)); for (let k = i === 1 ? 0 : 1; k <= n; k++) { const f = k / n; out.push({ d: base + len[i - 1] * f, lat: p[i - 1].lat + (p[i].lat - p[i - 1].lat) * f, lon: p[i - 1].lon + (p[i].lon - p[i - 1].lon) * f, a: p[i - 1], b: p[i], f, index: p[i].index, wp: k === n }); } base += len[i - 1]; }
    return out;
  }
  // Örneklere plan irtifası (AMSL) ve araziyle aralık ekle. homeAlt: ev AMSL. ground: örneklerle aynı sırada arazi | null
  function profile(m, samples, ground, homeAlt) {
    const wpGround = new Map(); samples.forEach((s, i) => { if (s.f === 0) wpGround.set(s.a, ground[i]); if (s.f === 1) wpGround.set(s.b, ground[i]); });
    return samples.map((s, i) => {
      const fa = s.a.frame; const fb = s.b.frame; const A = amsl({ frame: fa, alt: s.a.alt }, homeAlt, wpGround.get(s.a)); const B = amsl({ frame: fb, alt: s.b.alt }, homeAlt, wpGround.get(s.b));
      // araziye göreli bacakta araç yüksekliği araziyi izler
      const plan = fa === 'terrain' && fb === 'terrain' ? (ground[i] === null ? null : ground[i] + s.a.alt + (s.b.alt - s.a.alt) * s.f) : A === null || B === null ? null : A + (B - A) * s.f;
      return { d: s.d, plan, ground: ground[i], gap: plan === null || ground[i] === null ? null : plan - ground[i], lat: s.lat, lon: s.lon, index: s.index, wp: s.wp };
    });
  }
  // Araziye minGap'ten çok yaklaşan aralıklar. Kalkış ve iniş uçları (evden/eve ilk-son 30 m) hariç: [{ from, to, min, index, lat, lon }]
  function conflicts(prof, minGap = 10, edge = 30) {
    const out = []; let cur = null; const end = prof.length ? prof[prof.length - 1].d : 0;
    for (const q of prof) { const skip = q.d < edge || q.d > end - edge; if (!skip && q.gap !== null && q.gap < minGap) { if (!cur) out.push(cur = { from: q.d, to: q.d, min: q.gap, index: q.index, lat: q.lat, lon: q.lon }); cur.to = q.d; if (q.gap < cur.min) Object.assign(cur, { min: q.gap, index: q.index, lat: q.lat, lon: q.lon }); } else cur = null; }
    return out;
  }
  // Uçuş yolunun bölgelerle kesişmesi: zones [{ name, pts: [[lat, lon]…] }] → kesişen bölgelerin sıraları
  function hits(path, zones) {
    const out = []; const cr = (a, b, c, d) => { const s = (p, q, r) => (q[1] - p[1]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[1] - p[1]); return s(a, b, c) * s(a, b, d) < 0 && s(c, d, a) * s(c, d, b) < 0; };
    zones.forEach((z, i) => { const P = z.pts; let la0 = 90; let la1 = -90; let lo0 = 180; let lo1 = -180; for (const q of P) { la0 = Math.min(la0, q[0]); la1 = Math.max(la1, q[0]); lo0 = Math.min(lo0, q[1]); lo1 = Math.max(lo1, q[1]); }
      for (let k = 0; k < path.length; k++) { const a = path[k]; if (M.inside(a[0], a[1], P)) { out.push(i); return; } const b = path[k + 1]; if (!b || Math.max(a[0], b[0]) < la0 || Math.min(a[0], b[0]) > la1 || Math.max(a[1], b[1]) < lo0 || Math.min(a[1], b[1]) > lo1) continue; for (let j = 0; j < P.length; j++) if (cr(a, b, P[j], P[(j + 1) % P.length])) { out.push(i); return; } } });
    return out;
  }
  // Coğrafi çit ihlalleri: dahil çit(ler) dışındaki ya da hariç çit içindeki yol noktaları (50 m aralıkla) → [{ index }]
  function fenceBreaches(m) {
    const f = m.fence; const inc = [...f.polygons.filter((g) => g.inclusion).map((g) => (a, b) => M.inside(a, b, g.points)), ...f.circles.filter((c) => c.inclusion).map((c) => (a, b) => G.distance(a, b, c.lat, c.lon) <= c.radius)];
    const exc = [...f.polygons.filter((g) => !g.inclusion).map((g) => (a, b) => M.inside(a, b, g.points)), ...f.circles.filter((c) => !c.inclusion).map((c) => (a, b) => G.distance(a, b, c.lat, c.lon) <= c.radius)]; if (!inc.length && !exc.length) return [];
    // ArduPilot: her dahil çitin içinde olunmalıdır (FENCE_OPTIONS birleşim biti dışında)
    const bad = new Set(); for (const q of sample(m, { step: 20 })) if (inc.some((z) => !z(q.lat, q.lon)) || exc.some((z) => z(q.lat, q.lon))) bad.add(q.index); return [...bad].map((index) => ({ index }));
  }

  // Taramayı araziye uydur: her hattı step aralıkla böl, arazi + irtifa - ev; tol içindeki ara noktalar atılır. ground(lat, lon) → Promise|sayı
  async function terrainFit(points, ground, homeAlt, { step = 30, tol = 3 } = {}) {
    const dense = []; points.forEach((q, i) => { const p = points[i - 1]; if (p) { const d = G.distance(p.lat, p.lon, q.lat, q.lon); const n = Math.min(500, Math.floor(d / step)); for (let k = 1; k <= n; k++) { const f = k / (n + 1); dense.push({ lat: p.lat + (q.lat - p.lat) * f, lon: p.lon + (q.lon - p.lon) * f, alt: p.alt + (q.alt - p.alt) * f, tag: 'T' }); } } dense.push({ ...q }); });
    const g = await Promise.all(dense.map((q) => ground(q.lat, q.lon))); let missing = 0; dense.forEach((q, i) => { if (g[i] === null) { missing++; return; } q.alt = Math.round((g[i] + q.alt - homeAlt) * 10) / 10; });
    const out = []; let a = 0; dense.forEach((q, i) => { if (i === 0 || i === dense.length - 1 || q.tag !== 'T') { out.push(q); a = i; return; } // en ileri doğru parça ile sapma denetimi
      let ok = true; const z = dense[i + 1]; for (let k = a + 1; k <= i; k++) { const f = (k - a) / (i + 1 - a); if (Math.abs(dense[k].alt - (dense[a].alt + (z.alt - dense[a].alt) * f)) > tol) { ok = false; break; } } if (!ok) { out.push(q); a = i; } });
    return { points: out, missing };
  }

  // ---- Görüş alanı (SightGen): verici evde; hedef sabit AMSL irtifada. Her azimutta ufuk açısı aşılana kadar gidilen uzaklık. ----
  async function sight({ lat, lon, homeGround, altAmsl, base = 2, clearance = 5, range = 2000, azStep = 2, step = 30, ground }) {
    const ant = homeGround + base; const target = altAmsl - clearance; const out = []; let missing = false;
    for (let az = 0; az < 360; az += azStep) {
      const pts = []; for (let d = step; d <= range + 1e-6; d += step) pts.push(G.newpos(lat, lon, az, d)); const g = await Promise.all(pts.map((q) => ground(q[0], q[1])));
      let hor = -Infinity; let reach = 0; for (let k = 0; k < pts.length; k++) { const d = (k + 1) * step; if (g[k] === null || g[k] === undefined) { missing = true; break; } if (g[k] >= target || (target - ant) / d < hor) break; hor = Math.max(hor, (g[k] - ant) / d); reach = d; }
      out.push(reach ? G.newpos(lat, lon, az, reach) : [lat, lon]);
    }
    return { ring: out, missing };
  }

  const api = { COLS, commands, cmdOf, hasPos, hasAlt, flies, cells, setCell, setCommand, fixItem, edit, insert, insertAbs, reverse, modAlt, derive, verifyAlt, amsl, timeline, at, route, sample, profile, conflicts, hits, fenceBreaches, terrainFit, sight };
  if (node) module.exports = api; else (root.FP = root.FP || {}).tools = api;
})(typeof self !== 'undefined' ? self : this);
