'use strict';
// SiK telsiz hizmeti: AT/RT ayarları, RSSI, terminal, yazılım yükleme (MP: Radio/, SikRadio/).
const fs = require('fs');
const path = require('path');
const { SikModem, check, toFile, fromFile, parseRssi } = require('../hw/sik');
const { Uploader, BOARDS, xmodemSend } = require('../hw/sikboot');
const { parseIhex } = require('../hw/ihex');
const { sleep, err } = require('../hw/port');
const { openPort, portMethods } = require('../hw/ports');

const BOOT_BAUD = 115200;
const BOOTX_BAUD = 57600;
const CERTIFIED = 'HastaLaVistaBaby'; // üreticinin ülke kilidine uygun yazılım işareti (RFD900x)
const RFD = 'https://files.rfdesign.com.au/Files/firmware/';
const TOKENS = { 0x43: ['RFD900A'], 0x81: ['RFD900U'], 0x82: ['RFD900P'], 0x83: ['RFD900x', 'RFD900X'], 0x88: ['RFD900ux', 'RFD900UX'] };

function firmwareUrl(board, beta) {
  const b = BOARDS[board] || {};
  if (b.url) return `https://firmware.ardupilot.org/SiK/${beta ? 'beta' : 'stable'}/radio~${b.url}.ihx`;
  if (board === 0x81 || board === 0x82) return `${RFD}${encodeURIComponent(`${beta ? 'MPSiK V2.6' : 'RFDSiK V1.9'} rfd900${board === 0x81 ? 'u' : 'p'}.ihx`)}`;
  if (board === 0x83) return `${RFD}${encodeURIComponent('RFDSiK V2.60 rfd900x.bin')}`;
  return null;
}

function create(ctx) {
  let port = null; let modem = null; let mode = 'closed'; let baud = 57600; let opened = null;
  let busy = false; let cancel = false; let stopStream = null; let last = null; let logFile = null;

  const status = () => ({ ok: true, open: !!port, mode, port: opened, baud, busy });
  const push = () => ctx.emit('state', status());
  const setMode = (m) => { mode = m; push(); };
  const progress = (stage, ratio) => ctx.emit('progress', { stage, ratio });

  async function exclusive(fn) {
    if (busy) return { ok: false, error: 'busy' };
    busy = true; cancel = false; push();
    try { return await fn(); } finally { busy = false; push(); }
  }
  const need = () => { if (!port || port.closed) throw err('not_connected'); };
  async function endStream() { if (stopStream) { const f = stopStream; stopStream = null; await f(); } }
  async function commandMode() { need(); await endStream(); if (!(await modem.enter())) throw err('hw_no_at'); mode = 'command'; }

  async function close() {
    const p = port; port = null; modem = null; opened = null;
    stopStream = null; mode = 'closed'; if (p) { p.removeAllListeners('close'); await p.close(); }
    push();
  }

  // ─── Önyükleyici ────────────────────────────────────────────────────────────
  async function inBootX() {
    await port.setBaud(BOOTX_BAUD); await sleep(200);
    await port.write('U'); await sleep(200); await port.write('\r\n'); await sleep(200);
    port.flush(); await port.write('CHIPID\r\n');
    const i = await port.waitFor(['RFD900xSub:1', 'RFD900uxSub:1', 'RFD900xSub:2', 'RFD900uxSub:2'], 500);
    return i < 0 ? 0 : [0x83, 0x88, 0x84, 0x85][i];
  }
  async function bootloader(board) {
    if ((BOARDS[board] || {}).x) { const id = await inBootX(); if (id) return { x: true, id }; }
    await port.setBaud(BOOT_BAUD); await sleep(100);
    const up = new Uploader(port);
    if (await up.trySync(3)) return { up, ...(await up.device()) };
    const id = await inBootX();
    if (id) return { x: true, id };
    await port.setBaud(baud);
    return null;
  }
  async function getImage(source, board) {
    if (source === 'file') {
      const file = await ctx.openFile({ filters: [{ name: 'SiK', extensions: ['ihx', 'hex', 'bin', 'gbl'] }] });
      if (!file) throw err('user');
      return { name: path.basename(file), data: await fs.promises.readFile(file) };
    }
    const url = firmwareUrl(board, source === 'beta');
    if (!url) throw err('hw_fw_none');
    progress('download', 0);
    let r; try { r = await ctx.fetch(url); } catch (e) { throw err('hw_download', e.message); }
    if (!r.ok) throw err('hw_download', `HTTP ${r.status} · ${url}`);
    return { name: decodeURIComponent(url.split('/').pop()), data: Buffer.from(await r.arrayBuffer()) };
  }

  async function flash({ source = 'stable' } = {}) {
    need(); await endStream();
    progress('mode', 0);
    let board = 0; let locked = false;
    if (await modem.enter(2)) {
      board = Number(await modem.command('ATI2').then((s) => s.replace(/^\[\d+\]/, '').trim())) || 0;
      if ((BOARDS[board] || {}).x) {
        const cc = Number((await modem.command(`AT+C${board >= 0x84 && board <= 0x85 ? 51 : 32}?`)).trim());
        locked = Number.isFinite(cc) && cc > 0 && cc !== 255;
      }
    }
    let boot = null;
    if (!board) { boot = await bootloader(0); if (!boot) throw err('hw_no_boot'); board = boot.id; }
    const image = await getImage(source, board);
    const isX = !!(BOARDS[board] || {}).x;
    const hex = isX ? null : parseIhex(image.data.toString('latin1'));
    const blob = isX ? image.data : Buffer.concat(hex.blocks.map((b) => b.data));
    if (TOKENS[board] && !TOKENS[board].some((s) => blob.includes(s))) throw err('hw_fw_board', image.name);
    if (isX && !blob.includes(CERTIFIED)) { if (locked) throw err('hw_fw_locked'); if (boot) throw err('hw_fw_unknown_lock'); }
    progress('boot', 0);
    if (!boot) { await port.write('\r\n'); await sleep(100); await port.write('AT&UPDATE\r\n'); await sleep(300); boot = await bootloader(board); }
    if (!boot) throw err('hw_no_boot');
    setMode('boot');
    const onP = (stage, ratio) => progress(stage, ratio);
    if (boot.x) {
      const fast = board === 0x84 || board === 0x85;
      if (fast) { await port.write('BAUDHI\r\n'); if ((await port.waitFor('OK', 500)) >= 0) await port.setBaud(1200000); }
      await port.write('\r'); await sleep(100); port.flush(); await port.write('UPLOAD\r');
      if ((await port.waitFor('Ready\r\n', 5000)) < 0 || (await port.waitFor('C', 5000)) < 0) throw err('hw_xmodem');
      await xmodemSend(port, image.data, onP, () => cancel);
      await sleep(100); await port.write('\r\n'); await sleep(100); await port.write('BOOTNEW\r\n');
    } else await boot.up.upload(hex, onP, () => cancel);
    await sleep(300); await port.setBaud(baud); setMode('open');
    progress('done', 1);
    return { ok: true, name: image.name, board: (BOARDS[board] || {}).name || board };
  }

  async function log(text) { try { await fs.promises.appendFile(logFile, text); } catch { /* kayıt klasörü yazılamıyor */ } }

  return {
    methods: {
      ...portMethods(ctx),
      status,
      async open({ path: p, baud: b }) {
        if (port) await close();
        baud = Number(b) || 57600;
        port = await openPort(ctx, { path: p, baud });
        modem = new SikModem(port, { guardMs: 1200 });
        opened = p; mode = 'open';
        port.on('close', () => { if (port) { port = null; modem = null; opened = null; stopStream = null; mode = 'closed'; push(); ctx.emit('closed', {}); } });
        push();
        return status();
      },
      close: async () => { cancel = true; if (port && !busy && mode === 'command') { try { await modem.leave(); } catch { /* kapanıyor */ } } await close(); return { ok: true }; },
      cancel: () => { cancel = true; return { ok: true }; },

      load: () => exclusive(async () => {
        await commandMode();
        await modem.command('AT&T', { retry: false });
        const local = await modem.read(false, (s) => progress(s));
        if (!local) throw err('hw_no_at');
        const remote = await modem.read(true, (s) => progress(s));
        await modem.leave(); mode = 'open';
        last = { local, remote };
        return { ok: true, local, remote };
      }),
      /** { local:[{name,reg,value}], remote:[…], localKey, remoteKey } — yalnız değişenler */
      save: ({ local = [], remote = [], localKey, remoteKey } = {}) => exclusive(async () => {
        const all = (side, ch) => Object.fromEntries([...((last && last[side] && last[side].settings) || []), ...ch].map((s) => [s.name, s.value]));
        for (const [side, ch] of [['local', local], ['remote', remote]]) if (ch.length && check(all(side, ch)).includes('freq')) return { ok: false, error: 'hw_freq' };
        for (const k of [localKey, remoteKey]) if (k && !/^[0-9a-f]+$/i.test(k)) return { ok: false, error: 'hw_key' };
        await commandMode();
        await modem.command('AT&T', { retry: false });
        const failed = [];
        if (last && last.remote && (remote.length || remoteKey)) { progress('remote'); failed.push(...(await modem.writeSettings(true, remote, { key: remoteKey })).map((n) => `R:${n}`)); }
        progress('local');
        failed.push(...(await modem.writeSettings(false, local, { key: localKey })));
        if (last && last.remote && (remote.length || remoteKey)) if (!(await modem.commit(true))) failed.push('RT&W');
        if (!(await modem.commit(false))) failed.push('AT&W');
        mode = 'open';
        return failed.length ? { ok: false, error: 'hw_set', detail: failed.join(', ') } : { ok: true };
      }),
      reset: (withRemote) => exclusive(async () => {
        await commandMode();
        if (withRemote) await modem.factoryReset(true);
        const ok = await modem.factoryReset(false); mode = 'open';
        return ok ? { ok: true } : { ok: false, error: 'hw_set' };
      }),
      restart: (remote) => exclusive(async () => { await commandMode(); await port.write(`${remote ? 'RT' : 'AT'}Z\r\n`); await sleep(200); if (remote) await modem.leave(); mode = 'open'; return { ok: true }; }),
      failsafe: (remote) => exclusive(async () => { await commandMode(); const p = remote ? 'RT' : 'AT'; const ok = await modem.ok(`${p}&R`); await modem.command(`${p}&W`); await modem.leave(); mode = 'open'; return ok ? { ok: true } : { ok: false, error: 'hw_set' }; }),

      rssiStart: () => exclusive(async () => {
        await commandMode();
        const r = await modem.command('AT&T=RSSI');
        if (!/RSSI/i.test(r)) throw err('hw_no_rssi');
        await modem.leave();
        logFile = path.join(ctx.dirs.logs(), `radio-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.csv`);
        await log('time,rssi,remrssi,noise,remnoise,ecc,temp\n');
        port.stream(true); let text = '';
        const on = (d) => {
          text += d.toString('latin1'); let i;
          while ((i = text.indexOf('\n')) >= 0) {
            const v = parseRssi(text.slice(0, i)); text = text.slice(i + 1);
            if (v) { ctx.emit('rssi', { t: Date.now(), ...v }); log(`${new Date().toISOString()},${v.rssi},${v.remRssi},${v.noise},${v.remNoise},${v.ecc ?? ''},${v.temp ?? ''}\n`); }
          }
          if (text.length > 4096) text = text.slice(-256);
        };
        port.on('data', on);
        const feed = setInterval(() => { if (port) port.write('ABCDEFGHIJKLMNOPQRSTUVWXYZ\r\n').catch(() => {}); }, 200);
        stopStream = async () => { clearInterval(feed); if (!port) return; port.off('data', on); port.stream(false); if (await modem.enter()) { await modem.command('AT&T'); await modem.leave(); } mode = 'open'; };
        mode = 'rssi';
        return { ok: true, file: logFile };
      }),
      termStart: () => exclusive(async () => {
        await commandMode();
        port.stream(true);
        const on = (d) => ctx.emit('term', d.toString('latin1'));
        port.on('data', on);
        stopStream = async () => { if (!port) return; port.off('data', on); port.stream(false); await modem.leave(); mode = 'open'; };
        mode = 'terminal';
        return { ok: true };
      }),
      termSend: async (line) => { need(); const s = String(line).slice(0, 200); await port.write(s === '+++' ? s : `${s}\r\n`); return { ok: true }; },
      stopStream: () => exclusive(async () => { await endStream(); return { ok: true }; }),

      flash: (o) => exclusive(async () => { try { return await flash(o); } catch (e) { if (port && !port.closed) { await port.setBaud(baud).catch(() => {}); mode = 'open'; } throw e; } }),
      exportFile: async (settings, key) => { const f = await ctx.saveFile({ defaultPath: 'sik-radio.txt', filters: [{ name: 'TXT', extensions: ['txt', 'ini'] }], data: toFile(settings, key) }); return f ? { ok: true, path: f } : { ok: false, error: 'user' }; },
      importFile: async () => { const f = await ctx.openFile({ filters: [{ name: 'TXT', extensions: ['txt', 'ini'] }] }); if (!f) return { ok: false, error: 'user' }; const values = fromFile(await fs.promises.readFile(f, 'utf8')); return Object.keys(values).length ? { ok: true, values } : { ok: false, error: 'hw_file' }; },
    },
    dispose() { cancel = true; if (stopStream) stopStream = null; if (port) port.close(); },
  };
}

module.exports = { name: 'hwradio', create, firmwareUrl };
