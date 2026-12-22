'use strict';

// Saf JS EXIF: JPEG'den çekim zamanı/konum okuma ve GPS yazma. Görüntü verisine dokunulmaz; yalnız APP1 bölümü yeniden kurulur.
//   read(buf) → { date: 'yyyy:MM:dd HH:mm:ss' | null, ms (yerel saat UTC sayılmış), subsec, lat, lon, alt, orientation, width, height, thumb }
//   writeGps(buf, { lat, lon, alt, ms }) → yeni Buffer

const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
const fail = (m) => { throw Object.assign(new Error(m), { code: 'bad_image' }); };

function segments(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) fail('JPEG değil');
  const out = []; let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) break; const m = b[p + 1]; if (m === 0xff) { p++; continue; }
    if (m === 0xda || m === 0xd9) break; const len = b.readUInt16BE(p + 2); if (len < 2 || p + 2 + len > b.length) break;
    out.push({ marker: m, start: p, end: p + 2 + len }); p += 2 + len;
  }
  return out;
}
const isExif = (b, s) => s.marker === 0xe1 && b.toString('latin1', s.start + 4, s.start + 10) === 'Exif\0\0';

function tiff(t) {
  const le = t.toString('latin1', 0, 2) === 'II'; if (!le && t.toString('latin1', 0, 2) !== 'MM') return null;
  const u16 = (o) => (o + 2 <= t.length ? (le ? t.readUInt16LE(o) : t.readUInt16BE(o)) : 0); const u32 = (o) => (o + 4 <= t.length ? (le ? t.readUInt32LE(o) : t.readUInt32BE(o)) : 0);
  if (u16(2) !== 42) return null;
  const ifd = (o) => { const e = new Map(); if (!o || o + 2 > t.length) return { e, next: 0 }; const n = u16(o); for (let i = 0; i < n; i++) { const q = o + 2 + i * 12; if (q + 12 > t.length) break; const type = u16(q + 2); const count = u32(q + 4); const size = (SIZE[type] || 1) * count; e.set(u16(q), { type, count, off: size <= 4 ? q + 8 : u32(q + 8), size, at: q }); } return { e, next: u32(o + 2 + n * 12), off: o, n }; };
  const str = (x) => (x && x.off + x.count <= t.length ? t.toString('latin1', x.off, x.off + x.count).replace(/\0.*$/s, '') : null);
  const rat = (x) => (x ? Array.from({ length: Math.min(x.count, 4) }, (_, i) => { const d = u32(x.off + i * 8 + 4); return d ? u32(x.off + i * 8) / d : 0; }) : null);
  return { le, u16, u32, ifd, str, rat, first: u32(4) };
}
const parseDate = (s) => { const m = /^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(s || ''); return m && Number(m[1]) > 1900 ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null; };

function read(b) {
  let t = null; const r = { date: null, ms: null, lat: null, lon: null, alt: null, orientation: 1, width: 0, height: 0, thumb: null };
  if (b[0] === 0xff && b[1] === 0xd8) { for (const s of segments(b)) { if (!t && isExif(b, s)) t = b.subarray(s.start + 10, s.end); if (s.marker >= 0xc0 && s.marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(s.marker)) { r.height = b.readUInt16BE(s.start + 5); r.width = b.readUInt16BE(s.start + 7); } } } else t = b; // TIFF dosyası baştan TIFF'tir
  const T = t && t.length > 8 ? tiff(t) : null; if (!T) return r;
  const i0 = T.ifd(T.first); const ex = i0.e.get(0x8769); const E = ex ? T.ifd(T.u32(ex.off)) : { e: new Map() }; const gp = i0.e.get(0x8825); const G = gp ? T.ifd(T.u32(gp.off)) : null;
  r.orientation = i0.e.has(0x112) ? T.u16(i0.e.get(0x112).off) : 1;
  const d = T.str(E.e.get(0x9003)) || T.str(E.e.get(0x9004)) || T.str(i0.e.get(0x132)); r.date = d || null; r.ms = parseDate(d);
  const ss = T.str(E.e.get(0x9291)) || T.str(E.e.get(0x9290)); if (r.ms !== null && ss && /^\d+/.test(ss)) r.ms += Number(`0.${/^\d+/.exec(ss)[0]}`) * 1000;
  if (G) { const dms = (k) => { const v = T.rat(G.e.get(k)); return v && v.length >= 3 ? v[0] + v[1] / 60 + v[2] / 3600 : null; }; const la = dms(2); const lo = dms(4); if (la !== null && lo !== null) { r.lat = T.str(G.e.get(1)) === 'S' ? -la : la; r.lon = T.str(G.e.get(3)) === 'W' ? -lo : lo; } const a = T.rat(G.e.get(6)); if (a) { const x = G.e.get(5); r.alt = x && t[x.off] === 1 ? -a[0] : a[0]; } }
  if (i0.next) { const I1 = T.ifd(i0.next); const o = I1.e.get(0x201); const l = I1.e.get(0x202); if (o && l) { const s = T.u32(o.off); const n = T.u32(l.off); if (n > 100 && s + n <= t.length) r.thumb = Buffer.from(t.subarray(s, s + n)); } }
  return r;
}

// Var olan TIFF bloğunun sonuna yeni IFD0 ve GPS dizini eklenir; eski içerik (MakerNote dahil) yerinde kalır
function writeGps(b, { lat, lon, alt, ms = null }) {
  const segs = segments(b); const s = segs.find((x) => isExif(b, x)); let t = s ? Buffer.from(b.subarray(s.start + 10, s.end)) : Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]); let T = tiff(t);
  if (!T) { t = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]); T = tiff(t); }
  if (t.length & 1) t = Buffer.concat([t, Buffer.alloc(1)]);
  const w16 = (v) => { const o = Buffer.alloc(2); if (T.le) o.writeUInt16LE(v); else o.writeUInt16BE(v); return o; }; const w32 = (v) => { const o = Buffer.alloc(4); if (T.le) o.writeUInt32LE(v >>> 0); else o.writeUInt32BE(v >>> 0); return o; };
  const rats = (l) => Buffer.concat(l.flatMap(([n, d]) => [w32(Math.round(n)), w32(d)])); const dms = (v) => { let x = Math.round(Math.abs(v) * 3600 * 1e5); const sec = x % (60 * 1e5); x = (x - sec) / (60 * 1e5); return rats([[Math.floor(x / 60), 1], [x % 60, 1], [sec, 1e5]]); };
  const ent = [[0, 1, 4, Buffer.from([2, 3, 0, 0])], [1, 2, 2, Buffer.from([lat < 0 ? 83 : 78, 0, 0, 0])], [2, 5, 3, dms(lat)], [3, 2, 2, Buffer.from([lon < 0 ? 87 : 69, 0, 0, 0])], [4, 5, 3, dms(lon)], [5, 1, 1, Buffer.from([alt < 0 ? 1 : 0, 0, 0, 0])], [6, 5, 1, rats([[Math.abs(alt) * 1000, 1000]])]];
  if (ms !== null) { const d = new Date(ms); ent.push([7, 5, 3, rats([[d.getUTCHours(), 1], [d.getUTCMinutes(), 1], [d.getUTCSeconds() * 1000 + d.getUTCMilliseconds(), 1000]])]); }
  ent.push([18, 2, 7, Buffer.from('WGS-84\0\0', 'latin1')]); if (ms !== null) ent.push([29, 2, 11, Buffer.from(`${new Date(ms).toISOString().slice(0, 10).replace(/-/g, ':')}\0\0`, 'latin1')]);
  const build = (list, base, next) => { const head = 2 + list.length * 12 + 4; let off = base + head; const rows = []; const data = []; for (const [tag, type, count, v] of list) { rows.push(w16(tag), w16(type), w32(count)); if (v.length <= 4) rows.push(Buffer.concat([v, Buffer.alloc(4 - v.length)])); else { rows.push(w32(off)); data.push(v); off += v.length; } } return Buffer.concat([w16(list.length), ...rows, w32(next), ...data]); };
  const i0 = T.ifd(T.first); const gpsAt = t.length; const gps = build(ent, gpsAt, 0); const at = gpsAt + gps.length + (gps.length & 1);
  const list = [...i0.e].filter(([k]) => k !== 0x8825).map(([k, x]) => [k, x.type, x.count, Buffer.from(t.subarray(x.at + 8, x.at + 12))]); list.push([0x8825, 4, 1, w32(gpsAt)]); list.sort((x, y) => x[0] - y[0]);
  const ifd = build(list, at, i0.next); const out = Buffer.concat([t, gps, Buffer.alloc(gps.length & 1), ifd]); w32(at).copy(out, 4);
  if (out.length + 8 > 65535) fail('EXIF bölümü sığmıyor');
  const len = Buffer.alloc(2); len.writeUInt16BE(out.length + 8); const seg = Buffer.concat([Buffer.from([0xff, 0xe1]), len, Buffer.from('Exif\0\0', 'latin1'), out]);
  if (s) return Buffer.concat([b.subarray(0, s.start), seg, b.subarray(s.end)]);
  const j = segs.length && segs[0].marker === 0xe0 ? segs[0].end : 2; return Buffer.concat([b.subarray(0, j), seg, b.subarray(j)]);
}

module.exports = { read, writeGps, segments, parseDate };
