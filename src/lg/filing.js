'use strict';

// İndirilen kaydın yerine konması (lgdown ve lgscp ortak): ad ilk GPS saatinden; istenirse KML/GPX ve kendiliğinden çözümleme
//   finish({ part, dir, worker, item: { id, path?, utc? }, opts: { kml, analyze } }) → { ok, path, name, bytes, parse, extra, tests? }
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

const stamp = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`; };
const unique = (dir, name, ext) => { let f = path.join(dir, `${name}${ext}`); for (let k = 2; fs.existsSync(f); k++) f = path.join(dir, `${name} (${k})${ext}`); return f; };
const safe = (s) => String(s).replace(/[^\w.-]/g, '_');

async function finish({ part, dir, worker, item, opts = {} }) {
  let log = null; let err = null; try { log = await worker.call('open', { path: part }); } catch (e) { err = e.code || 'error'; }
  const own = /\.(bin|ulg|tlog|log)$/i.exec(item.path || ''); const ext = log && log.kind === 'ulog' ? '.ulg' : own && !/bin/i.test(own[1]) ? own[0].toLowerCase() : '.bin';
  const g = log && log.utc0 !== null && log.utc0 !== undefined ? log.utc0 + log.range[0] * 1000 : null; const base = `${stamp(g || (item.utc ? item.utc * (item.utc > 1e11 ? 1 : 1000) : Date.now()))} #${safe(path.posix.basename(String(item.id)).replace(/\.(bin|ulg|tlog|log)$/i, ''))}`;
  const file = unique(dir, base, ext); fs.renameSync(part, file); paths.allow(file); const out = { ok: true, path: file, name: path.basename(file), bytes: fs.statSync(file).size, parse: err, extra: [] };
  if (log) {
    const stem = file.slice(0, -ext.length); if (opts.kml) for (const [k, e] of [['kml', '.kml'], ['gpx', '.gpx']]) { try { await worker.call('export', { kind: k, file: `${stem}${e}` }); out.extra.push(path.basename(`${stem}${e}`)); } catch { /* konumsuz kayıt */ } }
    if (opts.analyze && log.kind === 'df') { const a = await worker.call('analyze'); out.tests = a.tests.filter((t) => t.status === 'fail' || t.status === 'warn'); }
    await worker.call('close');
  }
  return out;
}
module.exports = { finish, safe };
