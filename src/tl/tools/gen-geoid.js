'use strict';

// EGM96 geoit ızgarasını üretir (src/data/tl-geoid.bin): Mission Planner'ın GeoidHeightsDotNet katsayılarından,
// 0,5° aralıklı 361 × 720 noktada küresel harmonik toplam (GeoidHeights.cs ile aynı formül). Birim: cm, int16 LE.
//   node src/tl/tools/gen-geoid.js <Coef.cs yolu>
const fs = require('fs');
const path = require('path');

const NMAX = 360;
function readCoef(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = {};
  for (const m of src.matchAll(/double\[\]\s+(\w+)\s*=\s*\{([^}]*)\}/g)) out[m[1]] = Float64Array.from(m[2].split(',').map((x) => x.trim()).filter(Boolean).map(Number));
  return out;
}
const rt = new Float64Array(1301); const irt = new Float64Array(1301);
for (let n = 1; n <= 2 * NMAX + 1; n++) { rt[n] = Math.sqrt(n); irt[n] = 1 / rt[n]; }

// Tek enlem için: her m derecesinde boylamdan bağımsız toplamlar önceden alınır, sonra boylamlar ucuzdur
function latitude(c, degLat) {
  const lat = (degLat * Math.PI) / 180; const e2 = 0.00669437999013; const a = 6378137;
  const t1 = Math.sin(lat) ** 2; const n0 = a / Math.sqrt(1 - e2 * t1);
  const xy = n0 * Math.cos(lat); const z = n0 * (1 - e2) * Math.sin(lat);
  const re = Math.hypot(xy, z); const gr = (9.7803253359 * (1 + 0.00193185265246 * t1)) / Math.sqrt(1 - e2 * t1);
  const th = Math.PI / 2 - Math.atan2(z, Math.abs(xy) < 1e-9 ? 1e-9 : xy);
  const ct = Math.cos(th); const st = Math.sin(th); const ar = a / re;
  const H = { hc: new Float64Array(NMAX + 1), hs: new Float64Array(NMAX + 1), cc: new Float64Array(NMAX + 1), cs: new Float64Array(NMAX + 1) };
  let sect = 1; // P(m,m)
  for (let m = 0; m <= NMAX; m++) {
    if (m === 1) sect = st * rt[3]; else if (m > 1) sect = rt[2 * m + 1] * irt[2 * m] * st * sect;
    let p2 = 0; let p1 = sect;
    for (let n = m; n <= NMAX; n++) {
      let p;
      if (n === m) p = sect; else if (n === m + 1) p = rt[2 * m + 3] * ct * sect;
      else p = rt[2 * n + 1] * irt[n + m] * irt[n - m] * (rt[2 * n - 1] * ct * p1 - rt[n + m - 1] * rt[n - m - 1] * irt[2 * n - 3] * p2);
      if (n > m) { p2 = p1; } p1 = p;
      const k = (n * (n + 1)) / 2 + m + 1;
      H.cc[m] += p * c.cc[k]; H.cs[m] += p * c.cs[k];
      if (n >= 2) { const w = ar ** n; H.hc[m] += p * w * c.hc[k]; H.hs[m] += p * w * c.hs[k]; }
    }
  }
  return (degLon) => {
    const lon = (degLon * Math.PI) / 180; let s = 0; let sc = 0;
    for (let m = 0; m <= NMAX; m++) { const co = Math.cos(m * lon); const si = Math.sin(m * lon); s += H.hc[m] * co + H.hs[m] * si; sc += H.cc[m] * co + H.cs[m] * si; }
    return (s * 0.3986004418e15) / (gr * re) + sc / 100 - 0.53;
  };
}
module.exports = { readCoef, latitude };

if (require.main === module) {
  const c = readCoef(process.argv[2]);
  // NGA'nın yayımladığı sınama noktaları
  for (const [la, lo, want] of [[38.628155, 269.779155, -31.628], [-14.621217, 305.021114, -2.969], [46.874319, 102.448729, -43.575], [-23.617446, 133.874712, 15.871], [38.625473, 359.9995, 50.066], [-0.466744, 0.0023, 17.329]]) console.log(la, lo, latitude(c, la)(lo).toFixed(3), want);
  const buf = Buffer.alloc(361 * 720 * 2);
  for (let i = 0; i <= 360; i++) { const f = latitude(c, 90 - i / 2); for (let j = 0; j < 720; j++) buf.writeInt16LE(Math.round(f(j / 2) * 100), (i * 720 + j) * 2); }
  fs.writeFileSync(path.join(__dirname, '../../data/tl-geoid.bin'), buf);
}
