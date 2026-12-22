'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const path = require('path');
const { createSim } = require('./sim/vehicle-sim');
const { MavVehicle } = require('../src/mav/vehicle');
const { waitFor } = require('./helpers');

// Hizmetlerin beklediği ctx'in küçük bir karşılığı (main.js serviceContext)
async function rig(simOpts = {}, extra = {}) {
  const sim = createSim({ tcp: 0, interactive: true, ...simOpts });
  await sim.start();
  const v = new MavVehicle({ type: 'tcp', host: '127.0.0.1', port: sim.tcpPort }, {});
  const session = new EventEmitter(); const events = []; const store = {}; const made = {};
  v.on('message', (m) => session.emit('message', m));
  const ctxOf = (name) => ({
    connId: 'c1', session, vehicle: () => v, onVehicle: (fn) => { fn(v); return () => {}; }, emit: (event, data) => events.push({ service: name, event, data }),
    service: (n) => (made[n] ||= require(path.join('..', 'src', 'services', n)).create(ctxOf(n))), t: (k) => k, load: (k, d) => (k in store ? store[k] : d), save: (k, x) => { store[k] = x; }, dirs: { logs: () => '/tmp' },
    openFile: async () => null, saveFile: async () => null, fetch: async () => { throw new Error('ağ yok'); }, ...extra,
  });
  await v.connect(); await waitFor(() => v.ready, 8000, 'bağlantı');
  return { sim, v, events, store, svc: (n) => ctxOf(n).service(n), close: async () => { for (const m of Object.values(made)) if (m.methods.close) m.methods.close(); v.disconnect(); await sim.stop(); } };
}

test('cf2ftp: öteki hizmetlerin kullandığı arayüz ve ilerleme olayı', async () => {
  const x = await rig();
  try {
    const f = x.svc('cf2ftp'); const seen = []; const off = f.onProgress((p) => seen.push(p));
    const l = await f.list('/APM/LOGS'); assert.ok(l.entries.some((e) => e.name === '00000001.BIN' && !e.dir && e.size === 150000));
    const r = await f.read('/APM/LOGS/00000001.BIN'); assert.ok(Buffer.isBuffer(r.data)); assert.equal(r.data.length, 150000);
    off(); assert.ok(seen.length && seen[seen.length - 1].path === '/APM/LOGS/00000001.BIN' && seen[seen.length - 1].total === 150000);
    assert.ok(x.events.some((e) => e.service === 'cf2ftp' && e.event === 'progress'));
    const bad = await f.methods.read('/APM/yok'); assert.deepEqual([bad.ok, bad.error, bad.detail], [false, 'ftp_not_found', 'cf2.err.ftp_not_found']);
    const up = await f.upload('/APM/scripts', [{ name: 'a/b.lua', data: new Uint8Array([65, 66]) }]); assert.ok(up.ok); assert.equal(x.sim.ftp.files.get('/APM/scripts/a_b.lua').toString(), 'AB', 'ad klasörden çıkamaz');
  } finally { await x.close(); }
});

test('cf2params: param.pck araca işlenir, varsayılanlar saklanır; fabrika ayarları', async () => {
  const x = await rig();
  try {
    const done = []; x.v.on('params', (p) => { if (p.done) done.push(p); });
    const s = x.svc('cf2params').methods; const r = await s.fast();
    assert.ok(r.ok, r.error); assert.equal(r.count, x.sim.params.size); assert.equal(x.v.getParams().length, x.sim.params.size); assert.equal(done.length, 1);
    assert.equal(x.v.params.get('BATT_CAPACITY').value, 5200); assert.equal(new Map(s.defaults().list).get('BATT_CAPACITY'), 3300);
    assert.equal((await s.frames()).error, 'network'); assert.equal((await s.frame('../x.param')).error, 'bad_args');
    const z = await s.reset(); assert.ok(z.ok, z.error);
    assert.equal(x.sim.params.get('BATT_CAPACITY').value, 3300); assert.ok(s.standard('copter').list.length > 300);
    x.v.armed = true; assert.equal((await s.reset()).error, 'armed');
  } finally { await x.close(); }
});

test('cf2params: depo listesi süzülür', async () => {
  const files = [{ type: 'file', name: 'EDU450.param', size: 10 }, { type: 'file', name: 'README.md', size: 1 }, { type: 'dir', name: 'QuadPlanes' }];
  const x = await rig({}, { fetch: async (u) => ({ ok: true, status: 200, text: async () => (u.includes('api.github') ? JSON.stringify(files) : 'RTL_ALT,1\n') }) });
  try { const s = x.svc('cf2params').methods; const r = await s.frames(); assert.deepEqual(r.list.map((f) => f.path), ['EDU450.param', 'QuadPlanes/EDU450.param']); assert.equal((await s.frame(r.list[1].path)).text, 'RTL_ALT,1\n'); } finally { await x.close(); }
});

test('cf2shell: SERIAL_CONTROL terminali ve Lua REPL', async () => {
  const x = await rig();
  try {
    const s = x.svc('cf2shell').methods; const text = (e) => x.events.filter((q) => q.event === e).map((q) => q.data.text).join('');
    assert.equal((await s.send('x')).ok, false); assert.ok(s.open(10, 0).ok); assert.ok(s.send('uname\r\n').ok);
    await waitFor(() => /NuttX ArduPilot sim/.test(text('data')), 3000, 'kabuk yanıtı');
    assert.ok(s.send(`${'a'.repeat(150)}\r\n`).ok); await waitFor(() => /aaaa: command not found/.test(text('data')), 3000, 'uzun satır');
    const r = await s.replStart(); assert.ok(r.ok, r.error); await waitFor(() => /> /.test(text('repl')), 4000, 'REPL istemi');
    assert.ok((await s.replSend('2+3')).ok); await waitFor(() => /5\n> /.test(text('repl')), 4000, 'sonuç');
    assert.ok((await s.replSend('=6*7')).ok); await waitFor(() => /42\n> /.test(text('repl')), 4000, 'ikinci sonuç');
    assert.ok((await s.replStop()).ok); assert.deepEqual(s.status(), { ok: true, term: true, repl: false });
  } finally { await x.close(); }
});
