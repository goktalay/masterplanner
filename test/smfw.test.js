'use strict';

// Yazılım yükleme: .apj okuma, CRC, bootloader protokolü (bellekteki sahte karta karşı), manifest eşleme ve hizmetin güvenlik kuralları.
// Sahte kart ayrıca elle denemelerde kullanılır: SM_FAKES_ONLY=1 ile require edilince yalnız sınıfları verir.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const { Duplex } = require('stream');
const { tmp } = require('./helpers');
const APJ = require('../src/sm/apj');
const M = require('../src/sm/manifest');
const { Bootloader } = require('../src/sm/bootloader');
const { Stk500 } = require('../src/sm/stk500');

// PX4/ChibiOS bootloader'ı taklit eder. Yazma kuralı gerçektir: silinmemiş yere yazılamaz, 4'ün katı olmayan paket reddedilir.
class FakeBoard extends Duplex {
  constructor(o = {}) {
    super();
    this.o = { rev: 5, boardId: 140, flash: 65536, extf: 0, ...o };
    this.flash = Buffer.alloc(this.o.flash, 0); if (this.o.image) { this.flash.fill(0xff); this.o.image.copy(this.flash); }
    this.ext = Buffer.alloc(this.o.extf, 0);
    this.addr = 0; this.eaddr = 0; this.inb = Buffer.alloc(0); this.erased = 0; this.rebooted = false; this.isOpen = true; this.ops = [];
  }
  _read() {}
  _write(d, _e, cb) { this.inb = Buffer.concat([this.inb, d]); cb(); if (!this.o.mute) setImmediate(() => this.step()); }
  close(cb) { this.isOpen = false; if (cb) setImmediate(cb); }
  set(_o, cb) { cb(); }
  out(...b) { this.push(Buffer.concat(b.map((x) => (Buffer.isBuffer(x) ? x : Buffer.from([x]))))); }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; }
  step() {
    for (;;) {
      const b = this.inb; if (!b.length) return;
      const op = b[0]; const ok = Buffer.from([0x12, 0x10]); const inv = Buffer.from([0x12, 0x13]);
      const len = op === 0x27 || op === 0x35 ? 3 + (b[1] || 0) : op === 0x22 || op === 0x28 ? 3 : op === 0x2b || op === 0x34 || op === 0x37 ? 6 : 2;
      if (b.length < Math.min(len, 2) || b.length < len) return;
      const f = Buffer.from(b.subarray(0, len)); this.inb = b.subarray(len); this.ops.push(op);
      if (f[len - 1] !== 0x20) { this.out(inv); continue; }
      const { rev } = this.o;
      if (op === 0x21) this.out(ok);
      else if (op === 0x22) { const v = { 1: rev, 2: this.o.boardId, 3: 0, 4: this.o.flash, 6: this.o.extf }[f[1]]; if (v === undefined || (f[1] === 6 && this.o.noExtfInfo)) this.out(inv); else this.out(this.u32(v), ok); } else if (op === 0x2c && rev >= 5) this.out(this.u32(0x450), ok);
      else if (op === 0x2e && rev >= 5 && !this.o.noDesc) { const s = Buffer.from('STM32H7[4|5]x,V'); this.out(this.u32(s.length), s, ok); } else if (op === 0x2b) this.out(Buffer.from([1, 2, 3, f[1]]), ok);
      else if (op === 0x23) { this.flash.fill(0xff); this.addr = 0; this.erased++; setTimeout(() => this.out(ok), this.o.eraseMs || 5); } else if (op === 0x27) {
        const d = f.subarray(2, 2 + f[1]);
        if (d.length % 4 || this.addr + d.length > this.flash.length || !this.erased) { this.out(inv); continue; }
        d.copy(this.flash, this.addr); if (this.o.corruptAt !== undefined && this.addr <= this.o.corruptAt && this.o.corruptAt < this.addr + d.length) this.flash[this.o.corruptAt] ^= 1;
        this.addr += d.length; this.out(ok);
      } else if (op === 0x29 && rev >= 3) this.out(this.u32(APJ.crc32(this.flash)), ok);
      else if (op === 0x24 && rev === 2) { this.addr = 0; this.out(ok); } else if (op === 0x28 && rev === 2) { this.out(this.flash.subarray(this.addr, this.addr + f[1]), ok); this.addr += f[1]; } else if (op === 0x34) { this.ext.fill(0xff); this.eaddr = 0; this.out(ok, 10, 60, 100, ok); } else if (op === 0x35) { f.copy(this.ext, this.eaddr, 2, 2 + f[1]); this.eaddr += f[1]; this.out(ok); } else if (op === 0x37) this.out(this.u32(APJ.crc32(this.ext.subarray(0, f.readUInt32LE(1)))), ok);
      else if (op === 0x30) { this.rebooted = true; this.out(ok); } else this.out(inv);
    }
  }
}

const bytes = (n, seed = 7) => { const b = Buffer.alloc(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x >> 16; } return b; };
const makeApj = (o = {}) => { const img = o.img || bytes(10001); const j = { board_id: 140, magic: 'APJFWv1', image: zlib.deflateSync(img).toString('base64'), image_size: img.length, summary: 'CubeOrange', version: '0.1', git_identity: 'abcdef0123', ...o.json }; if (o.extf) { j.extf_image = zlib.deflateSync(o.extf).toString('base64'); j.extf_image_size = o.extf.length; } return JSON.stringify(j); };

if (!process.env.SM_FAKES_ONLY) {
  test('apj: görüntü açılır, 4 bayta 0xFF ile tamamlanır; bozuk dosyalar reddedilir', () => {
    const img = bytes(10001);
    const fw = APJ.parseApj(makeApj({ img }));
    assert.strictEqual(fw.image.length, 10004);
    assert.ok(fw.image.subarray(0, 10001).equals(img));
    assert.deepStrictEqual([...fw.image.subarray(10001)], [255, 255, 255]);
    assert.throws(() => APJ.parseApj('<html>'), { code: 'bad_file' });
    assert.throws(() => APJ.parseApj(makeApj({ json: { image_size: 9999 } })), { code: 'bad_file' });
    assert.throws(() => APJ.parseApj(makeApj({ json: { board_id: undefined } })), { code: 'bad_file' });
  });

  test('CRC: bootloader değeri (başlangıç 0, sonda tersleme yok), dolgu flash sonuna kadar', () => {
    // Bilinen CRC-32 ("123456789" → cbf43926) başlangıç/son değeri farkından: ~crc(~0) biçimi
    assert.strictEqual((APJ.crc32(Buffer.from('123456789'), 0xffffffff) ^ 0xffffffff) >>> 0, 0xcbf43926);
    const b = bytes(100);
    assert.strictEqual(APJ.crcPadded(b, 256), APJ.crc32(Buffer.concat([b, Buffer.alloc(156, 0xff)])));
  });

  test('bootloader: kimlik, yazma, CRC doğrulama, yeniden başlatma (rev 5)', async () => {
    const fw = APJ.parseApj(makeApj());
    const board = new FakeBoard();
    const bl = new Bootloader(board);
    const info = await bl.identify();
    assert.deepStrictEqual([info.blRev, info.boardId, info.flashSize, info.chipDesc, info.sn], [5, 140, 65536, 'STM32H7[4|5]x,V', '010203000102030401020308']);
    assert.strictEqual(await bl.sameFirmware(fw), false);
    const steps = [];
    await bl.upload(fw, (s, p) => { steps.push(s); assert.ok(p >= 0 && p <= 100); });
    assert.ok(board.flash.subarray(0, fw.image.length).equals(fw.image));
    assert.deepStrictEqual([...new Set(steps)], ['erase', 'program', 'verify']);
    assert.strictEqual(await bl.sameFirmware(fw), true);
    await bl.reboot(); await new Promise((r) => setTimeout(r, 20));
    assert.ok(board.rebooted);
  });

  test('bootloader: desteklenmeyen bilgi istekleri kimliği bozmaz; rev 2 okuyarak doğrular', async () => {
    const a = new Bootloader(new FakeBoard({ noDesc: true, noExtfInfo: true }));
    const i = await a.identify();
    assert.deepStrictEqual([i.chipDesc, i.extfSize, i.boardId], ['', 0, 140]);
    const old = new FakeBoard({ rev: 2 });
    const b = new Bootloader(old); await b.identify();
    const fw = APJ.parseApj(makeApj());
    await b.upload(fw);
    assert.ok(old.ops.includes(0x28));
    const bad = new Bootloader(new FakeBoard({ rev: 2, corruptAt: 5000 })); await bad.identify();
    await assert.rejects(bad.upload(fw), { code: 'verify_failed' });
  });

  test('bootloader: yanlış kart, küçük flash, bozuk yazma; ilk ikisinde kart SİLİNMEZ', async () => {
    const fw = APJ.parseApj(makeApj());
    for (const [o, code] of [[{ boardId: 9 }, 'board_mismatch'], [{ flash: 8192 }, 'flash_too_small']]) {
      const board = new FakeBoard(o); const bl = new Bootloader(board); await bl.identify();
      await assert.rejects(bl.upload(fw), { code });
      assert.strictEqual(board.erased, 0);
    }
    const bl = new Bootloader(new FakeBoard({ corruptAt: 100 })); await bl.identify();
    await assert.rejects(bl.upload(fw), { code: 'verify_failed' });
    const mute = new Bootloader(new FakeBoard({ mute: true }));
    await assert.rejects(mute.identify({ syncMs: 30, attempts: 2 }), { code: 'timeout' });
    assert.ok(Bootloader.compatible(33, 9) && !Bootloader.compatible(9, 33));
  });

  test('bootloader: dış flash silinir, yazılır, doğrulanır; dış flash yoksa durur', async () => {
    const fw = APJ.parseApj(makeApj({ extf: bytes(3001, 3) }));
    const board = new FakeBoard({ extf: 16384 }); const bl = new Bootloader(board); await bl.identify();
    await bl.upload(fw);
    assert.ok(board.ext.subarray(0, 3001).equals(bytes(3001, 3)) && board.flash.subarray(0, 10001).equals(bytes(10001)));
    const none = new FakeBoard(); const b2 = new Bootloader(none); await b2.identify();
    await assert.rejects(b2.upload(fw), { code: 'extf_too_small' });
    assert.strictEqual(none.erased, 0);
  });

  test('apj içine parametre gömme: uzunluk alanı, sığmayan ve bozuk metin', () => {
    const img = bytes(2000); APJ.PARM_MAGIC.copy(img, 500); img.writeUInt16LE(64, 516); img.writeUInt16LE(0, 518);
    const out = APJ.parseApj(APJ.embedParams(makeApj({ img }), 'RTL_ALT 2000\r\nFENCE_ENABLE,1\n'));
    const len = out.image.readUInt16LE(518);
    assert.strictEqual(out.image.toString('latin1', 520, 520 + len), 'RTL_ALT 2000\nFENCE_ENABLE,1\n');
    assert.strictEqual(out.image.readUInt16LE(516), 64);
    assert.throws(() => APJ.embedParams(makeApj({ img }), 'RTL_ALT 2000\n'.repeat(10)), { code: 'params_too_long' });
    assert.throws(() => APJ.embedParams(makeApj({ img }), 'merhaba'), { code: 'bad_params' });
    assert.throws(() => APJ.embedParams(makeApj(), 'RTL_ALT 1'), { code: 'no_param_area' });
  });

  test('Intel HEX: adresler, sağlama toplamı, DFU hex\'i ayırt edilir', () => {
    const rec = (a, t, d) => { const b = Buffer.from([d.length, a >> 8, a & 255, t, ...d]); const c = (256 - (b.reduce((x, y) => x + y, 0) & 255)) & 255; return `:${b.toString('hex')}${Buffer.from([c]).toString('hex')}`.toUpperCase(); };
    const f = APJ.parseHex([rec(0, 0, [1, 2]), rec(4, 0, [9]), rec(0, 1, [])].join('\r\n'));
    assert.deepStrictEqual([...f], [1, 2, 255, 255, 9]);
    assert.throws(() => APJ.parseHex(':020000000102FA\n:00000001FF'), { code: 'bad_file' });
    assert.throws(() => APJ.parseHex(rec(0, 0, [1])), { code: 'bad_file' });
    assert.throws(() => APJ.parseHex([rec(0, 4, [0x08, 0]), rec(0, 0, [1]), rec(0, 1, [])].join('\n')), { code: 'too_large' });
  });

  test('STK500v2: ATmega2560 yazma ve geri okuma; başka yongada durur', async () => {
    class Avr extends Duplex {
      constructor(sig) { super(); this.sig = sig; this.mem = Buffer.alloc(262144, 0xff); this.a = 0; this.writes = 0; }
      _read() {}
      _write(d, _e, cb) { cb(); const n = d.readUInt16BE(2); const m = d.subarray(5, 5 + n); let r = [m[0], 0]; if (m[0] === 6) this.a = m.readUInt32BE(1) * 2; else if (m[0] === 0x1b) r = [m[0], 0, this.sig[m[4]], 0]; else if (m[0] === 0x13) { m.copy(this.mem, this.a, 10, 10 + m.readUInt16BE(1)); this.writes++; } else if (m[0] === 0x14) r = [m[0], 0, ...this.mem.subarray(this.a, this.a + 256), 0]; const p = Buffer.from([0x1b, d[1], r.length >> 8, r.length & 255, 0x0e, ...r, 0]); p[p.length - 1] = p.reduce((x, y) => x ^ y, 0); setImmediate(() => { this.push(p.subarray(0, 3)); this.push(p.subarray(3)); }); }
    }
    const avr = new Avr([0x1e, 0x98, 0x01]); const p = new Stk500(avr); await p.connect(); await p.upload(bytes(1000)); await p.leave();
    assert.ok(avr.mem.subarray(0, 1000).equals(bytes(1000)));
    const other = new Avr([0x1e, 0x97, 0x03]);
    await assert.rejects(new Stk500(other).connect(), { code: 'board_mismatch' });
    assert.strictEqual(other.writes, 0);
  });

  const F = (o) => ({ board_id: 140, 'mav-type': 'Copter', format: 'apj', platform: 'CubeOrange', url: `https://firmware.ardupilot.org/${Math.random()}.apj`, 'mav-firmware-version': '4.5.7', 'mav-firmware-version-type': 'OFFICIAL', latest: 1, USBID: ['0x2DAE/0x1016'], bootloader_str: ['CubeOrange-BL'], ...o });
  const manifest = { 'format-version': '1.0.0', firmware: [F(), F({ 'mav-firmware-version': '4.10.0', latest: 0 }), F({ 'mav-firmware-version-type': 'DEV', 'mav-firmware-version': '4.7.0' }), F({ 'mav-type': 'FIXED_WING' }), F({ format: 'bin' }), F({ platform: 'CubeOrange-bdshot' }), F({ platform: 'fmuv3', board_id: 9, USBID: ['0x1209/0x5740'], bootloader_str: ['fmuv2-BL'] }), F({ platform: 'SITL_x86_64_linux_gnu', format: 'ELF', board_id: 0, USBID: [] }), { url: 'javascript:1' }] };

  test('manifest: kart eşleme, en yeni sürüm (4.10 > 4.5), süzme', () => {
    const rows = M.buildIndex(manifest);
    assert.strictEqual(rows.length, 8);
    const l = M.latestFor(rows, { platform: 'CubeOrange', channel: 'stable' });
    assert.deepStrictEqual(l.map((r) => [r.t, r.v]), [['Copter', '4.10.0'], ['FIXED_WING', '4.5.7']]);
    assert.strictEqual(M.latestFor(rows, { platform: 'CubeOrange', channel: 'dev' })[0].v, '4.7.0');
    const linux = M.matchBoard(rows, { vendorId: '2dae', productId: '1016', pnpId: 'usb-Hex_ProfiCNC_CubeOrange-BL_3A0025-if00' });
    assert.deepStrictEqual([linux.exact, linux.platforms, linux.bootloader], [true, ['CubeOrange'], true]);
    const usb = M.matchBoard(rows, { vendorId: '2dae', productId: '1016', friendlyName: 'USB Serial Device (COM5)' });
    assert.deepStrictEqual([usb.exact, usb.platforms], [false, ['CubeOrange', 'CubeOrange-bdshot']]);
    assert.deepStrictEqual(M.matchBoard(rows, { vendorId: '10c4', productId: 'ea60', friendlyName: 'Silicon Labs CP210x (COM3)' }).platforms, []);
    assert.deepStrictEqual(M.matchBoard(rows, { friendlyName: 'fmuv2-BL (COM7)' }).platforms, ['fmuv3']);
    const q = M.query(rows, { platform: 'CubeOrange', type: 'Copter' });
    assert.strictEqual(q.total, 3);
    assert.deepStrictEqual(q.options.type, ['Copter', 'FIXED_WING']); // seçili alanın öteki seçenekleri de görünür
    assert.strictEqual(M.sitlRow(rows, { arch: 'x64', type: 'Copter', channel: 'stable' }).f, 'ELF');
    assert.strictEqual(M.sitlRow(rows, { arch: 'arm64', type: 'Copter', channel: 'stable' }), null);
  });

  // ---- Hizmet: gerçek http sunucusu + sahte seri kapı ----
  async function setup(board, o = {}) {
    const img = o.img || bytes(10001);
    const hits = [];
    const srv = http.createServer((q, r) => { hits.push(q.url); if (q.url.endsWith('manifest.json.gz')) r.end(zlib.gzipSync(JSON.stringify({ firmware: [F({ url: `http://127.0.0.1:${srv.address().port}/fw/arducopter.apj` })] }))); else if (q.url.endsWith('.apj')) r.end(makeApj({ img })); else { r.statusCode = 404; r.end('yok'); } });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    process.env.MPL_SM_MIRROR = `http://127.0.0.1:${srv.address().port}`;
    const mod = require('../src/services/smfw'); mod._reset();
    const cmds = []; const events = [];
    const session = { conn: { type: 'serial', serialPort: '/dev/ttyACM0' }, status: 'online', wanted: true, vehicle: { armed: !!o.armed, command: async (id, p) => { cmds.push([id, p[0]]); return { ok: true }; } }, disconnect() { this.wanted = false; this.status = 'offline'; cmds.push('disconnect'); }, async connect() { this.wanted = true; cmds.push('connect'); } };
    const root = fs.mkdtempSync(path.join(tmp, 'fw-'));
    const svc = mod.create({ dirs: { userData: () => root }, session, emit: (e, d) => events.push([e, d]), fetch: (u, x) => fetch(u, x), t: (k) => k }, { scanMs: 700, resumeMs: 10, serial: { list: async () => [{ path: '/dev/ttyACM0', vendorId: '2dae', productId: '1016' }], open: async () => { if (session.wanted) throw new Error('Access denied'); board.isOpen = true; return board; }, close: async (s) => { if (s) s.isOpen = false; }, set: async () => {} } });
    return { svc, m: svc.methods, cmds, events, hits, img, done: () => { delete process.env.MPL_SM_MIRROR; srv.close(); srv.closeAllConnections(); } };
  }

  test('hizmet: listeyi indir → seç → bootloader\'a al → yaz → yeniden bağlan', async () => {
    const board = new FakeBoard(); const x = await setup(board);
    try {
      const l = await x.m.load(); assert.deepStrictEqual(l.platforms.map((p) => p.platform), ['CubeOrange']);
      assert.strictEqual((await x.m.ports()).ports[0].platforms[0], 'CubeOrange');
      const row = x.m.latest({ platform: 'CubeOrange', channel: 'stable' }).rows[0];
      await assert.rejects(x.m.pick({ u: 'http://kotu/x.apj' }), { code: 'not_found' });
      const s = await x.m.pick(row); assert.strictEqual(s.picked.boardId, 140);
      const r = await x.m.upload({}); assert.strictEqual(r.ok, true, JSON.stringify(r));
      assert.ok(board.flash.subarray(0, 10001).equals(x.img) && board.rebooted);
      await new Promise((q) => setTimeout(q, 40));
      assert.deepStrictEqual(x.cmds, [[246, 3], 'disconnect', 'connect']);
      assert.strictEqual(x.m.state().phase, 'done');
    } finally { x.done(); }
  });

  test('hizmet: yanlış kartta ve kurulu araçta yazmaz; aynı yazılımda sorar', async () => {
    const wrong = new FakeBoard({ boardId: 9 }); let x = await setup(wrong);
    try { await x.m.load(); await x.m.pick(x.m.latest({ platform: 'CubeOrange', channel: 'stable' }).rows[0]); const r = await x.m.upload({}); assert.strictEqual(r.error, 'board_mismatch'); assert.strictEqual(wrong.erased, 0); assert.strictEqual(x.m.state().error.wrote, false); } finally { x.done(); }
    x = await setup(new FakeBoard(), { armed: true });
    try { await x.m.load(); await x.m.pick(x.m.latest({ platform: 'CubeOrange', channel: 'stable' }).rows[0]); await assert.rejects(x.m.upload({}), { code: 'smArmed' }); assert.deepStrictEqual(x.cmds, []); } finally { x.done(); }
    const same = new FakeBoard({ image: bytes(10001) }); x = await setup(same);
    try {
      await x.m.load(); await x.m.pick(x.m.latest({ platform: 'CubeOrange', channel: 'stable' }).rows[0]);
      const p = x.m.upload({}); while (x.m.state().phase !== 'ask') await new Promise((q) => setTimeout(q, 10));
      x.m.answer(false); assert.strictEqual((await p).error, 'cancelled'); assert.strictEqual(same.erased, 0); assert.ok(same.rebooted);
    } finally { x.done(); }
    x = await setup(new FakeBoard({ mute: true }));
    try { await x.m.load(); await x.m.pick(x.m.latest({ platform: 'CubeOrange', channel: 'stable' }).rows[0]); assert.strictEqual((await x.m.upload({})).error, 'smNoBootloader'); } finally { x.done(); }
  });
}

module.exports = { FakeBoard, makeApj, bytes };
