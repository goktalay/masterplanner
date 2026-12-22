'use strict';

// Koordinat sistemleri: EPSG numarası, GeoTIFF anahtarları ya da WKT → { fwd(enlem, boylam) → [x, y], inv(x, y) → [enlem, boylam], geo, warn }
// Desteklenen: coğrafi (WGS84 ve ona santimetreler düzeyinde yakın olanlar), Web Mercator, UTM, Transverse Mercator (TUREF/ED50 TM dilimleri dahil).
// ED50 için Molodensky yerine 3 parametreli kayma kullanılır (≈10 m): sonuç warn: 'datum' ile işaretlenir.
const G = require('../fp/geo');

const R = 6378137; const RAD = Math.PI / 180;
const INTL = { a: 6378388, f: 1 / 297 };
const ED50 = [-87, -98, -121];
const fail = (code) => Object.assign(new Error(code), { code });

const geographic = (warn) => ({ geo: true, warn, fwd: (la, lo) => [lo, la], inv: (x, y) => [y, x] });
const mercator = () => ({ geo: false, fwd: (la, lo) => [lo * RAD * R, Math.log(Math.tan(Math.PI / 4 + Math.max(-89.9, Math.min(89.9, la)) * RAD / 2)) * R], inv: (x, y) => [(2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / RAD, x / R / RAD] });
const tm = (pr) => ({ geo: false, fwd: (la, lo) => G.tmForward(la, lo, pr), inv: (x, y) => G.tmInverse(x, y, pr) });
const scaled = (p, u) => (u === 1 ? p : { ...p, fwd: (la, lo) => p.fwd(la, lo).map((v) => v / u), inv: (x, y) => p.inv(x * u, y * u) });

// Elipsoit kaydırma: yer merkezli [dx, dy, dz] ile (yükseklik 0 sayılır)
function shift(la, lo, from, to, d) {
  const e2 = from.f * (2 - from.f); const s = Math.sin(la * RAD); const c = Math.cos(la * RAD); const N = from.a / Math.sqrt(1 - e2 * s * s);
  const x = N * c * Math.cos(lo * RAD) + d[0]; const y = N * c * Math.sin(lo * RAD) + d[1]; const z = N * (1 - e2) * s + d[2];
  const k = to.f * (2 - to.f); const p = Math.hypot(x, y); let ph = Math.atan2(z, p * (1 - k));
  for (let i = 0; i < 4; i++) { const n = to.a / Math.sqrt(1 - k * Math.sin(ph) ** 2); ph = Math.atan2(z + k * n * Math.sin(ph), p); }
  return [ph / RAD, Math.atan2(y, x) / RAD];
}
const WGS = { a: R, f: 1 / 298.257223563 };
const ed50 = (p) => ({ geo: p.geo, warn: 'datum', fwd: (la, lo) => p.fwd(...shift(la, lo, WGS, INTL, ED50.map((v) => -v))), inv: (x, y) => shift(...p.inv(x, y), INTL, WGS, ED50) });

const utm = (z, south, el) => tm({ lon0: z * 6 - 183, lat0: 0, k0: 0.9996, fe: 500000, fn: south ? 1e7 : 0, el });
const zone3 = (lon0, fe = 500000, el) => tm({ lon0, lat0: 0, k0: 1, fe, fn: 0, el });

function fromEpsg(code) {
  const n = Number(code);
  // WGS84, TUREF, ETRS89, NAD83, GDA94/2020, ITRF…: harita gösterimi için aynı sayılır
  if ([4326, 4979, 4258, 4937, 4269, 5252, 4283, 7844, 4148, 4674, 4612, 6668].includes(n)) return geographic();
  if (n === 4230) return ed50(geographic());
  if ([3857, 3785, 900913, 102100, 102113].includes(n)) return mercator();
  if (n > 32600 && n <= 32660) return utm(n - 32600, false);
  if (n > 32700 && n <= 32760) return utm(n - 32700, true);
  if (n >= 25828 && n <= 25838) return utm(n - 25800, false);
  if (n >= 26901 && n <= 26923) return utm(n - 26900, false);
  if (n >= 28346 && n <= 28358) return utm(n - 28300, true);
  if (n >= 7846 && n <= 7859) return utm(n - 7800, true);
  if (n >= 5253 && n <= 5259) return zone3(27 + (n - 5253) * 3);                               // TUREF / TM27…TM45
  if (n >= 5269 && n <= 5275) return zone3(27 + (n - 5269) * 3, (n - 5269 + 9) * 1e6 + 500000);  // TUREF / 3 derecelik dilim 9…15
  if (n >= 23028 && n <= 23038) return ed50(utm(n - 23000, false, INTL));
  if (n >= 2319 && n <= 2325) return ed50(zone3(27 + (n - 2319) * 3, 500000, INTL));             // ED50 / TM27…TM45
  throw fail('projection');
}

const find = (s, re) => (re.exec(s) || [])[1];
function fromWkt(wkt) {
  const s = String(wkt || ''); const par = (...names) => { for (const n of names) { const m = new RegExp(`PARAMETER\\["${n}",\\s*(-?[\\d.eE+-]+)`, 'i').exec(s); if (m) return Number(m[1]); } return 0; };
  if (!/PROJC(S|RS)\[/i.test(s)) { if (/GEOGC(S|RS)\[|GEODCRS\[/i.test(s)) return /European[_ ](Datum[_ ])?1950/i.test(s) ? ed50(geographic()) : geographic(/WGS|ETRS|NAD_?(19)?83|GDA|ITRF|TUREF|GRS|Turkish_National/i.test(s) ? undefined : 'datum'); throw fail('projection'); }
  const sph = /(?:SPHEROID|ELLIPSOID)\["[^"]*",\s*([\d.]+),\s*([\d.]+)/i.exec(s); const el = sph ? { a: Number(sph[1]), f: Number(sph[2]) ? 1 / Number(sph[2]) : 0 } : undefined;
  const units = [...s.replace(/AUTHORITY\[[^\]]*\]|ID\[[^\]]*\]/gi, '').matchAll(/(?:LENGTH)?UNIT\["([^"]*)",\s*([\d.eE+-]+)/gi)].filter((m) => !/deg|rad|unity/i.test(m[1])); const u = units.length ? Number(units[units.length - 1][2]) : 1;
  const kind = find(s, /(?:PROJECTION|METHOD)\["([^"]+)"/i) || ''; const old = /European[_ ](Datum[_ ])?1950/i.test(s); const known = /WGS|ETRS|NAD_?(19)?83|GDA|ITRF|TUREF|GRS|Turkish_National/i.test(s);
  let p;
  if (/Transverse[_ ]Mercator|Gauss[_ ]Kruger/i.test(kind) && !/oblique|south/i.test(kind)) p = tm({ lon0: par('Central_Meridian', 'Longitude of natural origin'), lat0: par('Latitude_Of_Origin', 'Latitude of natural origin'), k0: par('Scale_Factor', 'Scale factor at natural origin') || 1, fe: par('False_Easting', 'False easting') * u, fn: par('False_Northing', 'False northing') * u, el });
  else if (/Popular Visualisation|Pseudo-?_?Mercator|Mercator_Auxiliary_Sphere/i.test(kind) || (/^Mercator/i.test(kind) && /3857|900913|Pseudo-?Mercator|Popular Visualisation|Web_Mercator/i.test(s))) p = mercator();
  else throw fail('projection');
  p = scaled(p, u); return old ? ed50(p) : { ...p, warn: known ? undefined : 'datum' };
}

// GeoTIFF: GeoKeyDirectory + parametreler (kullanıcı tanımlı Transverse Mercator dahil)
function fromGeoKeys(k) {
  const UNIT = { 9001: 1, 9002: 0.3048, 9003: 1200 / 3937 }; const user = (v) => v === undefined || v === 32767;
  if (k[1024] === 2 || (k[1024] === undefined && user(k[3072]) && k[2048])) { if (user(k[2048])) { if (k[2050] === undefined && k[2049] === undefined && k[2057] === undefined) throw fail('projection'); return geographic(/WGS|ETRS|NAD83|GRS/i.test(k[2049] || k[1026] || '') ? undefined : 'datum'); } try { return fromEpsg(k[2048]); } catch { return geographic('datum'); } }
  if (k[1024] !== 1 && k[3072] === undefined) throw fail('no_georef');
  if (!user(k[3072])) { try { return fromEpsg(k[3072]); } catch (e) { if (k[3075] === undefined) throw e; } }
  const u = UNIT[k[3076]] || k[3077] || 1; const n = (...a) => { for (const q of a) if (k[q] !== undefined) return k[q]; return 0; };
  if (k[3075] === 1) { const el = k[2057] && (k[2059] || k[2058]) ? { a: k[2057], f: k[2059] ? 1 / k[2059] : 1 - k[2058] / k[2057] } : k[2048] === 4230 ? INTL : undefined; const p = scaled(tm({ lon0: n(3080, 3084), lat0: n(3081, 3085), k0: n(3092) || 1, fe: n(3082) * u, fn: n(3083) * u, el }), u); return k[2048] === 4230 ? ed50(p) : p; }
  if (k[3075] === 7 && /pseudo|google|web|popular|3857/i.test(`${k[1026]} ${k[3073]}`)) return scaled(mercator(), u);
  if (k[3074] >= 16001 && k[3074] <= 16160) { const z = k[3074] - 16000; return z > 100 ? utm(z - 100, true) : utm(z, false); }
  throw fail('projection');
}

module.exports = { fromEpsg, fromWkt, fromGeoKeys, shift, INTL };
