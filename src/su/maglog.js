'use strict';

// Kayıttan pusula verisi: .tlog (RAW_IMU / SCALED_IMU2 / SCALED_IMU3) ve .bin (MAG…) → pusula başına ham örnekler
const { indexTlog } = require('../mav/tlog');
const { MavParser } = require('../mav/mavlink');

const SRC = { RAW_IMU: 0, SCALED_IMU2: 1, SCALED_IMU3: 2 };
const SUFFIX = ['', '2', '3'];

// → { samples: [[ [x,y,z] … ] × 3], throttleUsed }
function fromTlog(buf, { throttle = 30 } = {}) {
  const frames = indexTlog(buf);
  if (!frames.length) throw Object.assign(new Error('su_bad_log'), { code: 'su_bad_log' });
  const parser = new MavParser();
  const cal = [0, 1, 2].map(() => ({ OFS: [0, 0, 0], DIA: [1, 1, 1], ODI: [0, 0, 0], known: false }));
  const list = [[], [], []];
  let use = throttle <= 0;
  for (const r of frames) {
    for (const m of parser.push(buf.subarray(r.start, r.end))) {
      const f = m.fields; if (!f) continue;
      if (m.name === 'VFR_HUD') use = f.throttle >= throttle;
      else if (m.name === 'SENSOR_OFFSETS') { if (!cal[0].param) { cal[0].OFS = [f.mag_ofs_x, f.mag_ofs_y, f.mag_ofs_z]; cal[0].known = true; } }
      else if (m.name === 'PARAM_VALUE') {
        const p = /^COMPASS_(OFS|DIA|ODI)([23]?)_([XYZ])$/.exec(f.param_id);
        if (p) { const c = cal[p[2] ? Number(p[2]) - 1 : 0]; c[p[1]]['XYZ'.indexOf(p[3])] = f.param_value; c.known = true; c.param = true; }
      } else if (m.name in SRC && use) { const i = SRC[m.name]; if (f.xmag || f.ymag || f.zmag) list[i].push([f.xmag, f.ymag, f.zmag]); }
    }
  }
  return { samples: list, cal: cal.map((c, i) => ({ ofs: c.OFS, dia: c.DIA.every((x) => x === 0) ? [1, 1, 1] : c.DIA, odi: c.ODI, known: c.known, suffix: SUFFIX[i] })) };
}

const SIZES = { a: 64, b: 1, B: 1, h: 2, H: 2, i: 4, I: 4, f: 4, d: 8, n: 4, N: 16, Z: 64, c: 2, C: 2, e: 4, E: 4, L: 4, M: 1, q: 8, Q: 8, g: 2 };
const READ = { b: 'readInt8', B: 'readUInt8', M: 'readUInt8', h: 'readInt16LE', c: 'readInt16LE', H: 'readUInt16LE', C: 'readUInt16LE', i: 'readInt32LE', L: 'readInt32LE', e: 'readInt32LE', I: 'readUInt32LE', E: 'readUInt32LE', f: 'readFloatLE', d: 'readDoubleLE' };
const zstr = (b) => { const n = b.indexOf(0); return b.toString('latin1', 0, n < 0 ? b.length : n); };

// Veri kaydı (.bin): MAG, MAG2, MAG3 ya da I alanlı MAG iletilerinden ofsetleri çıkarılmış ham örnekler
function fromBin(buf) {
  const fmt = new Map();
  const list = [[], [], []];
  let p = 0;
  while (p + 3 <= buf.length) {
    if (buf[p] !== 0xa3 || buf[p + 1] !== 0x95) { p++; continue; }
    const id = buf[p + 2];
    if (id === 128) {
      if (p + 89 > buf.length) break;
      const d = { len: buf[p + 4], name: zstr(buf.subarray(p + 5, p + 9)), types: zstr(buf.subarray(p + 9, p + 25)), cols: zstr(buf.subarray(p + 25, p + 89)).split(',') };
      fmt.set(buf[p + 3], d);
      p += 89; continue;
    }
    const d = fmt.get(id);
    if (!d || d.len < 3 || p + d.len > buf.length) { p++; continue; }
    if (/^MAG[23]?$/.test(d.name)) {
      const o = {}; let q = p + 3;
      for (let i = 0; i < d.types.length; i++) { const c = d.types[i]; if (READ[c] && q + SIZES[c] <= p + d.len) o[d.cols[i]] = buf[READ[c]](q); q += SIZES[c] || 0; }
      const i = d.name === 'MAG' ? Number(o.I) || 0 : Number(d.name[3]) - 1;
      const v = [o.MagX - (o.OfsX || 0), o.MagY - (o.OfsY || 0), o.MagZ - (o.OfsZ || 0)];
      if (list[i] && v.every(Number.isFinite) && (o.MagX || o.MagY || o.MagZ)) list[i].push(v);
    }
    p += d.len;
  }
  if (!fmt.size) throw Object.assign(new Error('su_bad_log'), { code: 'su_bad_log' });
  return { samples: list, cal: null };
}

module.exports = { fromTlog, fromBin };
