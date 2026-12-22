'use strict';

// Kayıt indirme benzetimi: LOG_REQUEST_LIST / LOG_REQUEST_DATA / LOG_ERASE / LOG_REQUEST_END (ArduPilot AP_Logger_MAVLinkLogTransfer.cpp).
// Kayıtlar gerçekten çözümlenebilir DataFlash dosyalarıdır (src/lg/tools/gen-log.js). Seçenek: logs: [{ id, data, utc }], logDrop: 0…1 kayıp oranı, logRate (paket/ms)
const { generate } = require('../../../src/lg/tools/gen-log');
let made = null;
const DAY = Date.UTC(2026, 4, 12, 9, 30, 0);
const build = () => (made ||= [{ id: 2, utc: DAY / 1000, data: generate({ seconds: 60, batch: true, startUtc: DAY }) }, { id: 3, utc: DAY / 1000 + 5400, data: generate({ seconds: 35, batch: false, startUtc: DAY + 5400000, seed: 11 }) }]);

module.exports = { params: [['LOG_BACKEND_TYPE', 1, 2], ['LOG_BITMASK', 176126, 6], ['LOG_DISARMED', 0, 2], ['LOG_FILE_DSRMROT', 0, 2]], attach({ sim, opts, send, on, later, start }) {
  let logs = null; const get = () => (logs ||= opts.logs || build()); const st = sim.log = { requests: [], erased: 0, dropped: 0, get logs() { return get(); } }; let run = 0;
  // MAVFTP dosya listesinde de görünsün (cf2 eklentisi kuruluysa)
  start(() => { if (sim.ftp && opts.ftpLogs !== false) for (const l of get()) sim.ftp.files.set(`/APM/LOGS/${String(l.id).padStart(8, '0')}.BIN`, l.data); });
  on('LOG_REQUEST_LIST', (f) => {
    const l = get(); st.requests.push(['list', f.start, f.end]); if (!l.length) { send('LOG_ENTRY', { id: 0, num_logs: 0, last_log_num: 0, time_utc: 0, size: 0 }); return true; }
    const last = Math.max(...l.map((x) => x.id)); for (const x of l) if (x.id >= f.start && x.id <= f.end) { if (opts.dropEntry && !st.dropEntry) { st.dropEntry = true; continue; } send('LOG_ENTRY', { id: x.id, num_logs: l.length, last_log_num: last, time_utc: x.utc, size: x.data.length }); } return true;
  });
  on('LOG_REQUEST_DATA', (f) => {
    st.requests.push(['data', f.id, f.ofs, f.count]); const x = get().find((q) => q.id === f.id); if (!x) return true; const my = ++run; let o = f.ofs; const end = Math.min(x.data.length, f.ofs + f.count);
    const step = () => { if (my !== run) return; for (let k = 0; k < (opts.logRate || 60) && o < end; k++) { const n = Math.min(90, x.data.length - o); if (opts.logDrop && Math.random() < opts.logDrop) st.dropped++; else send('LOG_DATA', { id: f.id, ofs: o, count: n, data: Buffer.concat([x.data.subarray(o, o + n), Buffer.alloc(90 - n)]) }); o += 90; } if (o < end) later(step, 1); }; step(); return true;
  });
  on('LOG_REQUEST_END', () => { run++; return true; });
  on('LOG_ERASE', () => { logs = []; st.erased++; if (sim.ftp) for (const k of [...sim.ftp.files.keys()]) if (/^\/APM\/LOGS\/.*\.BIN$/.test(k)) sim.ftp.files.delete(k); return true; });
} };
