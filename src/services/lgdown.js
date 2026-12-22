'use strict';

// Araçtan kayıt indirme: MAVLink kayıt iletileri ya da MAVFTP (cf2ftp hizmeti). Kaynak: Mission Planner Log/LogDownloadMavLink.cs
// Olaylar: 'progress' { id, state, received, total, speed, eta, refetched }, 'busy' bool
const fs = require('fs');
const path = require('path');
const { LogDownloader } = require('../lg/logdl');
const { LogWorker } = require('../lg/client');
const paths = require('../lg/paths');

const stamp = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`; };
const unique = (dir, name, ext) => { let f = path.join(dir, `${name}${ext}`); for (let k = 2; fs.existsSync(f); k++) f = path.join(dir, `${name} (${k})${ext}`); return f; };

exports.create = (ctx) => {
  let dl = null; let busy = false; let stop = false; let ftpDir = null; const worker = new LogWorker();
  const onMsg = (m) => { if (dl) dl.onMessage(m); };
  ctx.session.on('message', onMsg);
  const vehicle = () => { const v = ctx.vehicle(); if (!v || !v.ready) throw Object.assign(new Error('bağlı değil'), { code: 'not_connected' }); if (ctx.session.replay) throw Object.assign(new Error('oynatma'), { code: 'replay' }); return v; };
  const ftp = () => { const f = ctx.service('cf2ftp'); return f && typeof f.list === 'function' && typeof f.read === 'function' ? f : null; };
  const make = () => { const v = vehicle(); dl = new LogDownloader({ send: (n, f) => v.send(n, f), sysid: v.sysid, compid: v.compid, timing: ctx.lgTiming }); return dl; };
  const setBusy = (b) => { busy = b; ctx.emit('busy', b); };
  const guard = async (fn) => { if (busy) return { ok: false, error: 'busy' }; stop = false; setBusy(true); try { return await fn(); } finally { setBusy(false); } };

  // Kayıt klasörünü bul: ArduPilot /APM/LOGS, Linux kartlarda /logs ya da ./logs; PX4 /fs/microsd/log
  async function ftpList() {
    const f = ftp(); if (!f) return { ok: false, error: 'unsupported' }; vehicle(); const out = []; ftpDir = null; let last = null;
    for (const d of ['/APM/LOGS', '/logs', '/fs/microsd/log']) {
      const r = await f.list(d); if (!r.ok) { last = r; if (!/^ftp_|not_found|nak/.test(r.error || '')) return r; continue; } ftpDir = d;
      for (const e of r.entries) { if (e.dir) { if (d !== '/fs/microsd/log') continue; const s = await f.list(`${d}/${e.name}`); if (s.ok) for (const q of s.entries) if (!q.dir && /\.ulg$/i.test(q.name)) out.push({ id: `${e.name}/${q.name}`, path: `${d}/${e.name}/${q.name}`, size: q.size, utc: q.mtime || null }); } else if (/\.(bin|ulg)$/i.test(e.name)) out.push({ id: Number(/^\d+/.exec(e.name) || 0) || e.name, path: `${d}/${e.name}`, size: e.size, utc: e.mtime || null }); }
      break;
    }
    if (!ftpDir) return last || { ok: false, error: 'not_found' }; return { ok: true, logs: out.sort((a, b) => (typeof a.id === 'number' && typeof b.id === 'number' ? b.id - a.id : String(b.id).localeCompare(String(a.id)))), dir: ftpDir };
  }

  async function one(item, method, opts) {
    const dir = ctx.dirs.logs(); fs.mkdirSync(dir, { recursive: true }); const part = path.join(dir, `.${String(item.id).replace(/[^\w.-]/g, '_')}-${Date.now()}.part`); const size = Number(item.size) || 0; const t0 = Date.now(); let used = method; let info = {};
    const report = (p) => ctx.emit('progress', { id: item.id, state: 'download', eta: p.speed > 0 ? (p.total - p.received) / p.speed : null, ...p });
    if (!size) return { id: item.id, ok: false, error: 'empty' };
    try {
      if (method === 'ftp') {
        const f = ftp(); let mark = [t0, 0]; let speed = 0; const off = f.onProgress ? f.onProgress((p) => { if (p.path && p.path !== item.path) return; const n = Date.now(); if (n - mark[0] > 800) { speed = (p.received - mark[1]) / (n - mark[0]) * 1000; mark = [n, p.received]; } report({ received: p.received, total: p.total || size, speed, refetched: 0 }); }) : () => {};
        let r; try { r = await f.read(item.path); } finally { off(); }
        if (stop) throw Object.assign(new Error('iptal'), { code: 'cancelled' });
        if (r.ok) await fs.promises.writeFile(part, r.data); else if (typeof item.id === 'number') used = 'mavlink'; else throw Object.assign(new Error(r.detail || r.error), { code: r.error });
      }
      if (used === 'mavlink') { const fd = fs.openSync(part, 'w'); try { info = await make().get(item.id, size, { write: (o, b) => fs.writeSync(fd, b, 0, b.length, o), onProgress: report }); fs.ftruncateSync(fd, info.bytes); } finally { fs.closeSync(fd); } }
      // Kaydı aç: ad ilk GPS saatinden; istenirse KML/GPX ve çözümleme
      ctx.emit('progress', { id: item.id, state: 'check', received: size, total: size });
      let log = null; let err = null; try { log = await worker.call('open', { path: part }); } catch (e) { err = e.code || 'error'; }
      const px4 = log ? log.kind === 'ulog' : /\.ulg$/i.test(item.path || ''); const ext = px4 ? '.ulg' : '.bin'; const g = log && log.utc0 !== null && log.utc0 !== undefined ? log.utc0 + log.range[0] * 1000 : null; const base = `${g ? stamp(g) : item.utc ? stamp(item.utc * (item.utc > 1e11 ? 1 : 1000)) : stamp(Date.now())} #${path.basename(String(item.id)).replace(/\.ulg$/i, '')}`;
      const file = unique(dir, base, ext); fs.renameSync(part, file); paths.allow(file); const out = { id: item.id, ok: true, path: file, name: path.basename(file), bytes: fs.statSync(file).size, seconds: (Date.now() - t0) / 1000, method: used, refetched: info.refetched || 0, parse: err, extra: [] };
      if (log) {
        const stem = file.slice(0, -ext.length); if (opts.kml) for (const [k, e] of [['kml', '.kml'], ['gpx', '.gpx']]) { try { await worker.call('export', { kind: k, file: `${stem}${e}` }); out.extra.push(path.basename(`${stem}${e}`)); } catch { /* konumsuz kayıt */ } }
        if (opts.analyze) { const a = await worker.call('analyze'); out.tests = a.tests.filter((t) => t.status === 'fail' || t.status === 'warn'); }
        await worker.call('close');
      }
      return out;
    } catch (e) { fs.rmSync(part, { force: true }); return { id: item.id, ok: false, error: e.code || 'error', detail: e.code ? '' : String(e.message) }; }
  }

  const methods = {
    info: () => ({ ok: true, ftp: !!ftp(), busy, dir: ctx.dirs.logs(), serial: !!(ctx.vehicle() && ctx.vehicle().linkCfg && ctx.vehicle().linkCfg.type === 'serial') }),
    list: (method) => guard(async () => { if (method === 'ftp') return ftpList(); return { ok: true, logs: await make().list() }; }),
    download: (items, method, opts = {}) => guard(async () => {
      if (vehicle().armed) return { ok: false, error: 'armed' }; const res = [];
      for (const it of Array.isArray(items) ? items : []) { if (stop) break; if (method === 'ftp' && !(ftpDir && typeof it.path === 'string' && it.path.startsWith(`${ftpDir}/`) && !it.path.includes('..'))) { res.push({ id: it.id, ok: false, error: 'denied' }); continue; } ctx.emit('progress', { id: it.id, state: 'download', received: 0, total: it.size, speed: 0 }); const r = await one(it, method === 'ftp' ? 'ftp' : 'mavlink', opts); res.push(r); ctx.emit('progress', { id: it.id, state: r.ok ? 'done' : 'error', result: r }); if (r.error === 'cancelled' || r.error === 'not_connected') break; }
      return { ok: true, results: res };
    }),
    cancel() { stop = true; if (dl) dl.cancel(); const f = ftp(); if (busy && f && f.methods && f.methods.cancel) f.methods.cancel(); return { ok: true }; },
    // Bütün kayıtları sil (araçta geri alınamaz; arayüz onay ister)
    erase: () => guard(async () => { if (vehicle().armed) return { ok: false, error: 'armed' }; make().erase(); await new Promise((r) => setTimeout(r, ctx.lgTiming ? 50 : 2500)); for (let k = 0; k < 4; k++) { try { const l = await make().list(); if (!l.length || k === 3) return { ok: true, left: l.length }; } catch (e) { if (k === 3) throw e; } await new Promise((r) => setTimeout(r, 1500)); } return { ok: true, left: 0 }; }),
    // Tek tek silme yalnız MAVFTP ile
    remove: (items) => guard(async () => { if (vehicle().armed) return { ok: false, error: 'armed' }; const f = ftp(); if (!f || !ftpDir) return { ok: false, error: 'unsupported' }; let n = 0; for (const it of items) { if (!String(it.path).startsWith(`${ftpDir}/`) || it.path.includes('..')) continue; const r = await (f.remove || f.methods.remove)(it.path); if (!r.ok) return { ...r, removed: n }; n++; } return { ok: true, removed: n }; }),
  };
  return { methods, dispose() { stop = true; if (dl) dl.cancel(); ctx.session.off('message', onMsg); worker.stop(); } };
};
