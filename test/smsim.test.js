'use strict';

// Simülasyon: SITL komut satırı ve sürü planı, vehicleinfo.py okuma, indirme (önbellek, yarım dosya, hata sayfası), sahte SITL ile
// başlat/bağlan/durdur akışı ve yerleşik deneme aracının SIM_* arızaları.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { EventEmitter } = require('events');
const { tmp, waitFor } = require('./helpers');
const S = require('../src/sm/sitl');
const { createDownloader, isExe, mirrored } = require('../src/sm/download');
const { createSim } = require('../src/sm/vehicle-sim');
const { MavVehicle } = require('../src/mav/vehicle');
const SCHEMA = require('../src/schema');

const HOME = { lat: 40, lon: 30, alt: 100, heading: 90 };

test('SITL komut satırı ve ek satırın tırnaklı bölünmesi', () => {
  assert.deepStrictEqual(S.splitArgs(' --rate 400  --foo "a b" \'\' x"y z" '), ['--rate', '400', '--foo', 'a b', '', 'xy z']);
  assert.deepStrictEqual(S.buildArgs({ model: '+', home: { ...HOME, heading: -10 }, speed: 2, defaults: ['a.parm', 'b.parm'], extra: '--rate 400', wipe: true }),
    ['-M+', '-O40.0000000,30.0000000,100.00,350', '-s2', '--instance', '0', '--serial0', 'tcp:0', '--defaults', 'a.parm,b.parm', '--rate', '400', '--wipe']);
});

test('Sürü: 4 m aralık, kapılar 5760+10n, tek hatta her araç bir sonrakinin SERIAL1 kapısına bağlanır', () => {
  const p = S.planSwarm({ count: 3, home: HOME, chain: true });
  assert.deepStrictEqual(p.map((x) => [x.port, x.sysid, x.serial2]), [[5760, 1, 'tcpclient:127.0.0.1:5772'], [5770, 2, 'tcpclient:127.0.0.1:5782'], [5780, 3, null]]);
  const east = (p[2].home.lon - HOME.lon) * 111319.5 * Math.cos((40 * Math.PI) / 180);
  assert.ok(Math.abs(east - 8) < 0.01 && Math.abs(p[2].home.lat - 40) < 1e-9);
  assert.ok(S.planSwarm({ count: 2, home: HOME }).every((x) => x.serial2 === null));
  assert.match(S.identity(7), /SYSID_THISMAV 7\nMAV_SYSID 7/);
});

const INFO = `# açıklama
class VehicleInfo(object):
    def __init__(self):
        self.options = {
            "ArduCopter": {
                "default_frame": "quad",
                "frames": {
                    # COPTER
                    "+": { "waf_target": "bin/arducopter", "default_params_filename": "default_params/copter.parm", },
                    "hexa": { "make_target": "sitl", "default_params_filename": ["default_params/copter.parm", 'default_params/copter-hexa.parm' ], "external": True, },
                    "bad": { "default_params_filename": "../../etc/passwd" },
                },
            },
        }

    def default_frame(self): pass
`;
test('vehicleinfo.py: Python sözlüğü okunur, klasör dışına çıkan yol atılır', () => {
  const i = S.parsePyDict(INFO);
  assert.deepStrictEqual(S.defaultFiles(i, 'copter', '+'), ['default_params/copter.parm']);
  assert.deepStrictEqual(S.defaultFiles(i, 'copter', 'hexa'), ['default_params/copter.parm', 'default_params/copter-hexa.parm']);
  assert.deepStrictEqual(S.defaultFiles(i, 'copter', 'bad'), []);
  assert.deepStrictEqual(S.defaultFiles(i, 'plane', 'plane'), []);
  assert.throws(() => S.parsePyDict('{ "a": [1, 2'), { code: 'bad_file' });
});

test('Adresler Mission Planner ile aynı; ayna yalnız sınamada', () => {
  assert.strictEqual(S.windowsUrls('plane', 'stable').exe, 'https://firmware.ardupilot.org/Tools/MissionPlanner/sitl/PlaneStable/ArduPlane.elf');
  assert.strictEqual(S.windowsUrls('heli', 'stable').exe, 'https://firmware.ardupilot.org/Tools/MissionPlanner/sitl/CopterStable/ArduHeli.elf');
  assert.strictEqual(S.windowsUrls('copter', 'beta').exe, 'https://firmware.ardupilot.org/Tools/MissionPlanner/sitl/Beta/ArduCopter.elf');
  assert.ok(S.windowsUrls('copter', 'dev').dlls.some((d) => d.url === 'https://firmware.ardupilot.org/Tools/MissionPlanner/sitl/cygstdc++-6.dll'));
  assert.strictEqual(mirrored('https://a.b/c?d=1', ''), 'https://a.b/c?d=1');
});

async function server(fn) { const s = http.createServer(fn); await new Promise((r) => s.listen(0, '127.0.0.1', r)); return { url: `http://127.0.0.1:${s.address().port}`, close: () => { s.close(); s.closeAllConnections(); } }; }

test('İndirme: önbellek (ETag), bozulan dosya, yarım kalan indirme, HTML sayfası, ağ yokken önbellek, iptal', async () => {
  let body = Buffer.concat([Buffer.from('\x7fELF'), Buffer.alloc(50000, 1)]); let mode = 'ok'; let sent = 0;
  const srv = await server((q, r) => {
    if (mode === 'html') { r.end('<html>404</html>'); return; }
    if (mode === '404') { r.statusCode = 404; r.end(); return; }
    if (mode === 'half') { r.setHeader('content-length', body.length); r.write(body.subarray(0, 1000)); setTimeout(() => r.destroy(), 20); return; }
    if (mode === 'slow') { r.setHeader('content-length', body.length); r.write(body.subarray(0, 10)); return; }
    r.setHeader('etag', `"${body.length}"`);
    if (q.headers['if-none-match'] === `"${body.length}"`) { r.statusCode = 304; r.end(); return; }
    sent++; r.setHeader('content-length', body.length); r.end(body);
  });
  const dl = createDownloader({ fetch: (u, o) => fetch(u, o) });
  const file = path.join(tmp, 'dl', 'a.bin'); const check = isExe('linux');
  try {
    const a = await dl.get(srv.url, file, { check }); assert.deepStrictEqual([a.ok, a.cached, a.size], [true, false, body.length]);
    const b = await dl.get(srv.url, file); assert.deepStrictEqual([b.cached, sent], [true, 1]);
    const bad = Buffer.from(body); bad[100] ^= 1; fs.writeFileSync(file, bad); // aynı boyutta bozuk
    await dl.get(srv.url, file); assert.strictEqual(sent, 2); assert.ok(fs.readFileSync(file).equals(body));
    mode = 'half'; const c = await dl.get(srv.url, file, { force: true }); assert.strictEqual(c.ok, false); assert.ok(fs.readFileSync(file).equals(body)); assert.ok(!fs.existsSync(`${file}.part`));
    mode = 'html'; assert.strictEqual((await dl.get(srv.url, path.join(tmp, 'dl', 'b.bin'), { check })).error, 'bad_file');
    mode = '404'; assert.strictEqual((await dl.get(srv.url, path.join(tmp, 'dl', 'b.bin'))).error, 'not_found');
    mode = 'slow'; const ac = new AbortController(); setTimeout(() => ac.abort(), 50); assert.strictEqual((await dl.get(srv.url, path.join(tmp, 'dl', 'c.bin'), { signal: ac.signal })).error, 'cancelled');
    body = Buffer.concat([body, Buffer.from('x')]); mode = 'ok'; assert.strictEqual((await dl.get(srv.url, file)).size, body.length);
  } finally { srv.close(); }
  const off = await dl.get(srv.url, file); assert.deepStrictEqual([off.ok, off.stale], [true, true]);
  assert.strictEqual((await dl.get(srv.url, path.join(tmp, 'dl', 'yok'))).error, 'network');
});

// Sahte SITL: -M/--instance alır, kapısını açar, "bind port" yazar, açılış parametrelerini basar
const FAKE = `#!${process.execPath}
const net=require('net');const a=process.argv.slice(2);const i=Number(a[a.indexOf('--instance')+1]);
if(a.includes('--bozuk')){console.log('Unknown option');process.exit(3);}
console.log('ARGS '+JSON.stringify(a));console.log('CWD '+process.cwd());
net.createServer(s=>{s.on('error',()=>{});}).listen(5760+10*i,'127.0.0.1',()=>console.log('bind port '+(5760+10*i)+' for SERIAL0'));
`;
const freePort = (p) => new Promise((r) => { const s = require('net').createServer(); s.once('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))); });
function fakeCtx(fetchFn) {
  const root = fs.mkdtempSync(path.join(tmp, 'sim-')); const store = {}; const events = []; const calls = [];
  const cache = { get: () => ['gerçek'], set: (l) => calls.push(['cache', l]) };
  const session = Object.assign(new EventEmitter(), { conn: SCHEMA.normalize({ name: 'Araç', type: 'udp', host: '10.0.0.1', port: 14550 }), wanted: true, status: 'offline', deps: { offlineParams: cache }, async connect() { this.wanted = true; calls.push(['connect', this.conn.type, this.conn.port]); }, disconnect() { this.wanted = false; calls.push(['disconnect']); } });
  const ctx = { dirs: { userData: () => root }, session, connection: () => ({ name: 'Araç' }), load: (k, d) => store[k] ?? d, save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, emit: (e, d) => events.push([e, d]), fetch: fetchFn, t: (k) => k, service: () => null };
  return { root, store, events, calls, session, cache, ctx };
}

test('SITL hizmeti: indir → sürü başlat → oturumu yönlendir → durdurunca eski bağlantı', { skip: process.platform !== 'linux' }, async (t) => {
  if (!(await freePort(5760)) || !(await freePort(5770))) { t.skip('5760/5770 kullanımda'); return; }
  const zlib = require('zlib');
  const srv = await server((q, r) => {
    if (q.url.endsWith('manifest.json.gz')) r.end(zlib.gzipSync(JSON.stringify({ firmware: [{ 'mav-type': 'Copter', platform: process.arch === 'x64' ? 'SITL_x86_64_linux_gnu' : 'SITL_arm_linux_gnueabihf', format: 'ELF', url: 'https://firmware.ardupilot.org/Copter/stable/arducopter', 'mav-firmware-version': '4.5.7', 'mav-firmware-version-type': 'OFFICIAL' }] })));
    else if (q.url.endsWith('vehicleinfo.py')) r.end(INFO); else if (/copter(-hexa)?\.parm$/.test(q.url)) r.end(`# ${q.url}\nFRAME_CLASS 2\n`); else if (q.url.endsWith('/arducopter')) r.end(`\x7fELF`); else { r.statusCode = 404; r.end(); }
  });
  process.env.MPL_SM_MIRROR = srv.url;
  const x = fakeCtx((u, o) => fetch(u, o));
  const fw = require('../src/services/smfw'); fw._reset(); const fwSvc = fw.create(x.ctx); x.ctx.service = () => fwSvc;
  const svc = require('../src/services/smsim').create(x.ctx); const m = svc.methods;
  try {
    // İndirilen dosya ELF başlıklı ama çalışmaz: hata anlaşılır biçimde döner, durum temizlenir
    await assert.rejects(m.start({ kind: 'copter', model: 'hexa', count: 1, home: HOME }), (e) => ['smStartFailed', 'smExited'].includes(e.code));
    assert.strictEqual(m.state().phase, 'idle'); assert.ok(m.state().error);
    const exe = path.join(x.root, 'arducopter'); fs.writeFileSync(exe, FAKE, { mode: 0o755 });
    const o = { source: 'file', exe: { copter: exe }, kind: 'copter', model: 'hexa', count: 2, link: 'chain', home: HOME };
    await assert.rejects(m.start({ ...o, extra: '--bozuk' }), { code: 'smExited' });
    assert.match(m.state().error.detail, /Unknown option/);
    const s = await m.start({ ...o, extra: '' });
    assert.deepStrictEqual([s.phase, s.items.length, s.connected, s.back], ['running', 2, 5760, true]);
    await assert.rejects(m.start(o), { code: 'smBusy' });
    const args = m.log().log.filter((l) => l.line.startsWith('ARGS')).map((l) => [l.i, JSON.parse(l.line.slice(5))]);
    assert.deepStrictEqual(args.map((a) => a[0]), [1, 0]); // sondan başa
    const first = args[1][1]; assert.strictEqual(first[first.indexOf('--serial2') + 1], 'tcpclient:127.0.0.1:5772');
    const cwd = path.join(x.root, 'sitl', 'run', 'copter-hexa-1');
    const defs = first[first.indexOf('--defaults') + 1].split(',').map((f) => fs.readFileSync(path.resolve(cwd, f), 'utf8'));
    assert.match(defs[0], /copter\.parm[\s\S]*copter-hexa\.parm/); assert.match(defs[1], /SYSID_THISMAV 1/);
    x.session.deps.offlineParams.set(['benzetim']); // gerçek önbelleğe gitmez
    assert.ok(!x.calls.some((c) => c[0] === 'cache'));
    await m.stop();
    assert.strictEqual(x.session.conn.host, '10.0.0.1'); assert.strictEqual(x.session.deps.offlineParams, x.cache);
    assert.deepStrictEqual(x.calls.slice(-3), [['connect', 'tcp', 5760], ['disconnect'], ['connect', 'udp', 14550]]);
    assert.ok(await freePort(5760));
  } finally { await m.stop(); svc.dispose(); srv.close(); delete process.env.MPL_SM_MIRROR; }
});

test('Yerleşik araç: hizmetle başlar; kullanıcı bağlantıyı değiştirdiyse geri dönüş onu ezmez', async () => {
  const x = fakeCtx(async () => { throw new Error('ağ yok'); }); const svc = require('../src/services/smsim').create(x.ctx); const m = svc.methods;
  try {
    const s = await m.startBuiltin({ count: 2, speed: 2, home: HOME });
    assert.strictEqual(s.items.length, 2); assert.strictEqual(x.session.conn.port, s.items[0].port);
    await m.connect(s.items[1].port); assert.strictEqual(x.session.conn.port, s.items[1].port);
    const mine = SCHEMA.normalize({ name: 'Yeni', type: 'tcp', host: '1.2.3.4', port: 1 }); x.session.conn = mine;
    await m.stop(); assert.strictEqual(x.session.conn, mine); assert.strictEqual(x.session.deps.offlineParams, x.cache);
  } finally { await m.stop(); svc.dispose(); }
});

test('Yerleşik araç: rüzgâr, GPS kaybı, batarya, kumanda, pusula, motor arızası', async () => {
  const sim = createSim({ tcp: 0, interactive: true, simSpeed: 5, home: HOME }); await sim.start();
  const v = new MavVehicle({ type: 'tcp', host: '127.0.0.1', port: sim.tcpPort }, {}); v.on('error', () => {});
  const texts = []; const last = {}; v.on('statustext', (m) => texts.push(m.text)); v.on('message', (m) => { last[m.name] = m.fields; });
  const has = (re) => waitFor(() => texts.some((x) => re.test(x)), 5000, String(re));
  const set = (n, val) => { sim.params.get(n).value = val; };
  const up = async () => { sim.state.pos.alt = 0; sim.state.armed = false; for (const n of ['SIM_GPS_DISABLE', 'SIM_RC_FAIL', 'SIM_ENGINE_FAIL']) set(n, 0); set('SIM_BATT_VOLTAGE', 16.8); await new Promise((r) => setTimeout(r, 600)); texts.length = 0; await v.setMode('Guided'); await v.arm(true); assert.ok((await v.takeoff(20)).ok); await waitFor(() => sim.state.pos.alt > 10, 10000, 'kalkış'); };
  try {
    await v.connect(); await waitFor(() => v.linked, 5000, 'kalp atışı');
    await up();
    set('SIM_WIND_SPD', 10); set('SIM_WIND_DIR', 0); // kuzeyden 10 m/s, burun kuzeye → öne yatar, hava hızı 10
    await waitFor(() => last.WIND && Math.abs(last.WIND.speed - 10) < 0.1 && last.VFR_HUD.airspeed > 9 && last.ATTITUDE.pitch < -0.1, 5000, 'rüzgâr');
    set('SIM_WIND_SPD', 0);
    set('SIM_GPS_DISABLE', 1); await has(/EKF Failsafe/); assert.strictEqual(sim.state.mode, 9); await waitFor(() => last.GPS_RAW_INT.satellites_visible === 0, 3000, 'uydu');
    await up(); set('SIM_BATT_VOLTAGE', 13.8); await has(/Battery 1 is low/); assert.strictEqual(sim.state.mode, 6); await waitFor(() => last.SYS_STATUS.voltage_battery === 13800, 3000, 'gerilim');
    await up(); set('SIM_RC_FAIL', 1); await has(/Radio Failsafe/); await waitFor(() => last.RC_CHANNELS.chancount === 0, 3000, 'kanal');
    set('SIM_MAG1_FAIL', 1); await waitFor(() => !(last.SYS_STATUS.onboard_control_sensors_health & 4), 3000, 'pusula');
    await up(); set('SIM_ENGINE_FAIL', 1); assert.strictEqual(sim.state.armed, true); // MUL 1 iken etkisiz
    set('SIM_ENGINE_MUL', 0); await has(/Crash/); assert.strictEqual(sim.state.armed, false);
  } finally { v.removeAllListeners(); v.on('error', () => {}); v.disconnect(); await sim.stop(); }
});
