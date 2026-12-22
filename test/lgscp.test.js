'use strict';

// SSH ile kayıt indirme: gerçek SSH el sıkışmasıyla sahte yardımcı bilgisayar (SFTP’li ve yalnız kabuklu)
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Server, utils } = require('ssh2');
const { tmp, waitFor } = require('./helpers');
const { generate } = require('../src/lg/tools/gen-log');

const { STATUS_CODE: C } = utils.sftp; const host1 = utils.generateKeyPairSync('ed25519'); const host2 = utils.generateKeyPairSync('ed25519'); const user = utils.generateKeyPairSync('ed25519', { passphrase: 'gizli', cipher: 'aes256-ctr' }); const LOG = generate({ seconds: 8, batch: false });
// files: Map(yol → Buffer); sftp: false ise alt sistem reddedilir, komutlar gerçek kabukta root klasöründe çalışır
async function device({ files = new Map(), sftp = true, key = host1, slow = 0, root = null } = {}) {
  const st = { tries: 0, removed: [], drop: null }; const socks = new Set();
  const srv = new Server({ hostKeys: [key.private] }, (cl) => {
    socks.add(cl); st.drop = () => { for (const s of socks) s.end(); }; cl.on('error', () => {}); cl.on('close', () => socks.delete(cl));
    cl.on('authentication', (a) => { if (a.method === 'none') { a.reject(['password', 'publickey']); return; } st.tries++; const pk = utils.parseKey(user.public); if (a.username === 'pi' && ((a.method === 'password' && a.password === 'parola') || (a.method === 'publickey' && a.key.data.equals(pk.getPublicSSH()) && (!a.signature || pk.verify(a.blob, a.signature, a.hashAlgo))))) a.accept(); else a.reject(['password', 'publickey']); });
    cl.on('session', (acc) => { const s = acc();
      s.on('exec', (ok, no, i) => { if (sftp) { no(); return; } const ch = ok(); const p = spawn('sh', ['-c', i.command], { cwd: root }); p.stdout.pipe(ch, { end: false }); p.stderr.pipe(ch.stderr, { end: false }); p.on('close', (c) => { ch.exit(c); ch.end(); }); });
      if (sftp) s.on('sftp', (ok) => { const f = ok(); const H = new Map(); let n = 0; const hb = (q) => { const b = Buffer.alloc(4); b.writeUInt32BE(++n); H.set(n, q); return b; }; const get = (b) => H.get(b.readUInt32BE(0)); const attrs = (q, d) => ({ mode: d ? 0o40755 : 0o100644, uid: 0, gid: 0, size: d ? 0 : q.length, atime: 1780000000, mtime: 1780000000 }); const isDir = (d) => [...files.keys()].some((k) => k.startsWith(`${d}/`));
        f.on('REALPATH', (r, p) => { const a = p.startsWith('/') ? p : `/home/pi/${p}`; if (isDir(a)) f.name(r, [{ filename: a, longname: a, attrs: {} }]); else f.status(r, C.NO_SUCH_FILE); });
        f.on('OPENDIR', (r, d) => (isDir(d) ? f.handle(r, hb({ d })) : f.status(r, C.NO_SUCH_FILE))); f.on('READDIR', (r, b) => { const q = get(b); if (q.done) { f.status(r, C.EOF); return; } q.done = true; const seen = new Map(); for (const [k, v] of files) if (k.startsWith(`${q.d}/`)) { const [a, ...m] = k.slice(q.d.length + 1).split('/'); seen.set(a, attrs(v, m.length > 0)); } f.name(r, [...seen].map(([filename, at]) => ({ filename, longname: filename, attrs: at }))); });
        f.on('OPEN', (r, p) => (files.has(p) ? f.handle(r, hb({ p })) : f.status(r, C.NO_SUCH_FILE))); const stat = (r, q) => (q ? f.attrs(r, attrs(q)) : f.status(r, C.NO_SUCH_FILE)); f.on('FSTAT', (r, b) => stat(r, files.get(get(b).p))); f.on('STAT', (r, p) => stat(r, files.get(p)));
        f.on('READ', (r, b, o, l) => setTimeout(() => { const d = files.get(get(b).p); if (o >= d.length) f.status(r, C.EOF); else f.data(r, d.subarray(o, o + l)); }, slow)); f.on('CLOSE', (r) => f.status(r, C.OK)); f.on('REMOVE', (r, p) => { if (files.delete(p)) { st.removed.push(p); f.status(r, C.OK); } else f.status(r, C.PERMISSION_DENIED); }); }); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); return { ...st, st, files, port: srv.address().port, close: () => new Promise((r) => { for (const s of socks) s.end(); srv.close(r); }) };
}
function service(over = {}) { const store = {}; const events = []; const dir = fs.mkdtempSync(path.join(tmp, 'scp-')); const s = require('../src/services/lgscp').create({ connId: 'k1', connection: () => ({ type: 'tcp', host: '10.0.0.5' }), vehicle: () => null, emit: (event, data) => events.push({ event, data }), load: (k, d) => (k in store ? store[k] : d), save: (k, v) => { store[k] = v; }, encrypt: (t) => `enc:${Buffer.from(t).toString('base64')}`, decrypt: (v) => Buffer.from(v.slice(4), 'base64').toString(), dirs: { logs: () => dir }, openFile: async () => null, sshTimeout: 5000, ...over }); return { ...s.methods, store, events, dir, dispose: s.dispose }; }
const cfg = (d, o = {}) => ({ host: '127.0.0.1', port: d.port, user: 'pi', auth: 'password', password: 'parola', dir: '', remember: false, ...o });
const accept = async (s) => { const r = await s.list(); assert.equal(r.error, 'host_new'); assert.match(r.fingerprint, /^SHA256:[\w+/]{43}$/); assert.ok(s.trust(r.host, r.fingerprint).ok); return r; };

test('SFTP: önce anahtar onayı, klasör kendiliğinden bulunur, kayıt bayt bayt iner, çözümlenir, silinir', async () => {
  const d = await device({ files: new Map([['/var/APM/logs/00000001.BIN', LOG], ['/var/APM/logs/00000002.BIN', LOG.subarray(0, 5000)], ['/var/APM/logs/LASTLOG.TXT', Buffer.from('2')], ['/var/APM/logs/2026-05-01/10_00_00.ulg', Buffer.from('ULog')]]) }); const s = service();
  try {
    assert.equal(s.config().host, '10.0.0.5', 'adres bağlantıdan önerilir'); assert.ok(s.setConfig(cfg(d)).ok); await accept(s); assert.equal(d.st.tries, 0, 'onaydan önce parola gönderilmez');
    const l = await s.list(); assert.ok(l.ok, `${l.error} ${l.detail}`); assert.equal(l.dir, '/var/APM/logs'); assert.equal(l.method, 'sftp'); assert.deepEqual(l.logs.map((q) => q.id).sort(), ['00000001.BIN', '00000002.BIN', '2026-05-01/10_00_00.ulg']);
    const it = l.logs.find((q) => q.id === '00000001.BIN'); const r = await s.download([it], { kml: true, analyze: true }); const q = r.results[0]; assert.ok(q.ok, q.error); assert.ok(fs.readFileSync(q.path).equals(LOG)); assert.match(q.name, /^2026-05-12 .* #00000001\.bin$/); assert.equal(q.extra.length, 2); assert.ok(Array.isArray(q.tests)); assert.ok(s.events.some((e) => e.event === 'progress' && e.data.state === 'done'));
    assert.equal((await s.download([{ id: 'x', path: '/etc/passwd' }])).results[0].error, 'denied'); assert.deepEqual(await s.remove([it, { path: '/etc/passwd' }]), { ok: true, removed: 1 }); assert.deepEqual(d.st.removed, ['/var/APM/logs/00000001.BIN']); assert.ok(!JSON.stringify(s.store).includes('parola') && !JSON.stringify(s.store).includes('enc:')); assert.ok(!fs.readdirSync(s.dir).some((n) => n.endsWith('.part')));
  } finally { s.dispose(); await d.close(); }
});

test('sunucu anahtarı değişirse bağlanılmaz ve parola gitmez; yanlış parola, ulaşılamayan cihaz, eksik ayar', async () => {
  const files = new Map([['/logs/1.bin', LOG]]); const a = await device({ files }); const s = service(); s.setConfig(cfg(a, { dir: '/logs' })); const r0 = await accept(s); assert.ok((await s.list()).ok); await a.close();
  const b = await device({ files, key: host2 }); try { s.setConfig(cfg(b, { dir: '/logs' })); const known = s.store['ssh-known']; s.store['ssh-known'] = { [`127.0.0.1:${b.port}`]: known[r0.host] }; const r = await s.list(); assert.equal(r.error, 'host_changed'); assert.equal(r.old, r0.fingerprint); assert.notEqual(r.fingerprint, r.old); assert.equal(b.st.tries, 0); s.trust(r.host, r.fingerprint); s.setConfig(cfg(b, { dir: '/logs', password: 'yanlış' })); assert.equal((await s.list()).error, 'ssh_auth'); s.setConfig(cfg(b, { dir: '/yok' })); assert.equal((await s.list()).error, 'not_found'); } finally { await b.close(); }
  assert.equal((await s.list()).error, 'ssh_unreachable'); assert.equal(s.setConfig({ host: '', user: 'pi' }).error, 'ssh_config'); assert.equal(s.trust('x', 'çöp').ok, false); s.dispose();
});

test('parola: istenirse şifreli saklanır, geri verilmez, hedef değişince unutulur; güvenli depo yoksa saklanmaz', async () => {
  const s = service(); let r = s.setConfig({ host: 'a', user: 'pi', auth: 'password', password: 'parola', remember: true }); assert.ok(r.ok && r.kept && r.hasSecret); assert.ok(!JSON.stringify(r).includes('parola')); assert.match(s.store['ssh-k1'].secret, /^enc:/); r = s.setConfig({ host: 'a', user: 'pi', auth: 'password', password: '', remember: true }); assert.ok(r.hasSecret); r = s.setConfig({ host: 'b', user: 'pi', auth: 'password', password: '', remember: true }); assert.equal(r.hasSecret, false, 'başka sunucuya eski parola gitmez');
  const n = service({ encrypt: (t) => `b64:${t}` }); const k = n.setConfig({ host: 'a', user: 'pi', auth: 'password', password: 'parola', remember: true }); assert.equal(k.kept, false); assert.ok(!JSON.stringify(n.store).includes('parola')); s.dispose(); n.dispose();
});

test('anahtar dosyasıyla giriş; parolası yanlış ya da dosya yoksa anlaşılır hata', async () => {
  const d = await device({ files: new Map([['/logs/1.bin', LOG]]) }); const s = service(); const kf = path.join(s.dir, 'id'); fs.writeFileSync(kf, user.private); const k = (o) => cfg(d, { auth: 'key', keyFile: kf, password: 'gizli', dir: '/logs', ...o });
  try { s.setConfig(k()); await accept(s); const l = await s.list(); assert.ok(l.ok, l.error); assert.equal(l.logs.length, 1); s.setConfig(k({ password: 'olmaz' })); assert.equal((await s.list()).error, 'ssh_passphrase'); s.setConfig(k({ keyFile: `${kf}yok` })); assert.equal((await s.list()).error, 'ssh_keyfile'); } finally { s.dispose(); await d.close(); }
});

test('indirme sırasında iptal ve kopma: yarım dosya kalmaz', async () => {
  const big = Buffer.alloc(6e6, 1); const files = new Map([['/logs/1.bin', big], ['/logs/2.bin', big]]); const d = await device({ files, slow: 40 }); const s = service(); s.setConfig(cfg(d, { dir: '/logs' })); await accept(s);
  try { const l = (await s.list()).logs; const go = () => { s.events.length = 0; return s.download(l, {}); }; const run = () => waitFor(() => s.events.some((e) => e.event === 'progress' && e.data.received > 0), 5000, 'ilerleme'); let p = go(); await run(); s.cancel(); let r = await p; assert.deepEqual(r.results.map((q) => q.error), ['cancelled']); p = go(); await run(); d.st.drop(); r = await p; assert.deepEqual(r.results.map((q) => q.error), ['ssh_lost']); assert.deepEqual(fs.readdirSync(s.dir), []); assert.equal(s.config().busy, false); } finally { s.dispose(); await d.close(); }
});

// Kabuk yolu gerçek sh ile sınanır; Windows'ta sh yoktur (orada SFTP yolu sınanır)
test('SFTP’siz cihaz: kabuk komutlarıyla listeler, indirir, siler; tuhaf adlar güvenli', { skip: process.platform === 'win32' }, async () => {
  const root = fs.mkdtempSync(path.join(tmp, 'kabuk-')); const logs = path.join(root, "log's $(x)"); fs.mkdirSync(path.join(logs, 'g'), { recursive: true }); fs.writeFileSync(path.join(logs, "a'b 1.bin"), LOG); fs.writeFileSync(path.join(logs, 'g', '2.ulg'), 'ULog'); fs.writeFileSync(path.join(logs, 'not.txt'), 'x');
  const d = await device({ sftp: false, root }); const s = service(); s.setConfig(cfg(d, { dir: logs })); await accept(s);
  try { const l = await s.list(); assert.ok(l.ok, `${l.error} ${l.detail}`); assert.equal(l.method, 'shell'); assert.deepEqual(l.logs.map((q) => q.id).sort(), ["a'b 1.bin", 'g/2.ulg']); const it = l.logs.find((q) => q.size === LOG.length); assert.ok(it.utc > 1e9); const r = (await s.download([it], {})).results[0]; assert.ok(r.ok, `${r.error} ${r.detail}`); assert.ok(fs.readFileSync(r.path).equals(LOG)); assert.equal((await s.remove([it])).removed, 1); assert.ok(!fs.existsSync(path.join(logs, "a'b 1.bin"))); } finally { s.dispose(); await d.close(); }
});
