'use strict';
// DSDL tanımlarını (Mission Planner ExtLibs/DroneCAN/dsdl) tek JSON'a çevirir.
//   node src/hw/tools/gen-dsdl.js <dsdl klasörü> [çıktı.json]
// Çıktı: { types: { ad: { id, kind, sig, msg|req|res: { f:[[ad, tür]], c:{SABİT:değer}, u:1 } } } }
const fs = require('fs');
const path = require('path');
const { parseAll, signature } = require('../dsdlparse');

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!(dir === base && e.name === 'tests')) walk(p, base, out); }
    else if (e.name.endsWith('.uavcan')) out.push({ path: path.relative(base, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8') });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

// Tür kısa yazımı: 'u8' 's8' 'i16' 'f32' 'b' 'v5' '@ad'; dizi: { a:n, of } / { d:n, of }
function short(t) {
  if (t.k === 'arr') return { a: t.max, of: short(t.of) };
  if (t.k === 'dyn') return { d: t.max, of: short(t.of) };
  if (t.k === 'ref') return `@${t.ref}`;
  if (t.k === 'bool') return 'b1';
  return `${{ uint: 'u', int: 'i', float: 'f', void: 'v' }[t.k]}${t.n}`;
}
function body(b) {
  const o = { f: b.fields.map((f) => [f.name, short(f.type)]) };
  if (Object.keys(b.consts).length) o.c = b.consts;
  if (b.union) o.u = 1;
  return o;
}

function build(files) {
  const defs = parseAll(files);
  const cache = new Map();
  const types = {};
  for (const d of defs.values()) {
    const o = { kind: d.kind, sig: signature(d, defs, cache).toString(16).padStart(16, '0') };
    if (d.id !== undefined) o.id = d.id;
    if (d.kind === 'message') o.msg = body(d.msg); else { o.req = body(d.req); o.res = body(d.res); }
    types[d.name] = o;
  }
  return { types };
}

if (require.main === module) {
  const [src, out = path.join(__dirname, '..', 'dsdl.json')] = process.argv.slice(2);
  if (!src) { console.error('kullanım: gen-dsdl.js <dsdl klasörü> [çıktı]'); process.exit(1); }
  const res = build(walk(src));
  fs.writeFileSync(out, `${JSON.stringify(res)}\n`);
  console.log(`${Object.keys(res.types).length} tür → ${out}`);
}
module.exports = { build, walk };
