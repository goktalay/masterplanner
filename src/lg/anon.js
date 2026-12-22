'use strict';

// Kaydı paylaşmak için anonimleştirme: bütün enlem/boylamlar aynı miktarda kaydırılır, kimlik ve gizli alanlar silinir; sonuç YENİ dosyadır.
// Kaynak: Mission Planner Plugins/AnonymizeBinlogPlugin.cs (.bin, yerinde ikili düzeltme) ve ExtLibs/Utilities/Privacy.cs (.tlog, .log).
// Mission Planner'dan fazlası: görev ve komut koordinatları, seri numaraları, kimlik iletileri, imza anahtarı; içeriği denetlenemeyen
// ham veri iletileri (RTCM baz konumu taşır, dosya aktarımı, seri köprü…) ve bozuk baytlar yeni dosyaya hiç alınmaz.
//   anonymize(dosya, çıktı, { lat, lng }, { onProgress }) → { path, lat, lng, moved, cleared, dropped }

const fs = require('fs');
const { FORMAT } = require('./dflog');
const { eachFrame } = require('./tlog');
const { detect } = require('./open');
const { eachRecord } = require('./dfraw');
const { COMMANDS, crcX25 } = require('../mav/mavlink');

const fail = (code, m) => Object.assign(new Error(m || code), { code });
// Eklentideki gibi ±0,5…2 derece
const randomOffset = (rnd = Math.random) => (rnd() * 1.5 + 0.5) * (rnd() < 0.5 ? -1 : 1);
const shift = (v, d, lim) => { let x = v + d; if (lim === 90) x = Math.max(-90, Math.min(90, x)); else if (x > 180) x -= 360; else if (x < -180) x += 360; return x; };

// Kart kimliği metinde "0031002A 3131510A 30373237" biçiminde geçer
const UID = /\b[0-9A-Fa-f]{8} [0-9A-Fa-f]{8} [0-9A-Fa-f]{8}\b/g;
const cleanText = (s) => s.replace(UID, '00000000 00000000 00000000');
// Konum tutan parametreler (SIM_OPOS_LAT, AHRS_ORIG_LON…) ve kart seri numarası
const paramRule = (n) => (/_LAT$/.test(n) ? 'lat' : /_(LNG|LON)$/.test(n) ? 'lng' : n === 'BRD_SERIAL_NUM' ? 'zero' : null);
const paramValue = (rule, v, o) => (v === 0 || !Number.isFinite(v) ? v : rule === 'zero' ? 0 : Math.abs(v) <= 180 ? shift(v, o[rule], rule === 'lat' ? 90 : 180) : Math.round(shift(v / 1e7, o[rule], rule === 'lat' ? 90 : 180) * 1e7));

// ---- DataFlash ----
const LAT = new Set(['lat', 'hlat', 'dlat', 'oalat', 'dlt', 'olt', 'elat', 'olat', 'clat', 'trlat', 'wplat', 'rlat', 'tp_lat']);
const LNG = new Set(['lng', 'lon', 'hlon', 'hlng', 'dlng', 'oalng', 'dlg', 'olg', 'elng', 'olng', 'clng', 'trlng', 'wplng', 'rlng', 'tp_lng']);
const coordOf = (col, fmt) => { const c = col.toLowerCase(); if (LAT.has(c)) return 'lat'; if (LNG.has(c)) return 'lng'; if (fmt === 'L') { if (/lat|lt/.test(c)) return 'lat'; if (/lng|lon|lg/.test(c)) return 'lng'; } return null; };
// Ham uydu gözlemi konumu ele verir; FILE karttaki dosyaların kopyasıdır; AIS iletileri başka biçimde konum ve kimlik taşır
const DROP_DF = /^(GRAW|GRXH|GRXS|SBRH|SBRM|SBRE|FILE|AIS.)$/;

function dfPlan(def, units) {
  if (DROP_DF.test(def.name)) return 'drop'; const out = []; let off = 3; const cols = def.columns;
  for (let i = 0; i < def.format.length; i++) {
    const f = FORMAT[def.format[i]]; if (!f) break; const col = cols[i] || ''; const u = units && units[i]; const w = u === 'D' ? 'lat' : u === 'U' ? 'lng' : coordOf(col, def.format[i]);
    if (f[0] === 'str') { if (def.name === 'MSG') out.push({ k: 'text', off, len: f[1] }); } else if (w && 'LIifd'.includes(def.format[i])) out.push({ k: w, off, fmt: def.format[i] }); else if (/^ICAO/i.test(col)) out.push({ k: 'zero', off, len: f[1] });
    off += f[1];
  }
  if (def.name === 'PARM') { let o = 3; const p = {}; for (let i = 0; i < def.format.length; i++) { p[cols[i]] = { off: o, fmt: def.format[i], len: FORMAT[def.format[i]][1] }; o += p[cols[i]].len; } if (p.Name && p.Value) out.push({ k: 'param', name: p.Name, vals: [p.Value, p.Default].filter((x) => x && (x.fmt === 'f' || x.fmt === 'd')) }); }
  return out.length ? out : null;
}
const rd = (b, o, f) => (f === 'f' ? b.readFloatLE(o) : f === 'd' ? b.readDoubleLE(o) : f === 'I' ? b.readUInt32LE(o) | 0 : b.readInt32LE(o));
function wr(b, o, f, v) { if (f === 'f') b.writeFloatLE(v, o); else if (f === 'd') b.writeDoubleLE(v, o); else b.writeInt32LE(Math.round(v), o); }
function moveAt(b, o, fmt, k, off, stat) {
  const v = rd(b, o, fmt); if (!v || !Number.isFinite(v)) return; const real = fmt === 'd' || (fmt === 'f' && Math.abs(v) <= 1000); const g = real ? v : v / 1e7; const lim = k === 'lat' ? 90 : 180;
  if (Math.abs(g) > lim) return; // "bilinmiyor" işareti (INT32_MAX) olduğu gibi kalır
  wr(b, o, fmt, real ? shift(g, off[k], lim) : shift(g, off[k], lim) * 1e7); stat.moved++;
}

async function bin(file, put, off, stat, onProgress) {
  // İlk geçiş: biçimler ve birimler (FMTU kaydı biçimden sonra gelebilir)
  const units = new Map(); const formats = new Map(); let fmtu = null;
  await eachRecord(file, (type, b, p, len, def) => { if (type === 128) { const d = def; formats.set(d.type, d); if (d.name === 'FMTU') fmtu = d.type; } else if (type === fmtu) { units.set(b[p + 11], b.toString('latin1', p + 12, p + 28)); } }, { onProgress: (q) => onProgress && onProgress(q / 2) });
  if (!formats.size) throw fail('bad_log'); const plans = new Map(); for (const [t, d] of formats) if (!/^(FMT|FMTU|MULT|UNIT)$/.test(d.name)) plans.set(t, dfPlan(d, units.get(t)));
  const r = await eachRecord(file, (type, b, p, len) => {
    const pl = plans.get(type); if (pl === 'drop') { stat.dropped++; return; } const rec = Buffer.from(b.subarray(p, p + len));
    if (pl) for (const x of pl) {
      if (x.k === 'text') { const e = rec.indexOf(0, x.off); const end = e < 0 || e > x.off + x.len ? x.off + x.len : e; const s = rec.toString('latin1', x.off, end); const c = cleanText(s); if (c !== s) { rec.write(c, x.off, 'latin1'); stat.cleared++; } } else if (x.k === 'zero') { rec.fill(0, x.off, x.off + x.len); stat.cleared++; } else if (x.k === 'param') { const e = rec.indexOf(0, x.name.off); const rule = paramRule(rec.toString('latin1', x.name.off, e < 0 ? x.name.off + 16 : Math.min(e, x.name.off + 16))); if (rule) { for (const v of x.vals) { const a = rd(rec, v.off, v.fmt); wr(rec, v.off, v.fmt, paramValue(rule, a, off)); } if (rule === 'zero') stat.cleared++; else stat.moved++; } } else moveAt(rec, x.off, x.fmt, x.k, off, stat);
    }
    put(rec);
  }, { onProgress: (q) => onProgress && onProgress(0.5 + q / 2) });
  stat.dropped += r.garbage ? 1 : 0;
}

// Metin kayıt: değerler derece olarak yazılıdır
async function text(file, put, off, stat, onProgress) {
  const defs = new Map(); const size = fs.statSync(file).size; let done = 0; let rest = ''; const dec = new (require('string_decoder').StringDecoder)('latin1');
  const line = (l) => {
    const s = l.replace(/\r$/, ''); if (!s.trim()) return; const it = s.split(','); const name = it[0].trim();
    if (name === 'FMT') { const f = (it[4] || '').trim(); const c = it.slice(5).map((q) => q.trim()); defs.set((it[3] || '').trim(), c.map((q, i) => (/^ICAO/i.test(q) ? 'zero' : coordOf(q, f[i])))); if (DROP_DF.test((it[3] || '').trim())) return; put(`${s}\r\n`); return; }
    if (DROP_DF.test(name) || !defs.has(name)) { stat.dropped++; return; }
    if (name === 'MSG') { const c = cleanText(s); if (c !== s) stat.cleared++; put(`${c}\r\n`); return; }
    const set = (i, v) => { it[i] = it[i].replace(/\S.*$/, '') + v; };
    if (name === 'PARM') { const i = it.findIndex((q) => paramRule(q.trim())); if (i > 0) { const rule = paramRule(it[i].trim()); for (let k = i + 1; k < it.length; k++) { const v = Number(it[k]); if (it[k].trim() && Number.isFinite(v)) set(k, String(paramValue(rule, v, off))); } if (rule === 'zero') stat.cleared++; else stat.moved++; } } else defs.get(name).forEach((k, i) => { if (!k || it[i + 1] === undefined) return; const v = Number(it[i + 1]); if (k === 'zero') { set(i + 1, '0'); stat.cleared++; return; } if (!v || !Number.isFinite(v)) return; const lim = k === 'lat' ? 90 : 180; const big = Math.abs(v) > 1000; const g = big ? v / 1e7 : v; if (Math.abs(g) > lim) return; const n = shift(g, off[k], lim); set(i + 1, big ? String(Math.round(n * 1e7)) : n.toFixed(7)); stat.moved++; });
    put(`${it.join(',')}\r\n`);
  };
  for await (const c of fs.createReadStream(file, { highWaterMark: 4 * 1048576 })) { const l = (rest + dec.write(c)).split('\n'); rest = l.pop(); l.forEach(line); done += c.length; if (onProgress) onProgress(done / size); }
  if (rest) line(rest); if (!defs.size) throw fail('bad_log');
}

// ---- Telemetri ----
const DROP_MSG = new Set(['GPS_RTCM_DATA', 'GPS_INJECT_DATA', 'SERIAL_CONTROL', 'FILE_TRANSFER_PROTOCOL', 'LOG_DATA', 'REMOTE_LOG_DATA_BLOCK', 'ENCAPSULATED_DATA', 'TUNNEL', 'V2_EXTENSION', 'AUTH_KEY', 'SETUP_SIGNING', 'WIFI_CONFIG_AP', 'AIRLINK_AUTH', 'CHANGE_OPERATOR_CONTROL', 'OPEN_DRONE_ID_MESSAGE_PACK', 'OPEN_DRONE_ID_AUTHENTICATION', 'DATA16', 'DATA32', 'DATA64', 'DATA96']);
const ID_FIELD = /^(uid2?|flight_uuid|serial_number|callsign|ICAO|ICAO_address|MMSI|registration|uas_id|id_or_mac|operator_id)$/i;
const LAT_FIELD = /^(lat|latitude|lat_int|lat_camera|lat_image|gpsLat)$|_(lat|latitude)$/; const LNG_FIELD = /^(lon|lng|longitude|lon_int|lon_camera|lon_image|gpsLon)$|_(lon|lng|longitude)$/;
const GLOBAL = new Set([0, 3, 5, 6, 10, 11]); // MAV_FRAME_GLOBAL…
// 5. ve 6. değeri konum olan komutlar; tanınmayan komut konum taşıyor sayılır
const placeCmd = (id) => { const c = COMMANDS[id]; return !c || /lat/i.test((c.params || [])[4] || ''); };
const tplans = new Map();
function tPlan(def) {
  let p = tplans.get(def.id); if (p !== undefined) return p; const at = (n) => def.fields.find((f) => f.name === n); p = [];
  if (DROP_MSG.has(def.name)) p = 'drop'; else {
    for (const f of def.fields) { const len = f.size * (f.length || 1); const k = LAT_FIELD.test(f.name) ? 'lat' : LNG_FIELD.test(f.name) ? 'lng' : null; if (k && !f.length && (f.type === 'i32' || f.type === 'f32')) p.push({ k, off: f.offset, fmt: f.type === 'f32' ? 'f' : 'i' }); else if (ID_FIELD.test(f.name) || (def.name === 'OPEN_DRONE_ID_SELF_ID' && f.name === 'description') || (def.name === 'AIS_VESSEL' && f.name === 'name')) p.push({ k: 'zero', off: f.offset, len }); }
    if (def.name === 'STATUSTEXT') p.push({ k: 'text', off: at('text').offset, len: at('text').length });
    if (def.name === 'PARAM_VALUE' || def.name === 'PARAM_SET') p.push({ k: 'param', name: at('param_id').offset, off: at('param_value').offset });
    if (/^(MISSION_ITEM|MISSION_ITEM_INT|COMMAND_INT)$/.test(def.name)) p.push({ k: 'xy', x: at('x').offset, y: at('y').offset, fmt: at('x').type === 'f32' ? 'f' : 'i', frame: at('frame').offset, cmd: at('command').offset });
    if (def.name === 'COMMAND_LONG') p.push({ k: 'cmd', cmd: at('command').offset, x: at('param5').offset, y: at('param6').offset });
    if (!p.length) p = null;
  }
  tplans.set(def.id, p); return p;
}
function patchFrame(b, s, e, def, p, n, off, stat) {
  const pl = def ? tPlan(def) : 'drop'; if (pl === 'drop') { stat.dropped++; return null; } const v2 = b[s] === 0xfd; const signed = v2 && (b[s + 2] & 1); if (!pl && !signed) return Buffer.from(b.subarray(s, e));
  // v2 yükün sondaki sıfırları atılmıştır: tam boya açılır, sonra yeniden kısaltılır
  const pay = Buffer.alloc(Math.max(def.length, n)); b.copy(pay, 0, p, p + n);
  for (const x of pl || []) {
    if (x.k === 'zero') { pay.fill(0, x.off, x.off + x.len); stat.cleared++; } else if (x.k === 'text') { const z = pay.indexOf(0, x.off); const end = z < 0 || z > x.off + x.len ? x.off + x.len : z; const t = pay.toString('latin1', x.off, end); const c = cleanText(t); if (c !== t) { pay.write(c, x.off, 'latin1'); stat.cleared++; } } else if (x.k === 'param') { const z = pay.indexOf(0, x.name); const rule = paramRule(pay.toString('latin1', x.name, z < 0 || z > x.name + 16 ? x.name + 16 : z)); if (rule) { pay.writeFloatLE(rule === 'zero' ? 0 : paramValue(rule, pay.readFloatLE(x.off), off), x.off); if (rule === 'zero') stat.cleared++; else stat.moved++; } } else if (x.k === 'xy') { if (GLOBAL.has(pay[x.frame]) && placeCmd(pay.readUInt16LE(x.cmd))) { moveAt(pay, x.x, x.fmt, 'lat', off, stat); moveAt(pay, x.y, x.fmt, 'lng', off, stat); } } else if (x.k === 'cmd') { if (placeCmd(pay.readUInt16LE(x.cmd))) { moveAt(pay, x.x, 'f', 'lat', off, stat); moveAt(pay, x.y, 'f', 'lng', off, stat); } } else moveAt(pay, x.off, x.fmt, x.k, off, stat);
  }
  let m = n; if (v2) { m = pay.length; while (m > 1 && !pay[m - 1]) m--; } const head = v2 ? 10 : 6; const out = Buffer.alloc(head + m + 2); b.copy(out, 0, s, s + head); out[1] = m; if (v2) out[2] &= ~1; // yük değişince imza geçmez: imzasız yazılır
  pay.copy(out, head, 0, m); let c = crcX25(out, 1, head + m); c = crcX25([def.crcExtra], 0, 1, c); out.writeUInt16LE(c, head + m); return out;
}

async function anonymize(file, out, { lat, lng } = {}, { onProgress, rnd } = {}) {
  const off = { lat: Number.isFinite(lat) ? lat : randomOffset(rnd), lng: Number.isFinite(lng) ? lng : randomOffset(rnd) };
  if (Math.abs(off.lat) > 90 || Math.abs(off.lng) > 180) throw fail('bad_range'); if (fs.existsSync(out) && fs.realpathSync(file) === fs.realpathSync(out)) throw fail('same_file');
  const fh = fs.openSync(file, 'r'); const head = Buffer.alloc(512); const n = fs.readSync(fh, head, 0, 512, 0); fs.closeSync(fh); const kind = detect(head.subarray(0, n), file); if (!['bin', 'text', 'tlog'].includes(kind)) throw fail('unsupported');
  const stat = { moved: 0, cleared: 0, dropped: 0 }; const fd = fs.openSync(out, 'w'); let q = []; let qn = 0; const flush = () => { if (qn) { fs.writeSync(fd, Buffer.concat(q)); q = []; qn = 0; } }; const put = (x) => { const b = typeof x === 'string' ? Buffer.from(x, 'latin1') : x; q.push(b); qn += b.length; if (qn > 1048576) flush(); };
  try {
    if (kind === 'bin') await bin(file, put, off, stat, onProgress); else if (kind === 'text') await text(file, put, off, stat, onProgress); else await eachFrame(file, (t, b, s, e, def, p, m) => { const f = patchFrame(b, s, e, def, p, m, off, stat); if (f) { put(Buffer.from(b.subarray(s - 8, s))); put(f); } }, { onProgress });
    flush(); fs.closeSync(fd);
  } catch (err) { try { fs.closeSync(fd); } catch { /* kapalı */ } fs.rmSync(out, { force: true }); throw err; }
  return { path: out, ...off, ...stat };
}
module.exports = { anonymize, randomOffset, shift, cleanText };
