'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const svc = require('../src/services/fdvideo.js');

const jpg = (n) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, n, 0xff, 0xd9]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function make(run) { const ev = []; const s = svc.create({ fetch, emit: (e, d) => ev.push([e, d]) }, run ? { run } : {}); return { s, ev, frames: () => ev.filter((x) => x[0] === 'frame').map((x) => x[1][4]) }; }

test('MJPEG: kareler çıkar, akış bitince haber verilir, durdurulunca susar', async (t) => {
  let live; let open = 0;
  const srv = http.createServer((q, r) => {
    if (q.url === '/html') { r.setHeader('content-type', 'text/html'); return r.end('<p>'); }
    if (q.url === '/yok') { r.statusCode = 404; return r.end(); }
    r.setHeader('content-type', 'multipart/x-mixed-replace; boundary=b'); live = r; open++; r.on('close', () => open--);
    return r.write(Buffer.concat([Buffer.from('--b\r\n\r\n'), jpg(1)]));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const a = make();
  assert.deepEqual(await a.s.methods.start(`${base}/v`), { ok: true });
  await wait(80); live.write(jpg(2).subarray(0, 5)); await wait(60); live.write(jpg(2).subarray(5)); await wait(60);
  assert.deepEqual(a.frames(), [1, 2]);
  a.s.methods.stop(); await wait(60);
  assert.equal(open, 0); assert.equal(a.ev.some((x) => x[0] === 'ended'), false);
  await a.s.methods.start(`${base}/v`); live.end(); await wait(60);
  assert.equal(a.ev[a.ev.length - 1][0], 'ended');
  assert.equal((await a.s.methods.start(`${base}/html`)).error, 'not_video');
  assert.equal((await a.s.methods.start(`${base}/yok`)).detail, 'HTTP 404');
});

test('adres denetimi: ffmpeg seçeneği ya da yerel dosya geçirilemez', async () => {
  const a = make(() => { throw new Error('çalışmamalı'); });
  for (const u of ['-i /etc/passwd', 'file:///etc/passwd', 'concat:a|b', 'rtsp://a b', '', null]) assert.equal((await a.s.methods.start(u)).error, 'bad_url');
  assert.equal(svc.kind('rtsp://10.0.0.1:554/live'), 'ffmpeg'); assert.ok(svc.ffmpegArgs('rtsp://x/').includes('tcp')); assert.ok(!svc.ffmpegArgs('udp://x/').includes('-rtsp_transport'));
});

test('ffmpeg: yoksa açık hata, kare gelince başarı, durdurunca süreç kapanır', async () => {
  const proc = () => { const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => { p.killed = true; p.emit('close'); }; return p; };
  const none = make(() => { const p = proc(); setImmediate(() => p.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' }))); return p; });
  assert.equal((await none.s.methods.start('rtsp://a/')).error, 'no_ffmpeg');
  let p; const a = make(() => { p = proc(); setImmediate(() => p.stdout.emit('data', jpg(9))); return p; });
  assert.equal((await a.s.methods.start('udp://127.0.0.1:5600')).ok, true);
  assert.deepEqual(a.frames(), [9]);
  a.s.methods.stop(); assert.equal(p.killed, true); assert.equal(a.ev.some((x) => x[0] === 'ended'), false);
  const bad = make(() => { p = proc(); setImmediate(() => { p.stderr.emit('data', 'Connection refused'); p.emit('close'); }); return p; });
  assert.deepEqual(await bad.s.methods.start('rtsp://a/'), { ok: false, error: 'connect_failed', detail: 'Connection refused' });
});
