'use strict';

// Mission Planner ağacından (GPLv3) kayıt inceleyicinin veri dosyalarını üretir:
//   node src/lg/tools/gen-data.js /yol/missionplanner
//   graphs/*.xml + mavgraph.cs içindeki hazır grafikler → src/data/lggraphs.json  [{ g: grup, n: ad, d: açıklama, e: [ifade…] }]
//   mavextra.py manyetik alan tabloları                 → src/data/lgmag.json     { declination, inclination, intensity } (10° ızgara)

const fs = require('fs');
const path = require('path');

const root = process.argv[2];
const out = path.join(__dirname, '..', '..', 'data');
const unxml = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

const { parseSeries } = require('../expr');
const graphs = new Map();
const skipped = [];
function add(full, desc, exprs) {
  const cut = full.lastIndexOf('/');
  const g = cut < 0 ? '' : full.slice(0, cut).trim(); const n = full.slice(cut + 1).trim();
  const good = [];
  for (const raw of exprs) {
    const e = raw.replace(/(\w\[\d\]\.Acc[XYZ])\),/g, '$1,'); // kaynakta fazladan ayraç var (lowpass(IMU[1].AccX),1,0.9))
    try { parseSeries(e); good.push(e); } catch (x) { skipped.push(`${full}: ${e} (${x.message})`); }
  }
  if (!good.length) return;
  const key = `${g}/${n}`;
  const cur = graphs.get(key);
  if (cur) { for (const e of good) if (!cur.e.includes(e)) cur.e.push(e); if (!cur.d) cur.d = desc; } else graphs.set(key, { g, n, d: desc, e: [...new Set(good)] });
}
for (const f of fs.readdirSync(path.join(root, 'graphs')).filter((x) => x.endsWith('.xml')).sort()) {
  const xml = fs.readFileSync(path.join(root, 'graphs', f), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  for (const m of xml.matchAll(/<graph\s+name=(?:'([^']*)'|"([^"]*)")\s*>([\s\S]*?)<\/graph>/g)) {
    const d = /<description>([\s\S]*?)<\/description>/.exec(m[3]);
    add(unxml(m[1] || m[2]), d ? unxml(d[1]) : '', [...m[3].matchAll(/<expression>([\s\S]*?)<\/expression>/g)].map((e) => unxml(e[1])));
  }
}
const cs = fs.readFileSync(path.join(root, 'ExtLibs/Utilities/mavgraph.cs'), 'utf8');
for (const m of cs.matchAll(/Name = "(Builtin\/[^"]+)",\s*items\s*=\s*new displayitem\[\]\s*\{([\s\S]*?)\n\s{16,20}\}/g)) {
  const items = [...m[2].matchAll(/type = "(\w+)", field = "(\w+)"(, left = false)?/g)].map((x) => `${x[1]}.${x[2]}${x[3] ? ':2' : ''}`);
  if (items.length) add(m[1], '', [items.join(' ')]);
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'lggraphs.json'), `[\n${[...graphs.values()].sort((a, b) => a.g.localeCompare(b.g) || a.n.localeCompare(b.n)).map((g) => JSON.stringify(g)).join(',\n')}\n]\n`);

const py = fs.readFileSync(path.join(root, 'mavextra.py'), 'utf8');
const table = (name) => { const s = py.slice(py.indexOf(`${name}_table = [`)); return JSON.parse(s.slice(s.indexOf('['), s.indexOf('\n]') + 2).replace(/,(\s*\])/g, '$1')); };
const mag = { declination: table('declination'), inclination: table('inclination'), intensity: table('intensity') };
for (const [k, v] of Object.entries(mag)) if (v.length !== 19 || v.some((r) => r.length !== 37)) throw new Error(`${k}: ${v.length}x${v[0].length}`);
fs.writeFileSync(path.join(out, 'lgmag.json'), JSON.stringify(mag));
console.log(`${graphs.size} grafik, atlanan ${skipped.length}`); for (const s of skipped) console.log('  ', s);
