'use strict';

// ArduPilot @PARAM/param.pck biçimi (Mission Planner ExtLibs/ArduPilot/parampck.cs karşılığı)
//   unpack(buf) → { total, params: [{ name, value, type (MAV_PARAM_TYPE), def }] } | null
//   pack(params, { defaults, boundary }) → Buffer (benzetimci ve sınama için)
// Başlık: u16 sihir (0x671b / varsayılanlarla 0x671c), u16 sayı, u16 toplam. Parametre: tür:4 | bayrak:4, ortak ad:4 | ad boyu-1:4, ad, değer[, varsayılan]
// Sıfır baytlar dolgudur: değer alanı okuma paketinin sınırını aşmasın diye araya konur.

const MAGIC = 0x671b;
const MAGIC_DEFAULTS = 0x671c;
const T = { // AP_Param türü -> boy, okuma, MAV_PARAM_TYPE
  1: { size: 1, mav: 2, read: (b, o) => b.readInt8(o), write: (b, o, v) => b.writeInt8(v, o) },
  2: { size: 2, mav: 4, read: (b, o) => b.readInt16LE(o), write: (b, o, v) => b.writeInt16LE(v, o) },
  3: { size: 4, mav: 6, read: (b, o) => b.readInt32LE(o), write: (b, o, v) => b.writeInt32LE(v, o) },
  4: { size: 4, mav: 9, read: (b, o) => b.readFloatLE(o), write: (b, o, v) => b.writeFloatLE(v, o) },
};
const AP_OF_MAV = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3, 9: 4 };

function unpack(buf) {
  if (!buf || buf.length < 6) return null;
  const magic = buf.readUInt16LE(0);
  if (magic !== MAGIC && magic !== MAGIC_DEFAULTS) return null;
  const withDefaults = magic === MAGIC_DEFAULTS;
  const count = buf.readUInt16LE(2); const total = buf.readUInt16LE(4);
  const params = [];
  let i = 6; let last = '';
  try {
    for (;;) {
      while (i < buf.length && buf[i] === 0) i++;
      if (i >= buf.length) break;
      const t = T[buf[i] & 15]; const flags = buf[i] >> 4; i++;
      if (!t) return null;
      const common = buf[i] & 15; const len = (buf[i] >> 4) + 1; i++;
      if (i + len + t.size > buf.length || common > last.length) return null;
      const name = last.slice(0, common) + buf.toString('latin1', i, i + len);
      i += len; last = name;
      const value = t.read(buf, i); i += t.size;
      let def = null;
      if (withDefaults) { if (flags & 1) { def = t.read(buf, i); i += t.size; } else def = value; }
      params.push({ name, value, type: t.mav, def });
    }
  } catch { return null; }
  if (params.length !== count || params.length > total) return null;
  return { total, withDefaults, params };
}

function pack(params, { defaults = null, boundary = 0 } = {}) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(defaults ? MAGIC_DEFAULTS : MAGIC, 0); head.writeUInt16LE(params.length, 2); head.writeUInt16LE(params.length, 4);
  const out = [head]; let at = 6; let last = '';
  for (const p of params) {
    const ap = AP_OF_MAV[p.type] || 4; const t = T[ap];
    let common = 0; while (common < 15 && common < last.length && common < p.name.length - 1 && last[common] === p.name[common]) common++;
    const rest = Buffer.from(p.name.slice(common), 'latin1');
    const d = defaults && defaults.has(p.name) ? defaults.get(p.name) : p.value;
    const diff = defaults && d !== p.value;
    const b = Buffer.alloc(2 + rest.length + t.size * (diff ? 2 : 1));
    b[0] = ap | (diff ? 16 : 0); b[1] = common | ((rest.length - 1) << 4); rest.copy(b, 2);
    t.write(b, 2 + rest.length, p.value); if (diff) t.write(b, 2 + rest.length + t.size, d);
    if (boundary) { const from = (at + 2 + rest.length) % boundary; const end = from + b.length - 2 - rest.length; if (end > boundary) { const pad = boundary - (at % boundary); out.push(Buffer.alloc(pad)); at += pad; } }
    out.push(b); at += b.length; last = p.name;
  }
  return Buffer.concat(out);
}

module.exports = { unpack, pack, MAGIC, MAGIC_DEFAULTS };
