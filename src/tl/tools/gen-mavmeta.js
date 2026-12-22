'use strict';

// MAVLink XML'lerinden alan birimlerini ve sayı → ad (enum) eşlemesini çıkarır: src/data/tl-mavmeta.json
//   node src/tl/tools/gen-mavmeta.js <XML klasörü>
// Çıktı: { m: { İLETİ: { alan: [birim, enum] } }, c: { komutNo: [[birim, enum, enAz, enÇok, adım, etiketsiz mi] × 7] } }
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
const attr = (s, k) => { const m = new RegExp(`\\b${k}="([^"]*)"`).exec(s); return m ? m[1].replace(/&lt;/g, '<').replace(/&amp;/g, '&') : ''; };
const out = { m: {}, c: {} };
const seen = new Set();
(function read(file) {
  if (seen.has(file)) return; seen.add(file);
  const src = fs.readFileSync(path.join(dir, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  for (const m of src.matchAll(/<include>([^<]+)<\/include>/g)) read(m[1].trim());
  for (const m of src.matchAll(/<message\b([^>]*)>([\s\S]*?)<\/message>/g)) {
    const f = {};
    for (const x of m[2].matchAll(/<field\b([^>]*)>/g)) { const u = attr(x[1], 'units'); const e = attr(x[1], 'enum'); if (u || e) f[attr(x[1], 'name')] = e ? [u, e] : [u]; }
    if (Object.keys(f).length) out.m[attr(m[1], 'name')] = f;
  }
  const cmd = /<enum name="MAV_CMD">([\s\S]*?)<\/enum>/.exec(src);
  if (cmd) for (const m of cmd[1].matchAll(/<entry\b([^>]*)>([\s\S]*?)<\/entry>/g)) {
    const p = Array.from({ length: 7 }, () => []);
    for (const x of m[2].matchAll(/<param\b([^>]*?)\/?>/g)) { const i = Number(attr(x[1], 'index')) - 1; if (p[i]) { p[i] = [attr(x[1], 'units'), attr(x[1], 'enum'), attr(x[1], 'minValue'), attr(x[1], 'maxValue'), attr(x[1], 'increment')]; while (p[i].length && !p[i][p[i].length - 1]) p[i].pop(); } }
    if (p.some((x) => x.length)) out.c[attr(m[1], 'value')] = p;
  }
}('ardupilotmega.xml'));
fs.writeFileSync(path.join(__dirname, '../../data/tl-mavmeta.json'), JSON.stringify(out));
