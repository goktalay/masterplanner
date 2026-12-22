'use strict';

// Microdrones indirme hattı satırları (SerialOutputMD.cs). Her satırın sonunda bayt toplamının 1'e tümleyeni (onluk) bulunur.
const D = Math.PI / 180;
const check = (line) => { let s = 0; for (let i = 0; i < line.length; i++) s = (s + line.charCodeAt(i)) & 0xff; return `${line}${s ^ 0xff}\r\n`; };
const f = (v, d = 0) => (Number.isFinite(v) ? v : d);
const s = (v) => String(Number(v.toFixed(6)));
function gpsTime(ms) { const t = ms / 1000 - 315964800; return { week: Math.floor(t / 604800), sec: t % 604800 }; }
// SerialOutputMD.GetGeo: yükseklik 0,0001 ile ölçeklenir (kaynaktaki gibi)
function geo(lat, lon, alt) {
  const a = 6378137; const fl = 1 / 298.257223563; const e = 2 * fl - fl * fl; const h = alt * 0.0001; const p = lat * D; const l = lon * D;
  return { x: (a + h) * Math.cos(p) * Math.cos(l), y: (a + h) * Math.cos(p) * Math.sin(l), z: ((1 - e) * a + h) * Math.sin(p) };
}
function lines(tm, { counter = 0, now = Date.now(), course, mag = {}, temp = 0 } = {}) {
  const g = gpsTime(now); const e = geo(f(tm.lat), f(tm.lon), f(tm.altMsl)); const gs = f(tm.groundspeed); const c = f(course, f(tm.heading)) * D;
  return [
    '#1,28,07,2,1,1,1,2,16000,0,2,',
    `#4,${s(counter / 10)},${s(g.sec)},${g.week},25,`,
    `#5,${s(e.x * 100)},${s(e.y * 100)},${s(e.z * 100)},${s(f(tm.hdop) + 0.01)},${f(tm.sats)},`,
    `#6,${s(gs * Math.sin(c))},${s(gs * Math.cos(c))},${s(f(tm.climb))},2,`,
    `#7,${s(f(tm.roll) * D)},${s(f(tm.pitch) * D)},${s(f(tm.yaw, f(tm.heading)) * D)},`,
    `#8,${s(f(tm.altRel))},${s(f(tm.altRel))},${s(temp)},`,
    `#9,${s(f(mag.x))},${s(f(mag.y))},${s(f(mag.z))},`,
  ].map(check);
}
module.exports = { lines, check, gpsTime, geo };
