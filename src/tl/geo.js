'use strict';

// Yer hesapları: uzaklık, yön, öteleme (PointLatLngAlt ile aynı küre formülleri), UTM/MGRS çevirileri, ECEF, EGM96 geoit.
const fs = require('fs');
const path = require('path');

const D = Math.PI / 180;
const R = 6371000;          // PointLatLngAlt.cs yer yarıçapı
const A = 6378137;
const F = 1 / 298.257223563;
const E2 = 2 * F - F * F;

const wrap180 = (a) => { let x = ((a + 180) % 360 + 360) % 360 - 180; if (x === -180 && a > 0) x = 180; return x; };
const wrap360 = (a) => ((a % 360) + 360) % 360;

function distance(a, b) {
  const dLat = (b.lat - a.lat) * D; const dLon = (b.lon - a.lon) * D;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * D) * Math.cos(b.lat * D) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}
function bearing(a, b) {
  const dLon = (b.lon - a.lon) * D;
  return wrap360(Math.atan2(Math.sin(dLon) * Math.cos(b.lat * D), Math.cos(a.lat * D) * Math.sin(b.lat * D) - Math.sin(a.lat * D) * Math.cos(b.lat * D) * Math.cos(dLon)) / D);
}
function newpos(p, brg, dist) {
  const la = p.lat * D; const lo = p.lon * D; const d = dist / R; const t = brg * D;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(t));
  const lo2 = lo + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { ...p, lat: la2 / D, lon: wrap180(lo2 / D) };
}
// Doğu/kuzey ötelemesi (m)
const offset = (p, east, north) => newpos(p, Math.atan2(east, north) / D, Math.hypot(east, north));
function delta(from, to) { const d = distance(from, to); const b = bearing(from, to) * D; return { east: d * Math.sin(b), north: d * Math.cos(b) }; }

// ---- UTM (Karney'in 6. derece serisi; 1 mm altında hata) ----
const K0 = 0.9996;
const n = F / (2 - F);
const AA = (A / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);
const AL = [n / 2 - (2 / 3) * n ** 2 + (5 / 16) * n ** 3 + (41 / 180) * n ** 4, (13 / 48) * n ** 2 - (3 / 5) * n ** 3 + (557 / 1440) * n ** 4, (61 / 240) * n ** 3 - (103 / 140) * n ** 4, (49561 / 161280) * n ** 4];
const BE = [n / 2 - (2 / 3) * n ** 2 + (37 / 96) * n ** 3 - (1 / 360) * n ** 4, (1 / 48) * n ** 2 + (1 / 15) * n ** 3 - (437 / 1440) * n ** 4, (17 / 480) * n ** 3 - (37 / 840) * n ** 4, (4397 / 161280) * n ** 4];
const E = Math.sqrt(E2);
const BANDS = 'CDEFGHJKLMNPQRSTUVWX';

function zoneOf(lat, lon) {
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) return 32;
  if (lat >= 72 && lat <= 84 && lon >= 0 && lon < 42) return lon < 9 ? 31 : lon < 21 ? 33 : lon < 33 ? 35 : 37;
  return Math.min(60, Math.floor((lon + 180) / 6) + 1);
}
function toUtm(lat, lon, zone = zoneOf(lat, lon)) {
  if (!(Math.abs(lat) <= 84)) return null;
  const phi = lat * D; const lam = wrap180(lon - (zone * 6 - 183)) * D;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - E * Math.atanh(E * Math.sin(phi)));
  const xi0 = Math.atan2(t, Math.cos(lam)); const et0 = Math.asinh(Math.sin(lam) / Math.hypot(t, Math.cos(lam)));
  let xi = xi0; let et = et0;
  AL.forEach((a, i) => { const k = 2 * (i + 1); xi += a * Math.sin(k * xi0) * Math.cosh(k * et0); et += a * Math.cos(k * xi0) * Math.sinh(k * et0); });
  return { zone, band: BANDS[Math.min(19, Math.max(0, Math.floor((lat + 80) / 8)))], south: lat < 0, east: 500000 + K0 * AA * et, north: K0 * AA * xi + (lat < 0 ? 10000000 : 0) };
}
function fromUtm({ zone, south, east, north }) {
  const xi1 = (north - (south ? 10000000 : 0)) / (K0 * AA); const et1 = (east - 500000) / (K0 * AA);
  let xi = xi1; let et = et1;
  BE.forEach((b, i) => { const k = 2 * (i + 1); xi -= b * Math.sin(k * xi1) * Math.cosh(k * et1); et -= b * Math.cos(k * xi1) * Math.sinh(k * et1); });
  const tp = Math.sin(xi) / Math.hypot(Math.sinh(et), Math.cos(xi));
  let t = tp; // tan(φ) için Newton
  for (let i = 0; i < 6; i++) {
    const s = Math.sinh(E * Math.atanh((E * t) / Math.hypot(1, t)));
    const ti = t * Math.hypot(1, s) - s * Math.hypot(1, t);
    t += ((tp - ti) / Math.hypot(1, ti)) * ((1 + (1 - E2) * t * t) / ((1 - E2) * Math.hypot(1, t)));
  }
  return { lat: Math.atan(t) / D, lon: wrap180(Math.atan2(Math.sinh(et), Math.cos(xi)) / D + zone * 6 - 183) };
}
const COLS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROWS = ['ABCDEFGHJKLMNPQRSTUV', 'FGHJKLMNPQRSTUVABCDE'];
function toMgrs(lat, lon, digits = 5) {
  const u = toUtm(lat, lon);
  if (!u || lat < -80) return null;
  const c = COLS[(u.zone - 1) % 3][Math.floor(u.east / 100000) - 1]; const r = ROWS[(u.zone - 1) % 2][Math.floor(u.north / 100000) % 20];
  const cut = (v) => String(Math.floor(v % 100000)).padStart(5, '0').slice(0, digits);
  return `${u.zone}${u.band} ${c}${r} ${cut(u.east)} ${cut(u.north)}`;
}
function fromMgrs(text) {
  const m = /^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z])([A-HJ-NP-V])(\d*)$/.exec(String(text).toUpperCase().replace(/\s+/g, ''));
  if (!m || m[5].length % 2 || m[5].length > 10) return null;
  const zone = Number(m[1]); if (zone < 1 || zone > 60) return null;
  const col = COLS[(zone - 1) % 3].indexOf(m[3]); const row = ROWS[(zone - 1) % 2].indexOf(m[4]);
  if (col < 0 || row < 0) return null;
  const k = m[5].length / 2; const s = 10 ** (5 - k);
  const e = (col + 1) * 100000 + (k ? Number(m[5].slice(0, k)) * s : 0); const n0 = row * 100000 + (k ? Number(m[5].slice(k)) * s : 0);
  const south = m[2] < 'N'; const base = toUtm((BANDS.indexOf(m[2]) - 10) * 8 + 0.0001, zone * 6 - 183, zone).north;
  let north = n0; while (north < base - 100000) north += 2000000;
  return fromUtm({ zone, south, east: e, north });
}
function toDms(v, pos, neg) {
  const a = Math.abs(v); let d = Math.floor(a); let m = Math.floor((a - d) * 60); let s = Math.round((a - d - m / 60) * 3600 * 1000) / 1000;
  if (s >= 60) { s = 0; m++; } if (m >= 60) { m = 0; d++; }
  return `${d}° ${String(m).padStart(2, '0')}′ ${s.toFixed(3).padStart(6, '0')}″ ${v < 0 ? neg : pos}`;
}
const toDm = (v, pos, neg) => { const a = Math.abs(v); let d = Math.floor(a); let m = (a - d) * 60; if (m > 59.99999995) { m = 0; d++; } return `${d}° ${m.toFixed(5).padStart(8, '0')}′ ${v < 0 ? neg : pos}`; };

// Serbest metin: ondalık, derece-dakika(-saniye), UTM ("36S 400000 4400000" ya da "36 N …"), MGRS
function parse(text) {
  const s = String(text || '').trim(); if (!s) return null;
  const mg = fromMgrs(s); if (mg) return mg;
  const u = /^(\d{1,2})\s*([C-HJ-NP-Xc-hj-np-x])\s+(\d{6}(?:\.\d+)?)\s*[mE]*[\s,]+(\d{1,8}(?:\.\d+)?)\s*[mN]*$/.exec(s);
  // Bant harfi: yalnız "N" kuzey demektir; "S" MGRS'te kuzey bandıdır (32°–40° K)
  if (u) { const zone = Number(u[1]); if (zone < 1 || zone > 60) return null; const p = fromUtm({ zone, south: u[2].toUpperCase() < 'N', east: Number(u[3]), north: Number(u[4]) }); return ok(p) ? p : null; }
  const parts = s.replace(/[’′']/g, "'").replace(/[”″"]|''/g, '"').toUpperCase();
  const num = parts.match(/-?\d+(?:\.\d+)?/g); if (!num || num.length % 2 || num.length > 6) return null;
  const k = num.length / 2;
  const val = (a) => { const sgn = a[0].startsWith('-') ? -1 : 1; return sgn * (Math.abs(Number(a[0])) + (a[1] ? Number(a[1]) / 60 : 0) + (a[2] ? Number(a[2]) / 3600 : 0)); };
  if (num.slice(1, k).concat(num.slice(k + 1)).some((x) => Number(x) < 0 || Number(x) >= 60)) return null;
  let lat = val(num.slice(0, k)); let lon = val(num.slice(k));
  const l = parts.match(/[NSEW]/g) || [];
  if (l.length === 2) { if (/[EW]/.test(l[0])) [lat, lon] = [lon, lat]; if (l.includes('S')) lat = -Math.abs(lat); if (l.includes('W')) lon = -Math.abs(lon); }
  const p = { lat, lon }; return ok(p) ? p : null;
}
const ok = (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;

function ecef(lat, lon, h) { const s = Math.sin(lat * D); const N = A / Math.sqrt(1 - E2 * s * s); return { x: (N + h) * Math.cos(lat * D) * Math.cos(lon * D), y: (N + h) * Math.cos(lat * D) * Math.sin(lon * D), z: (N * (1 - E2) + h) * s }; }

// ---- EGM96 geoit yüksekliği (WGS84 elipsoidine göre deniz seviyesi, m): 0,5° ızgara, iki yönlü kübik ara değer ----
let grid = null;
function undulation(lat, lon) {
  if (!grid) { const b = fs.readFileSync(path.join(__dirname, '../data/tl-geoid.bin')); grid = new Int16Array(361 * 720); for (let i = 0; i < grid.length; i++) grid[i] = b.readInt16LE(i * 2); }
  const y = (90 - Math.max(-90, Math.min(90, lat))) * 2; const x = wrap360(lon) * 2;
  const i0 = Math.min(359, Math.floor(y)); const j0 = Math.floor(x); const fy = y - i0; const fx = x - j0;
  const at = (i, j) => { let ii = i; let jj = j; if (ii < 0) { ii = -ii; jj += 360; } if (ii > 360) { ii = 720 - ii; jj += 360; } return grid[ii * 720 + (((jj % 720) + 720) % 720)]; };
  const cub = (a, b, c, d, t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  const rows = [-1, 0, 1, 2].map((r) => cub(at(i0 + r, j0 - 1), at(i0 + r, j0), at(i0 + r, j0 + 1), at(i0 + r, j0 + 2), fx));
  return cub(rows[0], rows[1], rows[2], rows[3], fy) / 100;
}

module.exports = { D, wrap180, wrap360, distance, bearing, newpos, offset, delta, toUtm, fromUtm, toMgrs, fromMgrs, toDms, toDm, parse, ecef, undulation };
