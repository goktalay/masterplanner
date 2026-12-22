'use strict';

// NMEA 0183: sağlama toplamı, cümle üretimi (SerialOutputNMEA.cs) ve akış çözümü (FollowMe.cs / MovingBase.cs)
const { wrap360 } = require('./geo');

function checksum(body) { let c = 0; for (let i = 0; i < body.length; i++) c ^= body.charCodeAt(i) & 0xff; return c.toString(16).toUpperCase().padStart(2, '0'); }
const sentence = (body) => `$${body}*${checksum(body)}\r\n`;

const fin = (v, d = 0) => (Number.isFinite(v) ? v : d);
const p2 = (n) => String(n).padStart(2, '0');
// Derece → ddmm.mmmmm (yuvarlamada 60 dakikaya taşma önlenir)
function dm(v, width, dec) {
  const a = Math.abs(v); let d = Math.floor(a); let m = Number(((a - d) * 60).toFixed(dec)); if (m >= 60) { d++; m -= 60; }
  return `${String(d).padStart(width, '0')}${m.toFixed(dec).padStart(dec + 3, '0')}`;
}
const TYPES = ['GGA', 'GLL', 'HDG', 'HDT', 'VTG', 'RMC', 'GSA', 'HOM', 'RPY'];
const DEFAULT_TYPES = ['GGA', 'GLL', 'HDG', 'VTG', 'RMC', 'HOM', 'RPY'];

// tm: araç telemetrisi, o: { types, date, course, geoid, declination }
function generate(tm, o = {}) {
  const want = new Set(o.types || DEFAULT_TYPES); const t = o.date || new Date();
  const time = `${p2(t.getUTCHours())}${p2(t.getUTCMinutes())}${p2(t.getUTCSeconds())}.${String(t.getUTCMilliseconds()).padStart(3, '0')}`;
  const fixed = fin(tm.gpsFix) >= 3; const la = fin(tm.lat); const lo = fin(tm.lon);
  const ns = la < 0 ? 'S' : 'N'; const ew = lo < 0 ? 'W' : 'E'; const lat = `${dm(la, 2, 5)},${ns}`; const lon = `${dm(lo, 3, 5)},${ew}`;
  const hdg = wrap360(fin(tm.heading, fin(tm.yaw))); const gs = fin(tm.groundspeed); const course = wrap360(fin(o.course, hdg)); const dec = Number.isFinite(o.declination) ? o.declination : null;
  const q = !fixed ? 0 : tm.gpsFix === 6 ? 4 : tm.gpsFix === 5 ? 5 : tm.gpsFix === 4 ? 2 : 1;
  const out = [];
  if (want.has('GGA')) out.push(`GPGGA,${time},${lat},${lon},${q},${p2(fin(tm.sats))},${fin(tm.hdop, 99.9).toFixed(1)},${fin(tm.altMsl).toFixed(2)},M,${fin(o.geoid).toFixed(1)},M,,`);
  if (want.has('GLL')) out.push(`GPGLL,${lat},${lon},${time},${fixed ? 'A' : 'V'},${fixed ? 'A' : 'N'}`);
  // HDG: manyetik yön + sapma. Sapma bilinmiyorsa araçtaki gerçek yön, sıfır sapmayla verilir (Mission Planner gibi)
  if (want.has('HDG')) out.push(`GPHDG,${wrap360(hdg - fin(dec)).toFixed(1)},0,E,${Math.abs(fin(dec)).toFixed(1)},${fin(dec) < 0 ? 'W' : 'E'}`);
  if (want.has('HDT')) out.push(`GPHDT,${hdg.toFixed(1)},T`);
  if (want.has('VTG')) out.push(`GPVTG,${course.toFixed(1)},T,${wrap360(course - fin(dec)).toFixed(1)},M,${(gs * 1.943844).toFixed(1)},N,${(gs * 3.6).toFixed(1)},K,${fixed ? 'A' : 'N'}`);
  if (want.has('RMC')) out.push(`GPRMC,${time},${fixed ? 'A' : 'V'},${lat},${lon},${(gs * 1.943844).toFixed(1)},${course.toFixed(1)},${p2(t.getUTCDate())}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCFullYear() % 100)},${Math.abs(fin(dec)).toFixed(1)},${fin(dec) < 0 ? 'W' : 'E'},${fixed ? 'A' : 'N'}`);
  if (want.has('GSA')) out.push(`GPGSA,A,${fixed ? 3 : 1},,,,,,,,,,,,,${fin(tm.hdop, 99.9).toFixed(1)},${fin(tm.hdop, 99.9).toFixed(1)},${fin(tm.hdop, 99.9).toFixed(1)}`);
  if (want.has('HOM') && o.home && Number.isFinite(tm.homeLat)) out.push(`GPHOM,${time},${dm(tm.homeLat, 2, 5)},${tm.homeLat < 0 ? 'S' : 'N'},${dm(tm.homeLon, 3, 5)},${tm.homeLon < 0 ? 'W' : 'E'},${fin(tm.homeAlt).toFixed(2)},M,`);
  if (want.has('RPY')) out.push(`GPRPY,${fin(tm.roll).toFixed(5)},${fin(tm.pitch).toFixed(5)},${fin(tm.yaw).toFixed(5)},`);
  return out.map(sentence);
}

const deg = (v, hemi) => { if (!v) return NaN; const dot = v.indexOf('.') < 0 ? v.length : v.indexOf('.'); const x = Number(v.slice(0, dot - 2)) + Number(v.slice(dot - 2)) / 60; return /[SW]/.test(hemi) ? -x : x; };
const num = (v) => (v === '' || v === undefined ? NaN : Number(v));
// Tek satır → { type, talker, ok (sağlama), … } | null
function parseLine(line) {
  const m = /\$([A-Z0-9]{3,8}),([^*\r\n]*)(?:\*([0-9A-Fa-f]{2}))?/.exec(line);
  if (!m) return null;
  const good = m[3] ? checksum(`${m[1]},${m[2]}`) === m[3].toUpperCase() : false;
  const id = m[1]; const type = id.startsWith('P') ? id : id.slice(-3); const f = m[2].split(',');
  const r = { type, talker: id.startsWith('P') ? 'P' : id.slice(0, -3), ok: good, expected: checksum(`${m[1]},${m[2]}`), given: m[3] || '' };
  if (type === 'GGA') Object.assign(r, { time: f[0], lat: deg(f[1], f[2]), lon: deg(f[3], f[4]), fix: num(f[5]) || 0, sats: num(f[6]), hdop: num(f[7]), alt: num(f[8]), geoid: num(f[10]) });
  else if (type === 'RMC') Object.assign(r, { time: f[0], valid: f[1] === 'A', lat: deg(f[2], f[3]), lon: deg(f[4], f[5]), speed: num(f[6]) / 1.943844, course: num(f[7]), date: f[8] });
  else if (type === 'GLL') Object.assign(r, { lat: deg(f[0], f[1]), lon: deg(f[2], f[3]), time: f[4], valid: f[5] === 'A' });
  else if (type === 'VTG') Object.assign(r, { course: num(f[0]), speed: num(f[4]) / 1.943844 });
  else if (type === 'HDT') r.heading = num(f[0]);
  else if (type === 'HDG') { r.heading = num(f[0]); r.variation = num(f[3]) * (f[4] === 'W' ? -1 : 1); }
  else if (type === 'GSA') Object.assign(r, { fixType: num(f[1]), pdop: num(f[14]), hdop: num(f[15]), vdop: num(f[16]) });
  else if (type === 'GSV') { r.inView = num(f[2]); r.sv = []; for (let i = 3; i + 3 < f.length; i += 4) if (f[i]) r.sv.push({ prn: num(f[i]), el: num(f[i + 1]), az: num(f[i + 2]), snr: num(f[i + 3]) }); }
  return r;
}
// Bayt akışını satırlara böler
class LineReader {
  constructor(onLine, max = 1024) { this.buf = ''; this.onLine = onLine; this.max = max; }

  push(chunk) {
    this.buf += Buffer.isBuffer(chunk) ? chunk.toString('latin1') : chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) { const l = this.buf.slice(0, i).replace(/\r$/, ''); this.buf = this.buf.slice(i + 1); if (l) this.onLine(l); }
    if (this.buf.length > this.max) this.buf = this.buf.slice(-this.max);
  }
}
module.exports = { checksum, sentence, generate, parseLine, LineReader, TYPES, DEFAULT_TYPES, dm };
