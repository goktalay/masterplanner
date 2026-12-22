'use strict';

// Yapılandırma alanının benzetimi: MAVFTP (bellekte dosya sistemi), @PARAM/param.pck, SERIAL_CONTROL kabuğu, Lua REPL,
// PID_TUNING akışı, OSD5/6 parametre yuvaları, fabrika ayarına sıfırlama (FORMAT_VERSION = 0 + yeniden başlatma).
// Seçenekler (createSim): ftpDrop(yük, sıra) → true: yanıt kaybolur; ftpNoBurst; ftpNoTime (ListDirectoryWithTime yok); ftpBurst (toplu okuma boyu); ftp: false (MAVFTP yok)
// sim.ftp = { files: Map(yol → Buffer | null (klasör)), stats: { op: sayı } }, sim.defaults = Map(ad → varsayılan)

const path = require('path');
const { pack: ftpPack, unpack, OP, ERR, crc32, MAX_DATA } = require(path.join(__dirname, '..', '..', '..', 'src', 'cf2', 'mavftp.js'));
const { pack: pckPack } = require(path.join(__dirname, '..', '..', '..', 'src', 'cf2', 'parampck.js'));

const I8 = 2; const I16 = 4; const I32 = 6; const F = 9;
const params = [
  ['FORMAT_VERSION', 120, I16],
  ['ATC_RAT_RLL_IMAX', 0.5, F], ['ATC_RAT_RLL_FF', 0, F], ['ATC_RAT_RLL_FLTT', 20, F], ['ATC_RAT_RLL_FLTE', 0, F], ['ATC_RAT_RLL_FLTD', 20, F], ['ATC_RAT_RLL_SMAX', 0, F],
  ['ATC_RAT_PIT_IMAX', 0.5, F], ['ATC_RAT_PIT_FF', 0, F], ['ATC_RAT_PIT_FLTT', 20, F], ['ATC_RAT_PIT_FLTE', 0, F], ['ATC_RAT_PIT_FLTD', 20, F], ['ATC_RAT_PIT_SMAX', 0, F],
  ['ATC_RAT_YAW_D', 0, F], ['ATC_RAT_YAW_IMAX', 0.5, F], ['ATC_RAT_YAW_FF', 0, F], ['ATC_RAT_YAW_FLTT', 20, F], ['ATC_RAT_YAW_FLTE', 2.5, F], ['ATC_RAT_YAW_FLTD', 0, F], ['ATC_RAT_YAW_SMAX', 0, F],
  ['ATC_THR_MIX_MAN', 0.1, F], ['MOT_THST_EXPO', 0.65, F],
  ['PSC_POSXY_P', 1, F], ['PSC_VELXY_P', 2, F], ['PSC_VELXY_I', 1, F], ['PSC_VELXY_D', 0.5, F], ['PSC_VELXY_IMAX', 1000, F],
  ['PSC_POSZ_P', 1, F], ['PSC_VELZ_P', 5, F], ['PSC_ACCZ_P', 0.5, F], ['PSC_ACCZ_I', 1, F], ['PSC_ACCZ_D', 0, F], ['PSC_ACCZ_IMAX', 800, F],
  ['TUNE', 0, I8], ['TUNE_MIN', 0, F], ['TUNE_MAX', 0, F],
  ...[6, 7, 8, 9, 10, 11, 12].map((n) => [`RC${n}_OPTION`, n === 7 ? 17 : 0, I16]),
  ['AUTOTUNE_AXES', 7, I8], ['AUTOTUNE_AGGR', 0.1, F], ['AUTOTUNE_MIN_D', 0.001, F],
  ['INS_HNTCH_ENABLE', 1, I8], ['INS_HNTCH_MODE', 1, I8], ['INS_HNTCH_REF', 0.35, F], ['INS_HNTCH_FREQ', 80, F], ['INS_HNTCH_BW', 40, F], ['INS_HNTCH_ATT', 40, F], ['INS_HNTCH_HMNCS', 3, I32], ['INS_HNTCH_OPTS', 0, I16], ['INS_HNTCH_FM_RAT', 1, F],
  ['INS_HNTC2_ENABLE', 0, I8], ['INS_LOG_BAT_MASK', 0, I8], ['INS_LOG_BAT_OPT', 0, I8], ['INS_LOG_BAT_CNT', 1024, I16], ['INS_GYRO_RATE', 1, I8],
  ['GCS_PID_MASK', 0, I16], ['SCHED_LOOP_RATE', 400, I16],
  ['SCR_ENABLE', 1, I8], ['SCR_HEAP_SIZE', 204800, I32], ['SCR_VM_I_COUNT', 10000, I32], ['SCR_DEBUG_OPTS', 0, I8], ['SCR_USER1', 0, F], ['SCR_USER2', 0, F],
  ...['EXT_STAT', 'EXTRA1', 'EXTRA2', 'EXTRA3', 'PARAMS', 'POSITION', 'RAW_CTRL', 'RAW_SENS', 'RC_CHAN'].flatMap((n) => [[`SR0_${n}`, 4, I16], [`SR1_${n}`, 0, I16]]),
  ['OSD_TYPE', 1, I8], ['OSD_CHAN', 0, I8], ['OSD_SW_METHOD', 0, I8], ['OSD_UNITS', 0, I8], ['OSD_FONT', 0, I8], ['OSD_OPTIONS', 1, I16], ['OSD_H_OFFSET', 32, I8], ['OSD_V_OFFSET', 16, I8], ['OSD_MSG_TIME', 10, I8], ['OSD_W_RSSI', 30, I8], ['OSD_W_NSAT', 9, I8], ['OSD_W_BATVOLT', 10, F], ['OSD_ARM_SCR', 0, I8], ['OSD_DSARM_SCR', 0, I8], ['OSD_FS_SCR', 0, I8],
];
// Aracın OSD öğeleri [ad, açık, x, y] (AP_OSD_Screen varsayılanları)
const OSD_ITEMS = [['ALTITUDE', 1, 23, 8], ['BAT_VOLT', 1, 24, 1], ['RSSI', 1, 1, 1], ['CURRENT', 1, 25, 2], ['BATUSED', 1, 23, 3], ['SATS', 1, 1, 3], ['FLTMODE', 1, 2, 8], ['MESSAGE', 1, 2, 6], ['GSPEED', 1, 2, 14], ['HORIZON', 1, 14, 8], ['HOME', 1, 14, 1], ['HEADING', 1, 13, 2], ['THROTTLE', 1, 24, 11], ['COMPASS', 1, 15, 3], ['WIND', 0, 2, 12], ['ASPEED', 0, 2, 13], ['VSPEED', 1, 24, 9], ['ROLLA', 0, 13, 11], ['GPSLAT', 1, 9, 13], ['GPSLONG', 1, 9, 14], ['CLK', 0, 0, 0], ['FLTIME', 0, 23, 10], ['BAT2_VLT', 0, 0, 0], ['CALLSIGN', 0, 0, 0], ['LINK_Q', 0, 1, 1], ['STATS', 0, 0, 0]];
for (let s = 1; s <= 4; s++) {
  params.push([`OSD${s}_ENABLE`, s <= 1 ? 1 : 0, I8], [`OSD${s}_CHAN_MIN`, 900, I16], [`OSD${s}_CHAN_MAX`, 2100, I16], [`OSD${s}_TXT_RES`, 0, I8]);
  for (const [n, en, x, y] of OSD_ITEMS) params.push([`OSD${s}_${n}_EN`, s === 1 ? en : 0, I8], [`OSD${s}_${n}_X`, x, I8], [`OSD${s}_${n}_Y`, y, I8]);
}
const SLOTS = { 5: ['ATC_RAT_RLL_P', 'ATC_RAT_RLL_I', 'ATC_RAT_RLL_D'], 6: ['WPNAV_SPEED'] };
for (const s of [5, 6]) { params.push([`OSD${s}_ENABLE`, 0, I8]); for (let i = 1; i <= 9; i++) params.push([`OSD${s}_PARAM${i}_EN`, i <= SLOTS[s].length ? 1 : 0, I8], [`OSD${s}_PARAM${i}_X`, 2, I8], [`OSD${s}_PARAM${i}_Y`, i + 1, I8]); }

const HELLO = `-- örnek betik\nfunction update()\n  gcs:send_text(6, "merhaba")\n  return update, 1000\nend\nreturn update()\n`;

function attach(api) {
  const { sim, opts, send, statustext, on, onCommand, later, every, start } = api;
  const files = new Map([['/APM', null], ['/APM/LOGS', null], ['/APM/scripts', null], ['/APM/TERRAIN', null]]);
  const log = Buffer.alloc(150000); for (let i = 0; i < log.length; i++) log[i] = (i * 31 + (i >> 8)) & 255;
  files.set('/APM/LOGS/00000001.BIN', log);
  files.set('/APM/LOGS/LASTLOG.TXT', Buffer.from('1\r\n'));
  files.set('/APM/scripts/hello.lua', Buffer.from(HELLO));
  const defaults = sim.defaults = new Map([...sim.params].map(([n, p]) => [n, p.value]));
  for (const [n, v] of [['BATT_CAPACITY', 3300], ['RTL_ALT', 1500], ['FRAME_CLASS', 0], ['BATT_LOW_VOLT', 10.5], ['BATT_FS_LOW_ACT', 0], ['ATC_ACCEL_Y_MAX', 27000], ['RC7_OPTION', 0], ['INS_HNTCH_ENABLE', 0]]) if (defaults.has(n)) defaults.set(n, v);
  const stats = {};
  sim.ftp = { files, stats };

  // ---- MAVFTP sunucusu (GCS_FTP.cpp davranışı) ----
  let session = null; let last = null; let replyNo = 0;
  const norm = (p) => { let s = p.toString('utf8').replace(/\0.*$/, '').replace(/\/{2,}/g, '/'); if (s.length > 1) s = s.replace(/\/+$/, ''); if (!s.startsWith('/') && !s.startsWith('@')) s = `/APM/${s}`; return s; };
  const parent = (p) => p.slice(0, Math.max(1, p.lastIndexOf('/'))) || '/';
  const virtual = (p) => {
    if (p.startsWith('@PARAM/param.pck')) { const list = [...sim.params].map(([name, x]) => ({ name, value: x.type === F ? Math.fround(x.value) : x.value, type: x.type })); const d = /withdefaults=1/.test(p) ? new Map([...defaults].map(([n, v]) => [n, sim.params.get(n) && sim.params.get(n).type === F ? Math.fround(v) : v])) : null; return pckPack(list, { defaults: d, boundary: 110 }); }
    if (p === '@SYS/uarts.txt') return Buffer.from('UARTV1\nSERIAL0 OTG1  TX* 48213 RX* 1021\nSERIAL1 UART7 TX  0 RX  0\n');
    if (p === '@SYS/threads.txt') return Buffer.from('ThreadsV1\nISR           PRI=255 sp=0x30000000 STACK=1184/1536\nmain          PRI=182 sp=0x20000600 STACK=5128/8192\n');
    if (p === '@SYS/memory.txt') return Buffer.from('MemInfoV2\nDMA-capable free: 178432\n');
    return null;
  };
  const get = (p) => { const v = virtual(p); return v || files.get(p); };
  const reply = (r) => {
    replyNo++;
    if (opts.ftpDrop && opts.ftpDrop(r, replyNo)) return;
    send('FILE_TRANSFER_PROTOCOL', { target_network: 0, target_system: 255, target_component: 0, payload: ftpPack(r) });
  };
  const listing = (dir, withTime) => {
    const kids = [];
    if (dir === '@SYS') for (const n of ['uarts.txt', 'threads.txt', 'memory.txt']) kids.push(`F${n}\t${virtual(`@SYS/${n}`).length}`);
    else if (dir === '@PARAM') kids.push('Fparam.pck\t1048576');
    else {
      if (dir !== '/' && (!files.has(dir) || files.get(dir) !== null)) return null;
      for (const [p, data] of files) { if (p === '/' || p === dir || parent(p) !== dir) continue; const n = p.slice(p.lastIndexOf('/') + 1); const tail = withTime ? '\t1765000000' : ''; kids.push(data === null ? `D${n}${withTime ? `\t0${tail}` : ''}` : `F${n}\t${data.length}${tail}`); }
      if (dir === '/') kids.push(...['@PARAM', '@SYS'].map((n) => `D${n}${withTime ? '\t0\t0' : ''}`));
      else kids.unshift(`D.${withTime ? '\t0\t0' : ''}`, `D..${withTime ? '\t0\t0' : ''}`);
    }
    return kids;
  };
  function handle(q) {
    const r = { seq: (q.seq + 1) & 0xffff, session: q.session, opcode: OP.Ack, reqOpcode: q.opcode, offset: q.offset, data: Buffer.alloc(0) };
    const nak = (code, errno) => { r.opcode = OP.Nak; r.data = Buffer.from(errno === undefined ? [code] : [code, errno]); return r; };
    const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
    const p = norm(q.data);
    switch (q.opcode) {
      case OP.TerminateSession: case OP.ResetSessions: session = null; return r;
      case OP.ListDirectoryWithTime: case OP.ListDirectory: {
        const withTime = q.opcode === OP.ListDirectoryWithTime;
        if (withTime && opts.ftpNoTime) return nak(ERR.UnknownCommand);
        const kids = listing(p, withTime);
        if (!kids) return nak(ERR.FileNotFound);
        if (q.offset >= kids.length) return nak(ERR.EOF);
        const parts = []; let n = 0;
        for (const k of kids.slice(q.offset)) { const b = Buffer.from(`${k}\0`); if (n + b.length > MAX_DATA) break; parts.push(b); n += b.length; }
        r.data = Buffer.concat(parts);
        return r;
      }
      case OP.OpenFileRO: {
        if (session) return nak(ERR.NoSessionsAvailable);
        const d = get(p); if (!d) return nak(ERR.FileNotFound);
        session = { path: p, data: d };
        r.data = u32(p.startsWith('@PARAM') ? 1048576 : d.length); // gerçek araç param.pck boyunu bilmez, 1 MB bildirir
        return r;
      }
      case OP.CreateFile: case OP.OpenFileWO:
        if (session) return nak(ERR.NoSessionsAvailable);
        if (p.startsWith('@') || files.get(parent(p)) !== null && parent(p) !== '/') return nak(ERR.FailErrno, 2);
        if (q.opcode === OP.CreateFile || !files.has(p)) files.set(p, Buffer.alloc(0));
        session = { path: p, write: true };
        return r;
      case OP.ReadFile:
        if (!session || session.write) return nak(ERR.InvalidSession);
        if (q.offset >= session.data.length) return nak(ERR.EOF);
        r.data = session.data.subarray(q.offset, q.offset + Math.min(q.size || MAX_DATA, MAX_DATA));
        return r;
      case OP.WriteFile: {
        if (!session || !session.write) return nak(ERR.InvalidSession);
        const old = files.get(session.path); const end = q.offset + q.data.length;
        const b = Buffer.alloc(Math.max(old.length, end)); old.copy(b); q.data.copy(b, q.offset);
        files.set(session.path, b);
        if (sim.ftp.onWrite) sim.ftp.onWrite(session.path, q.offset, Buffer.from(q.data));
        return r;
      }
      case OP.RemoveFile: if (!files.has(p) || files.get(p) === null) return nak(ERR.FailErrno, 2); files.delete(p); return r;
      case OP.CreateDirectory: if (files.has(p)) return nak(ERR.FailErrno, 17); files.set(p, null); return r;
      case OP.RemoveDirectory: if (files.get(p) !== null) return nak(ERR.FailErrno, 2); if ([...files.keys()].some((k) => k !== p && parent(k) === p)) return nak(ERR.FailErrno, 13); files.delete(p); return r;
      case OP.Rename: { const [a, b] = q.data.toString('utf8').split('\0').map((x) => norm(Buffer.from(x))); if (!files.has(a)) return nak(ERR.FailErrno, 2); for (const [k, v] of [...files]) if (k === a || k.startsWith(`${a}/`)) { files.delete(k); files.set(b + k.slice(a.length), v); } return r; }
      case OP.CalcFileCRC32: { const d = get(p); if (!d) return nak(ERR.FileNotFound); r.data = u32(crc32(d)); return r; }
      default: return nak(ERR.UnknownCommand);
    }
  }
  on('FILE_TRANSFER_PROTOCOL', (f) => {
    if (opts.ftp === false) return true;
    const q = unpack(f.payload);
    stats[q.opcode] = (stats[q.opcode] || 0) + 1;
    if (last && last.seq === ((q.seq + 1) & 0xffff) && last.reqOpcode === q.opcode) { reply(last); return true; } // yinelenen istek: son yanıt
    if (q.opcode === OP.BurstReadFile && !opts.ftpNoBurst) {
      if (!session || session.write) { last = { seq: q.seq + 1, session: q.session, opcode: OP.Nak, reqOpcode: q.opcode, offset: q.offset, data: Buffer.from([ERR.InvalidSession]) }; reply(last); return true; }
      const s = session; const size = q.size || MAX_DATA; const max = opts.ftpBurst || 200;
      let i = 0; let seq = q.seq; let off = q.offset;
      const step = () => {
        for (let n = 0; n < 40; n++) {
          if (session !== s) return;
          seq = (seq + 1) & 0xffff;
          const part = s.data.subarray(off, off + size);
          if (!part.length) { last = { seq, session: q.session, opcode: OP.Nak, reqOpcode: q.opcode, offset: off, data: Buffer.from([ERR.EOF]) }; reply(last); return; }
          last = { seq, session: q.session, opcode: OP.Ack, reqOpcode: q.opcode, offset: off, burstComplete: i === max - 1, data: part };
          reply(last); off += part.length;
          if (++i >= max) return;
        }
        later(step, 1);
      };
      step();
      return true;
    }
    last = handle(q); reply(last);
    return true;
  });

  // ---- SERIAL_CONTROL: ChibiOS/NSH benzeri kabuk (aygıt 10) ----
  let line = '';
  const shellOut = (text) => { const b = Buffer.from(text); for (let i = 0; i < b.length; i += 70) { const d = b.subarray(i, i + 70); send('SERIAL_CONTROL', { device: 10, flags: 1, count: d.length, data: d }); } };
  const shell = (cmd) => ({ help: 'help uname ps ver\r\n', uname: 'NuttX ArduPilot sim\r\n', ver: 'ArduCopter V4.5.7 (sim)\r\n', ps: 'main RUNNING\r\nlog_io WAITING\r\n' }[cmd] || (cmd ? `nsh: ${cmd}: command not found\r\n` : ''));
  on('SERIAL_CONTROL', (f) => {
    if (f.device !== 10) return true;
    for (const c of f.data.slice(0, f.count)) { if (c === 13 || c === 10) { shellOut(`${line}\r\n${shell(line.trim())}nsh> `); line = ''; } else line += String.fromCharCode(c); }
    return true;
  });

  // ---- Lua REPL (MAV_CMD_SCRIPTING 0 = başlat, 1 = durdur) ----
  onCommand(42701, (c) => {
    if (!sim.params.get('SCR_ENABLE').value) return 3;
    if (c.param1 === 0) { files.set('/APM/repl', null); files.set('/APM/repl/in', Buffer.alloc(0)); files.set('/APM/repl/out', Buffer.from('> ')); }
    return 0;
  });
  let replLine = '';
  sim.ftp.onWrite = (p, off, data) => {
    if (p !== '/APM/repl/in') return;
    replLine += data.toString('utf8');
    let i;
    while ((i = replLine.indexOf('\n')) >= 0) {
      const cmd = replLine.slice(0, i).trim(); replLine = replLine.slice(i + 1);
      const m = /^=?\s*(\d+)\s*([+*-])\s*(\d+)$/.exec(cmd);
      const out = m ? String(m[2] === '+' ? +m[1] + +m[3] : m[2] === '-' ? m[1] - m[3] : m[1] * m[3]) : /^".*"$/.test(cmd) ? cmd.slice(1, -1) : 'nil';
      files.set('/APM/repl/out', Buffer.concat([files.get('/APM/repl/out') || Buffer.alloc(0), Buffer.from(`${out}\n> `)]));
    }
  };

  // ---- PID_TUNING: GCS_PID_MASK'taki eksenler, 10 Hz ----
  start(() => every(() => {
    const mask = Number((sim.params.get('GCS_PID_MASK') || {}).value || 0);
    const s = Date.now() / 1000;
    for (let a = 1; a <= 4; a++) if (mask & (1 << (a - 1))) { const d = 40 * Math.sin(s * 2 + a); const e = 40 * Math.sin(s * 2 + a - 0.12); send('PID_TUNING', { axis: a, desired: d, achieved: e, FF: 0, P: (d - e) * 0.0135, I: 0.02 * Math.sin(s), D: 0.004 * Math.cos(s * 7), SRate: 1, PDmod: 1 }); }
  }, 100));

  // ---- OSD5/6 parametre yuvaları ----
  const slots = sim.osdSlots = {}; for (const s of [5, 6]) for (let i = 1; i <= 9; i++) slots[`${s}.${i}`] = { name: SLOTS[s][i - 1] || '', type: 0, min: 0, max: 1, inc: 0.01 };
  on('OSD_PARAM_SHOW_CONFIG', (f) => { const x = slots[`${f.osd_screen}.${f.osd_index}`]; send('OSD_PARAM_SHOW_CONFIG_REPLY', { request_id: f.request_id, result: x ? 0 : 1, param_id: x ? x.name : '', min_value: x ? x.min : 0, max_value: x ? x.max : 0, increment: x ? x.inc : 0, config_type: x ? x.type : 0 }); return true; });
  on('OSD_PARAM_CONFIG', (f) => { const ok = sim.params.has(f.param_id); if (ok) slots[`${f.osd_screen}.${f.osd_index}`] = { name: f.param_id, type: f.config_type, min: f.min_value, max: f.max_value, inc: f.increment }; send('OSD_PARAM_CONFIG_REPLY', { request_id: f.request_id, result: ok ? 0 : 3 }); return true; });

  onCommand(245, (c) => { if (c.param1 === 1) statustext('Parameters saved'); return 0; });
  onCommand(246, () => { const v = sim.params.get('FORMAT_VERSION'); if (v && v.value === 0) { for (const [n, d] of defaults) if (sim.params.has(n)) sim.params.get(n).value = d; } return undefined; });
}

module.exports = { params, attach };
