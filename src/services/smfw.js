'use strict';

// Yazılım yükleme hizmeti. Mission Planner karşılığı: ConfigFirmwareManifest, ConfigFirmware (özel dosya), px4uploader, ArduinoSTKv2, apj_tool.
//   Akış: load() liste → pick(url | dosya) dosyayı indir/çöz → upload({ port }) → bootloader'ı bul → kimlik denetimi → yaz → doğrula → yeniden başlat
//   olaylar: 'state' { phase, step, pct, board, ask, error, … } · 'log' satır
//   phase: idle | reboot | wait | ask | write | done | failed

const fs = require('fs');
const path = require('path');
const APJ = require('../sm/apj');
const M = require('../sm/manifest');
const { Bootloader } = require('../sm/bootloader');
const { Stk500 } = require('../sm/stk500');
const { createDownloader, mirrored } = require('../sm/download');

const fail = (code, detail) => Object.assign(new Error(detail || code), { code });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BL_BAUD = 115200;
let shared = null; // { rows, at, stale, mtime }: bütün pencereler için bir kez okunur

// Hizmetin seri kapı katmanı; sınamalar kendi akışını verebilir (deps)
const serial = {
  // udevadm'ı olmayan Linux'ta kapılar listelenemez; elle yazılan kapıyla yine çalışır
  list: async () => { try { return await require('serialport').SerialPort.list(); } catch (e) { if (e.code === 'ENOENT') return []; throw e; } },
  open: (p, baud) => new Promise((resolve, reject) => { const { SerialPort } = require('serialport'); const s = new SerialPort({ path: p, baudRate: baud, autoOpen: false }); s.on('error', () => {}); s.open((e) => (e ? reject(e) : resolve(s))); }),
  close: (s) => new Promise((resolve) => { if (!s || !s.isOpen) { resolve(); return; } const timer = setTimeout(resolve, 2000); s.close(() => { clearTimeout(timer); resolve(); }); }),
  set: (s, o) => new Promise((resolve) => s.set(o, () => resolve())),
};

function create(ctx, deps = {}) {
  const io = deps.serial || serial;
  const scanMs = deps.scanMs || 40000;
  const dir = (...a) => path.join(ctx.dirs.userData(), 'firmware', ...a);
  const dl = createDownloader({ fetch: (u, o) => ctx.fetch(mirrored(u), o) });
  let picked = null; // { fw | hex, name, url, meta }
  let job = null;    // { abort, writing, answer }
  let st = { phase: 'idle' };

  const publicFw = () => (picked ? { name: picked.name, kind: picked.hex ? 'hex' : 'apj', boardId: picked.fw ? picked.fw.boardId : null, size: picked.hex ? picked.hex.length : picked.fw.imageSize, extf: picked.fw ? picked.fw.extfSize : 0, version: (picked.meta && picked.meta.v) || (picked.fw && picked.fw.version) || '', git: picked.fw ? picked.fw.gitHash.slice(0, 10) : '', summary: picked.fw ? picked.fw.summary : '', platform: (picked.meta && picked.meta.p) || '', type: (picked.meta && picked.meta.t) || '', channel: (picked.meta && picked.meta.c) || '', custom: !picked.url } : null);
  const state = () => ({ ok: true, ...st, busy: !!job, writing: !!(job && job.writing), picked: publicFw() });
  const set = (patch) => { st = { ...st, ...patch }; ctx.emit('state', state()); };
  const say = (line) => ctx.emit('log', String(line));

  async function loadIndex({ force = false, signal, onProgress } = {}) {
    const out = dir('index.json');
    const old = () => { try { return fs.statSync(out).mtimeMs; } catch { return 0; } };
    if (!force && shared && Date.now() - shared.at < 6 * 3600000) return shared;
    const main = dir('manifest.json.gz');
    const r = await dl.get(M.MANIFEST_URL, main, { force: false, maxAgeMs: force ? 0 : 6 * 3600000, signal, onProgress });
    if (!r.ok) throw fail(r.error, r.detail);
    const extra = dir('periph.json');
    const e = await dl.get(M.PERIPH_URL, extra, { maxAgeMs: 24 * 3600000, signal }); // isteğe bağlı ek liste
    if (!old() || !r.cached || old() < fs.statSync(main).mtimeMs) {
      const files = [main, ...(e.ok ? [extra] : [])];
      try { await M.indexFiles(files, out); } catch (err) { if (err.code === 'bad_file') { fs.rmSync(`${main}.meta.json`, { force: true }); throw err; } M.writeIndex(files, out); }
    }
    shared = { rows: JSON.parse(await fs.promises.readFile(out, 'utf8')), at: r.stale ? 0 : Date.now(), stale: !!r.stale, mtime: fs.statSync(main).mtimeMs };
    return shared;
  }

  async function ports() {
    const list = await io.list();
    const rows = shared ? shared.rows : [];
    return list.map((p) => {
      const m = p.vendorId ? M.matchBoard(rows, p) : { exact: false, platforms: [], bootloader: false };
      return { path: p.path, label: [p.friendlyName || p.manufacturer, p.path].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(' · '), usb: M.usbKey(p.vendorId, p.productId), exact: m.exact, platforms: m.platforms.slice(0, 60), bootloader: m.bootloader, dfu: M.usbKey(p.vendorId, p.productId) === '0x0483/0xdf11' };
    }).sort((a, b) => b.platforms.length - a.platforms.length || (b.usb ? 1 : 0) - (a.usb ? 1 : 0));
  }

  async function pickUrl(row) {
    if (job) throw fail('smBusy');
    let u; try { u = new URL(row.u); } catch { throw fail('invalid'); }
    const file = dir('files', ...`${u.host}${u.pathname}`.split('/').map((x) => x.replace(/[^\w.+-]/g, '_')).filter((x) => x && x !== '..' && x !== '.'));
    const r = await dl.get(row.u, file, { maxAgeMs: 3600000, onProgress: (p) => ctx.emit('download', p) });
    ctx.emit('download', null);
    if (!r.ok) throw fail(r.error, r.detail);
    const fw = APJ.parseApj(fs.readFileSync(file));
    if (row.b && fw.boardId !== row.b) throw fail('board_mismatch', `${fw.boardId} ≠ ${row.b}`);
    picked = { fw, name: path.basename(u.pathname), url: row.u, meta: row, stale: r.stale };
    set({ phase: 'idle', error: null, board: null, step: null, pct: 0 });
    return state();
  }
  function pickLocal(file) {
    const data = fs.readFileSync(file);
    if (/\.hex$/i.test(file)) { try { picked = { hex: APJ.parseHex(data.toString('latin1')), name: path.basename(file) }; } catch (e) { throw e.code === 'too_large' ? fail('smHexDfu') : e; } } else picked = { fw: APJ.parseApj(data), name: path.basename(file) };
    if (picked.fw && shared) { const r = shared.rows.find((x) => x.b === picked.fw.boardId && x.p); if (r) picked.meta = { p: r.p }; }
    set({ phase: 'idle', error: null, board: null, step: null, pct: 0 });
    return state();
  }

  const onSerial = () => { const s = ctx.session; return s.conn.type === 'serial' && s.status === 'online' && s.vehicle && !s.replay; };
  async function toBootloader() {
    const v = ctx.session.vehicle;
    if (v.armed) throw fail('smArmed');
    let r = await v.command(246, [3, 0, 0, 0, 0, 0, 0], { retries: 1 }); // 3 = bootloader'da kal
    if (!r.ok && r.error !== 'timeout') r = await v.command(246, [1, 0, 0, 0, 0, 0, 0], { retries: 0 }); // eski yazılım: düz yeniden başlatma, bootloader birkaç saniye bekler
    return r;
  }

  // Bootloader'da bekleyen, dosyaya uyan kartı bul. Uymayan kart(lar) bulunursa hiçbir şey yazmadan durur.
  async function findBoard(port, me) {
    const until = Date.now() + scanMs;
    const seen = new Set((await io.list()).map((p) => p.path));
    let wrong = null;
    let denied = null;
    while (Date.now() < until) {
      if (me.abort) throw fail('cancelled');
      const now = await io.list();
      const cand = now.filter((p) => p.vendorId && (!port || p.path === port || !seen.has(p.path))).map((p) => p.path);
      if (port && !cand.includes(port)) cand.unshift(port);
      for (const p of cand) {
        if (me.abort) throw fail('cancelled');
        let s = null;
        try {
          s = await io.open(p, BL_BAUD);
          const bl = new Bootloader(s);
          const info = await bl.identify();
          say(`${p}: bootloader r${info.blRev}, board_id ${info.boardId}, flash ${Math.round(info.flashSize / 1024)} KB${info.chipDesc ? `, ${info.chipDesc}` : ''}`);
          if (Bootloader.compatible(info.boardId, picked.fw.boardId)) return { s, bl, info, port: p };
          wrong = info;
          await io.close(s);
        } catch (e) {
          if (e.code === 'bl_unsupported') { await io.close(s); throw e; }
          if (!s && p === port && /denied|busy|lock|EACCES/i.test(e.message)) denied = e.message;
          await io.close(s);
        }
      }
      if (wrong) { const name = shared && (shared.rows.find((r) => r.b === wrong.boardId) || {}).p; set({ board: { ...wrong, platform: name || '' } }); throw fail('board_mismatch', `${picked.fw.boardId} ≠ ${wrong.boardId}${name ? ` (${name})` : ''}`); }
      await wait(200);
    }
    throw denied ? fail('smPortDenied', denied) : fail('smNoBootloader');
  }

  async function upload({ port = '' } = {}) {
    if (job) throw fail('smBusy');
    if (!picked) throw fail('smNoFile');
    if (picked.hex && !port) throw fail('smPortNeeded');
    if (ctx.session.status === 'online' && ctx.session.vehicle && ctx.session.vehicle.armed && !ctx.session.replay) throw fail('smArmed');
    const me = { abort: false, writing: false, answer: null };
    job = me;
    let open = null; let resume = false;
    const samePort = ctx.session.conn.type === 'serial' && ctx.session.wanted && (!port || ctx.session.conn.serialPort === port || onSerial());
    set({ phase: 'reboot', step: null, pct: 0, error: null, board: null, port: port || null });
    try {
      if (!picked.hex && onSerial()) { say('MAV_CMD_PREFLIGHT_REBOOT_SHUTDOWN 3'); await toBootloader(); }
      if (samePort) { resume = true; ctx.session.disconnect(); await wait(300); } // kapıyı bırak
      const onStep = (step, pct) => { const p = Math.round(pct); if (st.step !== step || st.pct !== p) { if (st.step !== step) say(step); set({ step, pct: p }); } };
      if (picked.hex) {
        set({ phase: 'wait' });
        open = await io.open(port, BL_BAUD);
        await io.set(open, { dtr: false, rts: false }); await wait(50); await io.set(open, { dtr: true, rts: true }); await wait(150);
        const p = new Stk500(open);
        await p.connect();
        me.writing = true; set({ phase: 'write' });
        await p.upload(picked.hex, onStep);
        await p.leave();
      } else {
        set({ phase: 'wait' });
        const b = await findBoard(port, me);
        open = b.s;
        set({ board: { ...b.info, platform: (picked.meta && picked.meta.p) || '' }, port: b.port });
        b.bl.check(picked.fw); // kimlik ve boyut: yazmadan önce
        if (await b.bl.sameFirmware(picked.fw)) {
          const go = await new Promise((resolve) => { me.answer = resolve; set({ phase: 'ask' }); });
          me.answer = null;
          if (!go) { await b.bl.reboot(); throw fail('cancelled'); }
          await b.bl.sync();
        }
        if (me.abort) { await b.bl.reboot(); throw fail('cancelled'); }
        me.writing = true; set({ phase: 'write' });
        await b.bl.upload(picked.fw, onStep);
        await b.bl.reboot();
      }
      me.writing = false;
      say('OK');
      set({ phase: 'done', step: null, pct: 100 });
      return state();
    } catch (e) {
      const code = e.code && /^[a-z]/i.test(e.code) ? e.code : 'error';
      say(`✕ ${code} ${e.message}`);
      set(code === 'cancelled' ? { phase: 'idle', step: null, pct: 0 } : { phase: 'failed', error: { code, detail: e.message, wrote: me.writing } });
      return { ok: false, error: code, detail: e.message };
    } finally {
      job = null;
      await io.close(open);
      set({});
      if (resume) setTimeout(() => { if (!job && !ctx.session.wanted && !disposed) ctx.session.connect().catch(() => {}); }, deps.resumeMs || 4000); // kart yeni yazılımla açılsın
    }
  }

  let disposed = false;
  return {
    loadIndex,
    methods: {
      state,
      async load({ force = false } = {}) {
        const r = await loadIndex({ force, onProgress: (p) => ctx.emit('download', p) }).finally(() => ctx.emit('download', null));
        return { ok: true, stale: r.stale, date: r.mtime, platforms: M.platforms(r.rows) };
      },
      ports: async () => ({ ok: true, ports: await ports(), session: ctx.session.conn.type === 'serial' ? ctx.session.conn.serialPort : null, online: onSerial() }),
      latest: ({ platform, channel }) => ({ ok: true, rows: shared ? M.latestFor(shared.rows, { platform, channel }) : [] }),
      query: (q) => ({ ok: true, ...(shared ? M.query(shared.rows, q) : { total: 0, rows: [], options: { platform: [], type: [], channel: [], format: [] } }) }),
      async notes(type) {
        const url = M.notesUrl(type);
        if (!url) throw fail('not_found');
        const r = await dl.get(url, dir('notes', `${type}.txt`), { maxAgeMs: 3600000 });
        if (!r.ok) throw fail(r.error, r.detail);
        return { ok: true, text: fs.readFileSync(r.file, 'utf8').slice(0, 400000), stale: r.stale };
      },
      pick: async (row) => { const r = shared && shared.rows.find((x) => x.u === (row && row.u)); if (!r) throw fail('not_found'); return pickUrl(r); },
      async pickFile() {
        if (job) throw fail('smBusy');
        const f = await ctx.openFile({ title: ctx.t('sm.fw.custom'), filters: [{ name: 'Firmware', extensions: ['apj', 'px4', 'hex'] }] });
        return f ? pickLocal(f) : { ok: false, error: 'cancelled' };
      },
      clear: () => { if (job) throw fail('smBusy'); picked = null; set({ phase: 'idle', error: null, board: null, step: null, pct: 0 }); return state(); },
      upload,
      answer: (yes) => { if (job && job.answer) job.answer(!!yes); },
      cancel: () => { if (!job) return { ok: true }; if (job.writing) throw fail('smWriting'); job.abort = true; if (job.answer) job.answer(false); return { ok: true }; },
      async bootloader() { if (!ctx.session.vehicle) throw fail('not_connected'); return toBootloader(); },
      // STM32'nin kendi DFU kipi (yazma işi STM32CubeProgrammer gibi bir araçla yapılır)
      async dfu() {
        const v = ctx.session.vehicle;
        if (!v) throw fail('not_connected');
        if (v.armed) throw fail('smArmed');
        const r = await v.command(246, [6, 0, 0, 0, 0, 0, 0], { retries: 0 });
        return r.ok || r.error === 'timeout' ? r : v.command(246, [42, 24, 71, 99, 0, 0, 0], { retries: 0 });
      },
      async embed() {
        const f = await ctx.openFile({ title: ctx.t('sm.fw.embedFw'), filters: [{ name: 'APJ', extensions: ['apj'] }] });
        if (!f) return { ok: false, error: 'cancelled' };
        const p = await ctx.openFile({ title: ctx.t('sm.fw.embedParams'), filters: [{ name: 'Param', extensions: ['param', 'parm', 'params', 'txt'] }] });
        if (!p) return { ok: false, error: 'cancelled' };
        const data = APJ.embedParams(fs.readFileSync(f), fs.readFileSync(p, 'utf8'));
        const out = await ctx.saveFile({ title: ctx.t('sm.fw.embed'), defaultPath: f.replace(/\.apj$/i, '-params.apj'), filters: [{ name: 'APJ', extensions: ['apj'] }], data });
        return out ? { ok: true, file: out } : { ok: false, error: 'cancelled' };
      },
    },
    dispose() { disposed = true; if (job) job.abort = true; if (job && job.answer) job.answer(false); },
    _pickLocal: pickLocal,
  };
}

module.exports = { name: 'smfw', create, _reset: () => { shared = null; } };
