'use strict';

// Araçtan kayıt indirme: kayıp paketler, eksik liste, iptal, silme, MAVFTP; hizmet uçtan uca (test/sim/ext/lg.js)
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { createSim } = require('./sim/vehicle-sim');
const { MavVehicle } = require('../src/mav/vehicle');
const { LogDownloader } = require('../src/lg/logdl');
const { waitFor, tmp } = require('./helpers');

const blob = (n) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + (i >> 8)) & 255));
async function rig(simOpts = {}, load = {}) {
  const sim = createSim({ tcp: 0, interactive: true, ...simOpts }); await sim.start(); const v = new MavVehicle({ type: 'tcp', host: '127.0.0.1', port: sim.tcpPort }, {}); const session = new EventEmitter(); const events = []; const made = {}; const store = { ...load }; const dir = fs.mkdtempSync(path.join(tmp, 'dl-')); const trash = [];
  v.on('message', (m) => session.emit('message', m));
  const ctx = (name) => ({ session, vehicle: () => v, onVehicle: (fn) => { fn(v); return () => {}; }, emit: (event, data) => events.push({ service: name, event, data }), service: (n) => (made[n] ||= require(path.join('..', 'src', 'services', n)).create(ctx(n))), t: (k) => k, load: (k, d) => (k in store ? store[k] : d), save: (k, x) => { store[k] = x; }, dirs: { logs: () => dir }, openFile: async () => null, saveFile: async ({ defaultPath }) => defaultPath, lgTiming: { entry: 400, data: 300, gap: 80, retries: 4 }, shell: { trashItem: async (f) => { trash.push(f); fs.rmSync(f); } } });
  await v.connect(); await waitFor(() => v.ready, 8000, 'bağlantı');
  return { sim, v, events, dir, trash, store, svc: (n) => ctx(n).service(n), close: async () => { for (const m of Object.values(made)) if (m.dispose) m.dispose(); v.disconnect(); await sim.stop(); } };
}
const direct = (x, timing = { entry: 400, data: 300, gap: 80, retries: 4 }) => { const d = new LogDownloader({ send: (n, f) => x.v.send(n, f), sysid: x.v.sysid, compid: x.v.compid, timing }); x.v.on('message', (m) => d.onMessage(m)); return d; };
const fetchLog = async (d, id, size) => { const out = Buffer.alloc(size); const r = await d.get(id, size, { write: (o, b) => b.copy(out, o) }); return { out, r }; };

test('indirme: %12 paket kaybında bayt bayt aynı kayıt', async () => {
  const data = blob(90 * 3000 + 17); const x = await rig({ logs: [{ id: 5, utc: 0, data }], logDrop: 0.12 });
  try { const d = direct(x, { entry: 400, data: 300, gap: 80, retries: 10 }); const { out, r } = await fetchLog(d, 5, data.length); assert.ok(out.equals(data)); assert.ok(x.sim.log.dropped > 100); assert.ok(r.refetched > 100); assert.equal(r.bytes, data.length); } finally { await x.close(); }
});

test('indirme: tam 90 katı boy, eksik liste kaydı, boş liste, yanıtsızlık, iptal', async () => {
  const data = blob(90 * 400); const x = await rig({ logs: [{ id: 1, utc: 5, data: blob(100) }, { id: 2, utc: 6, data }, { id: 3, utc: 7, data: blob(90 * 60000) }], dropEntry: true });
  try {
    const d = direct(x); const l = await d.list(); assert.deepEqual(l.map((e) => e.id), [3, 2, 1]); assert.equal(l[1].size, data.length); assert.ok(x.sim.log.requests.filter((r) => r[0] === 'list').length >= 2);
    assert.ok((await fetchLog(d, 2, data.length)).out.equals(data)); await assert.rejects(fetchLog(d, 77, 900), (e) => e.code === 'timeout');
    const p = fetchLog(d, 3, 90 * 60000); setTimeout(() => d.cancel(), 60); await assert.rejects(p, (e) => e.code === 'cancelled'); assert.ok((await fetchLog(d, 2, data.length)).out.equals(data), 'iptalden sonra yeniden');
    d.erase(); await waitFor(() => x.sim.log.erased >= 1, 3000); assert.deepEqual(await d.list(), []);
  } finally { await x.close(); }
});

test('hizmet: MAVLink ve MAVFTP ile indirme, GPS saatinden ad, KML, çözümleme, silme', async () => {
  const x = await rig();
  try {
    const s = x.svc('lgdown').methods; const l = await s.list('mavlink'); assert.equal(l.logs.length, 2); const r = await s.download([l.logs[0]], 'mavlink', { kml: true, analyze: true }); const a = r.results[0]; assert.ok(a.ok, a.error); assert.ok(/^2026-05-12 .* #3\.bin$/.test(a.name), a.name); assert.ok(fs.readFileSync(a.path).equals(x.sim.log.logs[1].data)); assert.equal(a.extra.length, 2); assert.ok(a.tests.some((t) => t.id === 'events'));
    const f = await s.list('ftp'); assert.ok(f.ok, f.error); const it = f.logs.find((q) => q.id === 3); const b = (await s.download([it], 'ftp')).results[0]; assert.ok(b.ok, b.error); assert.equal(b.method, 'ftp'); assert.ok(/\(2\)\.bin$/.test(b.name), 'var olan dosyanın üstüne yazılmaz'); assert.equal((await s.download([{ id: 9, path: '/APM/LOGS/../x', size: 5 }], 'ftp')).results[0].error, 'denied');
    assert.ok(!fs.readdirSync(x.dir).some((n) => n.endsWith('.part'))); assert.ok((await s.remove([it])).ok); assert.ok(!x.sim.ftp.files.has('/APM/LOGS/00000003.BIN')); const e = await s.erase(); assert.equal(e.left, 0); assert.ok(x.events.some((q) => q.event === 'progress' && q.data.state === 'done'));
  } finally { await x.close(); }
});

test('hizmet: açma, ortak kayıt, izinsiz yol, yerel dizin ve silme', async () => {
  const x = await rig();
  try {
    const f = path.join(x.dir, 'u.bin'); fs.writeFileSync(f, x.sim.log.logs[1].data); fs.writeFileSync(path.join(x.dir, 'u.kml'), 'x'); const g = x.svc('lglog').methods; await assert.rejects(Promise.resolve().then(() => g.open('/etc/passwd')), (e) => e.code === 'denied');
    const o = await g.open(f); assert.ok(o.ok); assert.equal(g.current().log.path, f); const q = (await g.series({ exprs: ['ATT.Roll', 'YOK.x'], points: 500 })).value; assert.ok(q[0].series[0].x instanceof Float64Array && q[0].series[0].x.length <= 500); assert.equal(q[1].error, 'no_message'); const ex = await g.exportAs('gpx'); assert.ok(fs.existsSync(ex.files[0])); assert.equal((await g.cut(1, 2)).error, 'tlog_only');
    fs.writeFileSync(path.join(x.dir, 'bozuk.bin'), 'zzzz'); await assert.rejects(g.open(path.join(x.dir, 'bozuk.bin')), (e) => e.code === 'bad_log'); assert.equal(g.current().log, null);
    const k = x.svc('lglocal').methods; const l = await k.list(); assert.equal(l.files.length, 2); await waitFor(() => x.events.some((e) => e.event === 'item' && e.data.path === f), 5000, 'özet'); const sum = x.events.find((e) => e.event === 'item' && e.data.path === f).data.sum; assert.equal(sum.vehicle, 'copter'); assert.ok(sum.thumb.length > 10 && sum.distance > 0); await assert.rejects(k.remove(['/etc/hosts']), (e) => e.code === 'denied');
    const d = await k.remove([f], true); assert.equal(d.removed, 3); assert.ok(!fs.existsSync(f)); assert.equal(x.trash.length, 3);
  } finally { await x.close(); }
});
