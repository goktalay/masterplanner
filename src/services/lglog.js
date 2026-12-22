'use strict';

// Kayıt inceleme hizmeti: açık kayıt oturumda ortaktır (inceleyici, çözümleme, FFT, pusula, PID, konumlama sayfaları aynı kaydı kullanır).
// Olaylar: 'open' özet | null, 'progress' { op, p }
const fs = require('fs');
const path = require('path');
const { LogWorker } = require('../lg/client');
const paths = require('../lg/paths');

const LOGS = [{ name: 'Log', extensions: ['bin', 'log', 'tlog', 'rlog', 'ulg'] }];
const OUT = { text: 'log', csvAll: 'csv', csvTable: 'csv', csvSeries: 'csv', kml: 'kml', kmz: 'kmz', rinex: 'obs', kmlfp: 'kml', gpx: 'gpx', mat: 'mat', params: 'param', missions: 'waypoints', rally: 'waypoints', dash: 'csv' };
const READ = ['series', 'stats', 'track', 'rows', 'params', 'analyze', 'fftSources', 'fft', 'spectrogram', 'magSources', 'magfit', 'pidSources', 'pid', 'geoInfo', 'geoEstimate', 'geoMatch'];

exports.create = (ctx) => {
  let cur = null; let seq = 0;
  const w = new LogWorker({ onLost: () => { if (cur) { cur = null; ctx.emit('open', null); } } });
  const progress = (op) => ({ onProgress: (p) => ctx.emit('progress', { op, p }) });
  const call = async (op, args) => ({ ok: true, value: await w.call(op, args, progress(op)) });
  const stem = () => path.join(path.dirname(cur.path), path.parse(cur.path).name);

  async function open(p) {
    let file = p;
    if (!file) { file = await ctx.openFile({ filters: [...LOGS, { name: '*', extensions: ['*'] }], defaultPath: ctx.dirs.logs() }); if (!file) return { ok: false, error: 'cancelled' }; paths.allow(file); }
    paths.check(file, ctx.dirs.logs()); const my = ++seq; cur = null;
    try { const s = await w.call('open', { path: file }, progress('open')); if (my !== seq) return { ok: false, error: 'cancelled' }; cur = s; const recent = ctx.load('lg-recent', []).filter((r) => r !== file && typeof r === 'string'); ctx.save('lg-recent', [file, ...recent].slice(0, 12)); ctx.emit('open', s); return { ok: true, log: s }; } catch (e) { ctx.emit('open', null); throw e; }
  }
  const methods = {
    open,
    current: () => ({ ok: true, log: cur }),
    // Yeniden açma yalnız kendi tuttuğumuz listeden
    recent: () => ({ ok: true, list: ctx.load('lg-recent', []).filter((f) => typeof f === 'string' && fs.existsSync(f)).map((f) => ({ path: f, name: path.basename(f), dir: path.dirname(f) })) }),
    openRecent(p) { if (!ctx.load('lg-recent', []).includes(p)) return { ok: false, error: 'denied' }; paths.allow(p); return open(p); },
    cancel() { seq++; cur = null; w.stop(); ctx.emit('open', null); return { ok: true }; },
    async close() { seq++; cur = null; w.stop(); ctx.emit('open', null); return { ok: true }; },
    async exportAs(kind, opts = {}) {
      if (!cur) return { ok: false, error: 'no_log' };
      let file;
      if (kind === 'files') { const d = await ctx.openFile({ directory: true, defaultPath: path.dirname(cur.path) }); if (!d) return { ok: false, error: 'cancelled' }; file = path.join(d, `${path.parse(cur.path).name}-files`); } else {
        const ext = OUT[kind]; if (!ext) return { ok: false, error: 'unsupported' }; const tail = { csvTable: `-${String(opts.table || '').replace(/[^\w.-]/g, '_')}`, csvSeries: '-graph', kmlfp: '-fp', rally: '-rally', dash: '-dashware', text: '-text' }[kind] || '';
        file = await ctx.saveFile({ defaultPath: `${stem()}${tail}.${ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }); if (!file) return { ok: false, error: 'cancelled' };
        if (paths.real(file) === paths.real(cur.path)) return { ok: false, error: 'same_file' };
      }
      const r = await w.call('export', { ...opts, kind, file }, progress('export')); return { ok: true, files: r.files };
    },
    // Telemetri kaydından zaman aralığını yeni dosyaya kes
    async cut(from, to) {
      if (!cur || cur.kind !== 'tlog') return { ok: false, error: 'tlog_only' };
      const out = await ctx.saveFile({ defaultPath: `${stem()}-${Math.round(from)}-${Math.round(to)}.tlog`, filters: [{ name: 'TLOG', extensions: ['tlog'] }] }); if (!out) return { ok: false, error: 'cancelled' };
      if (paths.real(out) === paths.real(cur.path)) return { ok: false, error: 'same_file' }; const r = await w.call('cut', { file: cur.path, out, from: Number(from), to: Number(to) }, progress('export')); paths.allow(out); return { ok: true, ...r };
    },
    // Paylaşılabilir kopya: konum kaydırılır, kimlik alanları silinir
    async anon(lat, lng) {
      if (!cur) return { ok: false, error: 'no_log' }; if (cur.kind === 'ulog') return { ok: false, error: 'unsupported' }; const ext = path.extname(cur.path) || (cur.kind === 'tlog' ? '.tlog' : '.bin'); const num = (v) => (v === null || v === undefined || v === '' ? undefined : Number(v));
      const out = await ctx.saveFile({ defaultPath: `${stem()}-anon${ext}`, filters: [{ name: ext.slice(1).toUpperCase(), extensions: [ext.slice(1)] }] }); if (!out) return { ok: false, error: 'cancelled' }; if (paths.real(out) === paths.real(cur.path)) return { ok: false, error: 'same_file' };
      const r = await w.call('anon', { file: cur.path, out, lat: num(lat), lng: num(lng) }, progress('export')); paths.allow(out); return { ok: true, ...r };
    },
    async split(pieces) {
      if (!cur) return { ok: false, error: 'no_log' }; const dir = await ctx.openFile({ directory: true, defaultPath: path.dirname(cur.path) }); if (!dir) return { ok: false, error: 'cancelled' };
      const r = await w.call('split', { file: cur.path, dir, pieces }, progress('export')); r.files.forEach(paths.allow); return { ok: true, ...r };
    },
    async rtcm() {
      if (!cur || cur.kind !== 'tlog') return { ok: false, error: 'tlog_only' }; const out = await ctx.saveFile({ defaultPath: `${stem()}-rtcm.dat`, filters: [{ name: 'RTCM', extensions: ['dat', 'rtcm3'] }] }); if (!out) return { ok: false, error: 'cancelled' }; if (paths.real(out) === paths.real(cur.path)) return { ok: false, error: 'same_file' };
      return { ok: true, ...(await w.call('rtcm', { file: cur.path, out }, progress('export'))) };
    },
    // .tlog → .bin: araç günlüğü telemetriden akıtılmışsa o, değilse çevrilmiş kayıt
    async tobin() {
      if (!cur || cur.kind !== 'tlog') return { ok: false, error: 'tlog_only' }; const out = await ctx.saveFile({ defaultPath: `${stem()}.bin`, filters: [{ name: 'BIN', extensions: ['bin'] }] }); if (!out) return { ok: false, error: 'cancelled' }; if (paths.real(out) === paths.real(cur.path)) return { ok: false, error: 'same_file' };
      const r = await w.call('tobin', { out }, progress('export')); paths.allow(out); return { ok: true, ...r };
    },
    reveal(p) { paths.check(p, ctx.dirs.logs()); ctx.shell.showItemInFolder(p); return { ok: true }; },
    // Fotoğraf klasörü
    async photos(dir) { let d = dir; if (!d) { d = await ctx.openFile({ directory: true }); if (!d) return { ok: false, error: 'cancelled' }; paths.allowDir(d); } paths.check(d); return { ok: true, dir: d, list: await w.call('geoPhotos', { dir: d }, progress('photos')) }; },
    async geoWrite(o) { const r = await w.call('geoWrite', o || {}, progress('write')); paths.allowDir(r.dir); return { ok: true, ...r }; },
    openDir(p) { paths.check(p, ctx.dirs.logs()); ctx.shell.openPath(p); return { ok: true }; },
  };
  for (const op of READ) methods[op] = (args) => call(op, args);
  return { methods, dispose() { seq++; w.stop(); } };
};
