'use strict';

// Uçuş planı: coğrafi hesaplar (saf; Node ve tarayıcı ortak, tarayıcıda window.FP.geo).
//   Noktalar [enlem, boylam] ya da { lat, lon }; metre düzlemi UTM'dir (Mission Planner gibi: ilk noktanın dilimi bütün liste için kullanılır).
(function (root) {
  const RAD = Math.PI / 180;
  const R = 6371000;
  const mod = (a, n) => ((a % n) + n) % n;

  function distance(lat1, lon1, lat2, lon2) {
    const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  function bearing(lat1, lon1, lat2, lon2) {
    const y = Math.sin((lon2 - lon1) * RAD) * Math.cos(lat2 * RAD);
    const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos((lon2 - lon1) * RAD);
    return mod(Math.atan2(y, x) / RAD, 360);
  }
  // PointLatLngAlt.newpos: kürede yön (°) ve uzaklıkla (m) yeni nokta
  function newpos(lat, lon, brg, dist) {
    const d = dist / R; const b = brg * RAD; const la = lat * RAD;
    const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
    const lo2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    return [la2 / RAD, mod(lo2 / RAD + 180, 360) - 180];
  }

  // ---- Transverse Mercator (Krüger serisi, WGS84 ya da verilen elipsoit; mm düzeyinde) ----
  const WGS84 = { a: 6378137, f: 1 / 298.257223563 };
  function tmConst({ a, f }) {
    const n = f / (2 - f); const n2 = n * n; const n3 = n2 * n; const n4 = n3 * n;
    return { n, A: (a / (1 + n)) * (1 + n2 / 4 + n4 / 64),
      al: [n / 2 - (2 * n2) / 3 + (5 * n3) / 16 + (41 * n4) / 180, (13 * n2) / 48 - (3 * n3) / 5 + (557 * n4) / 1440, (61 * n3) / 240 - (103 * n4) / 140, (49561 * n4) / 161280],
      be: [n / 2 - (2 * n2) / 3 + (37 * n3) / 96 - n4 / 360, n2 / 48 + n3 / 15 - (437 * n4) / 1440, (17 * n3) / 480 - (37 * n4) / 840, (4397 * n4) / 161280],
      e: Math.sqrt(f * (2 - f)) };
  }
  const WC = tmConst(WGS84);
  const conformal = (phi, e) => Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  // pr: { lon0, lat0, k0, fe, fn, el? } → [x, y]
  function tmForward(lat, lon, pr) {
    const c = pr.el ? tmConst(pr.el) : WC;
    const raw = (la, lo) => {
      const t = conformal(la * RAD, c.e); const l = lo * RAD;
      const xi = Math.atan2(t, Math.cos(l)); const eta = Math.asinh(Math.sin(l) / Math.hypot(t, Math.cos(l)));
      let x = eta; let y = xi;
      c.al.forEach((k, i) => { const j = 2 * (i + 1); x += k * Math.cos(j * xi) * Math.sinh(j * eta); y += k * Math.sin(j * xi) * Math.cosh(j * eta); });
      return [c.A * x, c.A * y];
    };
    const [x, y] = raw(lat, mod(lon - pr.lon0 + 180, 360) - 180);
    const y0 = pr.lat0 ? raw(pr.lat0, 0)[1] : 0;
    return [pr.fe + pr.k0 * x, pr.fn + pr.k0 * (y - y0)];
  }
  function tmInverse(x, y, pr) {
    const c = pr.el ? tmConst(pr.el) : WC;
    const y0 = pr.lat0 ? tmForward(pr.lat0, 0, { lon0: 0, k0: 1, fe: 0, fn: 0, el: pr.el })[1] : 0;
    const xi = ((y - pr.fn) / pr.k0 + y0) / c.A; const eta = (x - pr.fe) / pr.k0 / c.A;
    let xp = xi; let ep = eta;
    c.be.forEach((k, i) => { const j = 2 * (i + 1); xp -= k * Math.sin(j * xi) * Math.cosh(j * eta); ep -= k * Math.cos(j * xi) * Math.sinh(j * eta); });
    const tp = Math.sin(xp) / Math.hypot(Math.sinh(ep), Math.cos(xp));
    // konformal enlemden coğrafi enleme (Newton)
    let ph = Math.atan(tp);
    for (let i = 0; i < 6; i++) { const g = conformal(ph, c.e) - tp; const d = (Math.sqrt(1 + tp * tp) * (1 - c.e * c.e)) / ((1 - (c.e * Math.sin(ph)) ** 2) * Math.cos(ph)); ph -= g / d; if (Math.abs(g / d) < 1e-14) break; }
    return [ph / RAD, mod(pr.lon0 + Math.atan2(Math.sinh(ep), Math.cos(xp)) / RAD + 180, 360) - 180];
  }

  // ---- UTM: güney yarımkürede dilim eksi (GetUTMZone gibi) ----
  function utmZone(lat, lon) {
    let z = Math.min(60, Math.floor((lon + 180) / 6) + 1);
    if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) z = 32; // Norveç ve Svalbard ayrıcalıkları
    if (lat >= 72 && lat < 84 && lon >= 0 && lon < 42) z = lon < 9 ? 31 : lon < 21 ? 33 : lon < 33 ? 35 : 37;
    return lat < 0 ? -z : z;
  }
  const utmProj = (zone) => ({ lon0: Math.abs(zone) * 6 - 183, lat0: 0, k0: 0.9996, fe: 500000, fn: zone < 0 ? 1e7 : 0 });
  const toUTM = (lat, lon, zone = utmZone(lat, lon)) => { const [x, y] = tmForward(lat, lon, utmProj(zone)); return { x, y, zone }; };
  const fromUTM = (x, y, zone) => tmInverse(x, y, utmProj(zone));

  // ---- MGRS ----
  const BANDS = 'CDEFGHJKLMNPQRSTUVWX';
  const COLS = ['STUVWXYZ', 'ABCDEFGH', 'JKLMNPQR'];
  const ROWS = 'ABCDEFGHJKLMNPQRSTUV';
  function toMGRS(lat, lon, digits = 5) {
    if (lat < -80 || lat > 84) return '';
    const u = toUTM(lat, lon); const z = Math.abs(u.zone);
    const band = BANDS[Math.min(19, Math.floor((lat + 80) / 8))];
    const col = COLS[z % 3][Math.floor(u.x / 1e5) - 1];
    const row = ROWS[mod(Math.floor(u.y / 1e5) + (z % 2 ? 0 : 5), 20)];
    const cut = (v) => String(Math.floor((v % 1e5) / 10 ** (5 - digits))).padStart(digits, '0');
    return `${z}${band} ${col}${row} ${cut(u.x)} ${cut(u.y)}`;
  }
  function fromMGRS(text) {
    const m = /^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])(\d*)$/.exec(String(text).toUpperCase().replace(/\s+/g, ''));
    if (!m || m[5].length % 2 || m[5].length > 10) return null;
    const z = Number(m[1]); if (z < 1 || z > 60) return null;
    const ci = COLS[z % 3].indexOf(m[3]); if (ci < 0) return null;
    const n = m[5].length / 2; const s = 10 ** (5 - n);
    const x = (ci + 1) * 1e5 + (n ? Number(m[5].slice(0, n)) * s : 0);
    let y = mod(ROWS.indexOf(m[4]) - (z % 2 ? 0 : 5), 20) * 1e5 + (n ? Number(m[5].slice(n)) * s : 0);
    const south = m[2] < 'N';
    // enlem bandının alt sınırına göre 2000 km'lik yinelemeyi çöz
    const low = BANDS.indexOf(m[2]) * 8 - 80;
    const min = toUTM(low, Math.abs(z) * 6 - 183, south ? -z : z).y - 1e5;
    while (y < min) y += 2e6;
    return fromUTM(x, y, south ? -z : z);
  }

  // ---- Yazım ----
  const dms = (v, pos, neg) => { const a = Math.abs(v); let d = Math.floor(a); let m = Math.floor((a - d) * 60); let s = Math.round(((a - d) * 60 - m) * 6000) / 100; if (s >= 60) { s = 0; m++; } if (m >= 60) { m = 0; d++; } return `${d}°${String(m).padStart(2, '0')}'${s.toFixed(2).padStart(5, '0')}"${v < 0 ? neg : pos}`; };
  function format(lat, lon, kind = 'dd') {
    if (kind === 'utm') { const u = toUTM(lat, lon); return `${Math.abs(u.zone)}${u.zone < 0 ? 'S' : 'N'} ${u.x.toFixed(2)} ${u.y.toFixed(2)}`; }
    if (kind === 'mgrs') return toMGRS(lat, lon) || format(lat, lon, 'dd');
    if (kind === 'dms') return `${dms(lat, 'N', 'S')} ${dms(lon, 'E', 'W')}`;
    return `${lat.toFixed(7)}, ${lon.toFixed(7)}`;
  }
  // Metinden konum: ondalık derece, derece-dakika-saniye, UTM ("36N 500000 4400000"; harf N/S yarımküre) ya da MGRS → [enlem, boylam] | null
  function parse(text) {
    const s = String(text || '').trim();
    const ok = (la, lo) => (Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 ? [la, lo] : null);
    let m = /^(\d{1,2})\s*([NS])[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)$/i.exec(s);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 60) return ok(...fromUTM(Number(m[3]), Number(m[4]), /s/i.test(m[2]) ? -Number(m[1]) : Number(m[1])));
    if (/^\d{1,2}\s*[C-HJ-NP-X]\s*[A-HJ-NP-Z][A-HJ-NP-V][\d\s]*$/i.test(s)) { const r = fromMGRS(s); return r && ok(...r); }
    m = /^(-?\d+(?:\.\d+)?)°?[\s,;]+(-?\d+(?:\.\d+)?)°?$/.exec(s);
    if (m) return ok(Number(m[1]), Number(m[2]));
    const re = /(\d+(?:\.\d+)?)\s*[°d]\s*(?:(\d+(?:\.\d+)?)\s*['′m]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:["″]|'')\s*)?([NSEW])/gi;
    const p = [...s.matchAll(re)].map((q) => ({ v: Number(q[1]) + Number(q[2] || 0) / 60 + Number(q[3] || 0) / 3600, h: q[4].toUpperCase() }));
    if (p.length === 2) { const la = p.find((q) => 'NS'.includes(q.h)); const lo = p.find((q) => 'EW'.includes(q.h)); if (la && lo) return ok(la.h === 'S' ? -la.v : la.v, lo.h === 'W' ? -lo.v : lo.v); }
    return null;
  }

  // ---- Düzlem geometrisi ----
  // Liste → { zone, pts: [{x,y}] }; geri: toLL
  function plane(list) { const zone = utmZone(list[0][0], list[0][1]); return { zone, pts: list.map((q) => { const u = toUTM(q[0], q[1], zone); return { x: u.x, y: u.y }; }) }; }
  const toLL = (p, zone) => fromUTM(p.x, p.y, zone);
  const signedArea = (p) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i]; const b = p[(i + 1) % p.length]; s += a.x * b.y - b.x * a.y; } return s / 2; };
  // Alan (m²) ve çevre (m)
  const area = (list) => (list.length < 3 ? 0 : Math.abs(signedArea(plane(list).pts)));
  const perimeter = (list) => list.reduce((s, q, i) => { const n = list[(i + 1) % list.length]; return s + distance(q[0], q[1], n[0], n[1]); }, 0);
  const segDist = (p, a, b) => { const dx = b.x - a.x; const dy = b.y - a.y; const l = dx * dx + dy * dy; const k = l ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l)) : 0; return Math.hypot(p.x - a.x - k * dx, p.y - a.y - k * dy); };
  function insideXY(p, poly) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i]; const b = poly[j]; if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c; } return c; }

  // Çokgeni d metre dışa (eksi: içe) öteler; köşeler sivri (miter, sınır 2: Clipper öntanımlısı). → çokgen listesi (küçülünce bölünebilir ya da kaybolabilir)
  function offsetXY(src, d) {
    let p = src.filter((q, i) => { const n = src[(i + 1) % src.length]; return Math.hypot(q.x - n.x, q.y - n.y) > 1e-6; });
    if (p.length < 3) return [];
    if (signedArea(p) < 0) p = p.slice().reverse();
    if (!d) return [p];
    const n = p.length;
    const nrm = p.map((a, i) => { const b = p[(i + 1) % n]; const l = Math.hypot(b.x - a.x, b.y - a.y); return { x: (b.y - a.y) / l, y: -(b.x - a.x) / l }; }); // dış normal (saat yönü tersine çokgen)
    const raw = [];
    for (let i = 0; i < n; i++) {
      const a = nrm[(i + n - 1) % n]; const b = nrm[i]; const q = p[i];
      const cross = a.x * b.y - a.y * b.x; const dot = a.x * b.x + a.y * b.y;
      if (cross * d < 0) raw.push({ x: q.x + a.x * d, y: q.y + a.y * d }, q, { x: q.x + b.x * d, y: q.y + b.y * d }); // içbükey: ilmek, aşağıda atılır
      else if (1 + dot >= 0.5) { const k = d / (1 + dot); raw.push({ x: q.x + (a.x + b.x) * k, y: q.y + (a.y + b.y) * k }); } // miter
      else { const k = Math.tan(Math.atan2(cross, dot) / 4) * d; raw.push({ x: q.x + a.x * d - a.y * k, y: q.y + a.y * d + a.x * k }, { x: q.x + b.x * d + b.y * k, y: q.y + b.y * d - b.x * k }); } // küt köşe
    }
    // kendini kesme noktalarında böl, geçerli parçaları (özgün çokgene uzaklığı ≥ |d| ve doğru yanda) zincirle
    const m = raw.length; const cuts = raw.map(() => []);
    for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) {
      const a = raw[i]; const b = raw[(i + 1) % m]; const c = raw[j]; const e = raw[(j + 1) % m];
      const den = (b.x - a.x) * (e.y - c.y) - (b.y - a.y) * (e.x - c.x); if (Math.abs(den) < 1e-12) continue;
      const r = ((c.x - a.x) * (e.y - c.y) - (c.y - a.y) * (e.x - c.x)) / den; const s = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / den;
      const E = 1e-9; if (r < -E || r > 1 + E || s < -E || s > 1 + E) continue;
      const x = { x: a.x + r * (b.x - a.x), y: a.y + r * (b.y - a.y) };
      if (r > E && r < 1 - E) cuts[i].push([r, x]); if (s > E && s < 1 - E) cuts[j].push([s, x]); // T birleşimleri de bölünür
    }
    const segs = [];
    const need = Math.abs(d) - Math.max(1e-4, Math.abs(d) * 1e-6);
    for (let i = 0; i < m; i++) {
      const line = [raw[i], ...cuts[i].sort((a, b) => a[0] - b[0]).map((c) => c[1]), raw[(i + 1) % m]];
      for (let k = 0; k + 1 < line.length; k++) {
        const a = line[k]; const b = line[k + 1]; if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-7) continue;
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (insideXY(mid, p) !== d < 0) continue;
        let near = Infinity; for (let q = 0; q < n; q++) near = Math.min(near, segDist(mid, p[q], p[(q + 1) % n]));
        if (near >= need) segs.push({ a, b, used: false });
      }
    }
    const out = [];
    for (const s of segs) {
      if (s.used) continue;
      s.used = true; const loop = [s.a]; let end = s.b; let guard = 0;
      while (Math.hypot(end.x - loop[0].x, end.y - loop[0].y) > 1e-5 && guard++ < segs.length + 1) { const nx = segs.find((q) => !q.used && Math.hypot(q.a.x - end.x, q.a.y - end.y) < 1e-5); if (!nx) { guard = Infinity; break; } nx.used = true; loop.push(end); end = nx.b; }
      if (guard === Infinity) continue;
      const clean = loop.filter((q, i) => { const a = loop[(i + loop.length - 1) % loop.length]; const b = loop[(i + 1) % loop.length]; return Math.abs((q.x - a.x) * (b.y - a.y) - (q.y - a.y) * (b.x - a.x)) > 1e-6; });
      if (clean.length >= 3 && signedArea(clean) > 0) out.push(clean);
    }
    return out;
  }
  const offset = (list, d) => { if (list.length < 3) return []; const { zone, pts } = plane(list); return offsetXY(pts, d).map((pg) => pg.map((q) => toLL(q, zone))); };

  // Noktaları taşı (doğu/kuzey m), döndür (saat yönünde °), ölçekle; merkez öntanımlı olarak sınır kutusunun ortası
  function transform(list, { east = 0, north = 0, rotate = 0, scale = 1, center = null } = {}) {
    if (!list.length) return [];
    const { zone, pts } = plane(list);
    const xs = pts.map((q) => q.x); const ys = pts.map((q) => q.y);
    const min = (a) => a.reduce((x, y) => Math.min(x, y)); const max = (a) => a.reduce((x, y) => Math.max(x, y));
    const c = center ? toUTM(center[0], center[1], zone) : { x: (min(xs) + max(xs)) / 2, y: (min(ys) + max(ys)) / 2 };
    const s = Math.sin(rotate * RAD) * scale; const k = Math.cos(rotate * RAD) * scale;
    return pts.map((q) => { const dx = q.x - c.x; const dy = q.y - c.y; return toLL({ x: c.x + dx * k + dy * s + east, y: c.y - dx * s + dy * k + north }, zone); });
  }

  const api = { RAD, distance, bearing, newpos, tmForward, tmInverse, utmZone, toUTM, fromUTM, toMGRS, fromMGRS, format, parse, plane, toLL, signedArea, area, perimeter, insideXY, segDist, offsetXY, offset, transform };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else (root.FP = root.FP || {}).geo = api;
})(typeof self !== 'undefined' ? self : this);
