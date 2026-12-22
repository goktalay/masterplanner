'use strict';
// DSDL (UAVCAN v0 / DroneCAN) çözümleyicisi ve veri türü imzası hesabı.
// Kurallar pyuavcan / dronecan_dsdlc ile aynıdır; üretilmiş C# kodundaki
// imzalarla karşılaştırılarak sınanır (test/hw-can.test.js).

const MASK = 0xFFFFFFFFFFFFFFFFn;
const POLY = 0x42F0E1EBA9EA3693n;

/** CRC-64-WE; `extend` verilirse önceki değerden sürer. */
class Signature {
  constructor(extend) { this.crc = extend === undefined ? MASK : (extend & MASK) ^ MASK; }
  add(bytes) {
    for (const b of bytes) {
      this.crc ^= BigInt(b) << 56n;
      for (let i = 0; i < 8; i++) this.crc = (this.crc & (1n << 63n)) ? ((this.crc << 1n) & MASK) ^ POLY : (this.crc << 1n) & MASK;
    }
    return this;
  }
  get value() { return (this.crc ^ MASK) & MASK; }
}
const le64 = (v) => Array.from({ length: 8 }, (_, i) => Number((v >> BigInt(8 * i)) & 0xFFn));

/** Sabit ifadesi: sayı, 'c' harfi, true/false, basit aritmetik. */
function constant(expr) {
  const s = expr.trim();
  if (s === 'true') return 1;
  if (s === 'false') return 0;
  const ch = /^'(\\?.)'$/.exec(s);
  if (ch) return ch[1].charCodeAt(ch[1].length - 1);
  if (/^[-+]?0x[0-9a-f]+$/i.test(s)) { const n = BigInt(s.replace(/^[-+]/, '')); const v = s[0] === '-' ? -n : n; return Number.isSafeInteger(Number(v)) ? Number(v) : String(v); }
  const pow = /^2\s*\*\*\s*(\d+)$/.exec(s);
  if (pow) return 2 ** Number(pow[1]);
  const n = Number(s);
  return Number.isNaN(n) ? s : n;
}

/** Tür metnini çözer: 'uint8[<=16]', 'truncated uint3', 'uavcan.Timestamp', 'Value' … */
function parseType(text, ns, known) {
  let s = text.trim();
  const arr = /^(.*)\[\s*(<=|<)?\s*(\d+)\s*\]$/.exec(s);
  if (arr) {
    const max = Number(arr[3]) - (arr[2] === '<' ? 1 : 0);
    return { k: arr[2] ? 'dyn' : 'arr', max, of: parseType(arr[1], ns, known) };
  }
  let cast = 'saturated';
  const c = /^(saturated|truncated)\s+(.*)$/.exec(s);
  if (c) { cast = c[1]; s = c[2]; }
  let m;
  if ((m = /^void(\d+)$/.exec(s))) return { k: 'void', n: Number(m[1]) };
  if (s === 'bool') return { k: 'bool', n: 1, cast };
  if ((m = /^(u?int|float)(\d+)$/.exec(s))) return { k: m[1], n: Number(m[2]), cast };
  if (s.includes('.')) return { k: 'ref', ref: s };
  // Önce kendi ad alanı, sonra üst ad alanları.
  const parts = ns.split('.');
  while (parts.length) {
    const full = `${parts.join('.')}.${s}`;
    if (known.has(full)) return { k: 'ref', ref: full };
    parts.pop();
  }
  return { k: 'ref', ref: s };
}

function parseBody(lines, ns, known) {
  const out = { fields: [], consts: {}, union: false };
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    if (line === '@union') { out.union = true; continue; }
    if (line.startsWith('@')) continue; // @assert, @deprecated
    const ov = /^OVERRIDE_SIGNATURE\s+(0x[0-9a-f]+)$/i.exec(line);
    if (ov) { out.override = BigInt(ov[1]); continue; }
    const eq = line.indexOf('=');
    if (eq > 0 && !line.slice(0, eq).includes('[<')) {
      const lhs = line.slice(0, eq).trim().split(/\s+/);
      out.consts[lhs[lhs.length - 1]] = constant(line.slice(eq + 1));
      continue;
    }
    const v = /^void\d+$/.exec(line);
    if (v) { out.fields.push({ name: '', type: parseType(line, ns, known) }); continue; }
    const m = /^(.*\S)\s+(\w+)$/.exec(line);
    if (!m) throw new Error(`DSDL satırı anlaşılmadı: ${line}`);
    out.fields.push({ name: m[2], type: parseType(m[1], ns, known) });
  }
  return out;
}

/** files: [{ path:'uavcan/protocol/341.NodeStatus.uavcan', text }] → Map(ad → tanım) */
function parseAll(files) {
  const metas = files.map((f) => {
    const parts = f.path.split('/');
    const file = parts.pop().replace(/\.uavcan$/, '');
    const m = /^(?:(\d+)\.)?(\w+)$/.exec(file);
    if (!m) throw new Error(`dosya adı: ${f.path}`);
    const ns = parts.join('.');
    return { name: `${ns}.${m[2]}`, ns, id: m[1] ? Number(m[1]) : undefined, text: f.text };
  });
  const known = new Set(metas.map((m) => m.name));
  const defs = new Map();
  for (const m of metas) {
    const lines = m.text.split(/\r?\n/);
    const cut = lines.findIndex((l) => /^\s*---\s*(#.*)?$/.test(l));
    const def = { name: m.name, id: m.id, kind: cut >= 0 ? 'service' : 'message' };
    if (cut >= 0) { def.req = parseBody(lines.slice(0, cut), m.ns, known); def.res = parseBody(lines.slice(cut + 1), m.ns, known); }
    else def.msg = parseBody(lines, m.ns, known);
    defs.set(m.name, def);
  }
  return defs;
}

function typeText(t) {
  if (t.k === 'arr') return `${typeText(t.of)}[${t.max}]`;
  if (t.k === 'dyn') return `${typeText(t.of)}[<=${t.max}]`;
  if (t.k === 'void') return `void${t.n}`;
  if (t.k === 'bool') return `${t.cast} bool`;
  if (t.k === 'ref') return t.ref;
  return `${t.cast} ${t.k}${t.n}`;
}
const fieldText = (f) => (f.name ? `${typeText(f.type)} ${f.name}` : typeText(f.type));

function sourceText(def) {
  let s = `${def.name}\n`;
  const add = (b) => { if (b.union) s += '\n@union\n'; s += `${b.fields.map(fieldText).join('\n')}\n`; };
  if (def.kind === 'message') add(def.msg);
  else { add(def.req); s += '\n---\n'; add(def.res); }
  return s.trim().replace(/\n\n\n/g, '\n').replace(/\n\n/g, '\n');
}

/** Veri türü imzası (64 bit BigInt). */
function signature(def, defs, cache = new Map()) {
  if (cache.has(def.name)) return cache.get(def.name);
  const forced = [def.msg, def.req, def.res].find((b) => b && b.override !== undefined);
  if (forced) { cache.set(def.name, forced.override); return forced.override; }
  const sig = new Signature(new Signature().add(Buffer.from(sourceText(def), 'latin1')).value);
  const fields = def.kind === 'message' ? def.msg.fields : [...def.req.fields, ...def.res.fields];
  for (const f of fields) {
    let t = f.type;
    while (t.of) t = t.of;
    if (t.k !== 'ref') continue;
    const sub = defs.get(t.ref);
    if (!sub) throw new Error(`${def.name}: ${t.ref} bulunamadı`);
    const before = sig.value;
    sig.add(le64(signature(sub, defs, cache)));
    sig.add(le64(before));
  }
  cache.set(def.name, sig.value);
  return sig.value;
}

module.exports = { parseAll, signature, sourceText, Signature, le64, constant };
