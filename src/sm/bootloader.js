'use strict';

// PX4 / ArduPilot ChibiOS bootloader protokolü (seri). Kaynak: Mission Planner ExtLibs/px4uploader/Uploader.cs.
//   const bl = new Bootloader(duplex);            duplex: SerialPort ya da herhangi bir Node Duplex akışı
//   await bl.identify();                          → { boardId, boardRev, blRev, flashSize, extfSize, chip, chipDesc, sn }
//   await bl.sameFirmware(fw);                    kartta aynı yazılım var mı (CRC)
//   await bl.upload(fw, onProgress(adım, yüzde)); adım: erase | extf-erase | extf-program | extf-verify | program | verify
//   await bl.reboot();
// Hatalar Error nesnesidir; .code: timeout | protocol | invalid_op | op_failed | bl_unsupported | board_mismatch | flash_too_small | extf_too_small | verify_failed | port_closed

const { crc32, crcPadded } = require('./apj');

const C = { OK: 0x10, FAILED: 0x11, INSYNC: 0x12, INVALID: 0x13, BAD_SILICON: 0x14, EOC: 0x20, GET_SYNC: 0x21, GET_DEVICE: 0x22, CHIP_ERASE: 0x23, CHIP_VERIFY: 0x24, PROG_MULTI: 0x27, READ_MULTI: 0x28, GET_CRC: 0x29, GET_SN: 0x2b, GET_CHIP: 0x2c, GET_CHIP_DES: 0x2e, REBOOT: 0x30, EXTF_ERASE: 0x34, EXTF_PROG_MULTI: 0x35, EXTF_GET_CRC: 0x37 };
const INFO = { BL_REV: 1, BOARD_ID: 2, BOARD_REV: 3, FLASH_SIZE: 4, EXTF_SIZE: 6 };
const BL_REV_MIN = 2; const BL_REV_MAX = 20; const CHUNK = 252;
const err = (code, detail) => Object.assign(new Error(detail || code), { code });

// Bayt akışından zaman aşımlı okuma
class ByteIO {
  constructor(stream) {
    this.s = stream; this.buf = Buffer.alloc(0); this.want = null; this.dead = null;
    this._data = (d) => { this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : Buffer.from(d); this._check(); };
    this._end = (e) => { this.dead = err('port_closed', e && e.message); if (this.want) { const w = this.want; this.want = null; clearTimeout(w.timer); w.reject(this.dead); } };
    stream.on('data', this._data); stream.on('error', this._end); stream.on('close', this._end);
  }

  _check() { const w = this.want; if (w && this.buf.length >= w.n) { this.want = null; clearTimeout(w.timer); const out = this.buf.subarray(0, w.n); this.buf = this.buf.subarray(w.n); w.resolve(out); } }

  read(n, ms) {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((resolve, reject) => {
      this.want = { n, resolve, reject, timer: setTimeout(() => { this.want = null; reject(err('timeout')); }, ms) };
      this._check();
    });
  }

  write(data) {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(err('timeout', 'write')), 5000);
      this.s.write(Buffer.from(data), (e) => { clearTimeout(timer); if (e) reject(err('port_closed', e.message)); else resolve(); });
    });
  }

  flush() { this.buf = Buffer.alloc(0); }
  release() { this.s.off('data', this._data); this.s.off('close', this._end); } // 'error' dinleyicisi kalır: kapanırken gelen hata süreci düşürmesin
}

const le32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };

class Bootloader {
  constructor(stream) { this.io = new ByteIO(stream); this.info = null; this.timeout = 1000; }

  async _reply(ms = this.timeout) {
    const a = (await this.io.read(1, ms))[0];
    if (a !== C.INSYNC) throw err('protocol', `0x${a.toString(16)} ≠ INSYNC`);
    const b = (await this.io.read(1, ms))[0];
    if (b === C.INVALID) throw err('invalid_op');
    if (b === C.FAILED) throw err('op_failed');
    if (b === C.BAD_SILICON) throw err('op_failed', 'bad silicon revision');
    if (b !== C.OK) throw err('protocol', `0x${b.toString(16)} ≠ OK`);
  }

  async sync(ms) { this.io.flush(); await this.io.write([C.GET_SYNC, C.EOC]); await this._reply(ms); }

  async _u32(ms = this.timeout) {
    const a = await this.io.read(2, ms);
    if (a[0] === C.INSYNC && a[1] === C.INVALID) throw err('invalid_op'); // desteklenmeyen istek: değer yerine doğrudan yanıt
    return Buffer.concat([a, await this.io.read(2, ms)]).readUInt32LE(0);
  }

  async getInfo(param) { await this.io.write([C.GET_DEVICE, param, C.EOC]); const v = await this._u32(); await this._reply(); return v; }

  async _optional(fn) { try { return await fn(); } catch (e) { if (e.code === 'port_closed') throw e; await this.sync(); return null; } }

  async identify({ syncMs = 250, attempts = 3 } = {}) {
    for (let i = 1; ; i++) { try { await this.sync(syncMs); break; } catch (e) { if (i >= attempts || e.code === 'port_closed') throw e; } }
    const blRev = await this.getInfo(INFO.BL_REV);
    if (blRev < BL_REV_MIN || blRev > BL_REV_MAX) throw err('bl_unsupported', String(blRev));
    const d = { blRev, boardId: await this.getInfo(INFO.BOARD_ID), boardRev: await this.getInfo(INFO.BOARD_REV), flashSize: await this.getInfo(INFO.FLASH_SIZE), extfSize: 0, chip: null, chipDesc: '', sn: '' };
    if (blRev >= 5) {
      d.chip = await this._optional(async () => { await this.io.write([C.GET_CHIP, C.EOC]); const v = await this._u32(); await this._reply(); return v; });
      d.chipDesc = (await this._optional(async () => { await this.io.write([C.GET_CHIP_DES, C.EOC]); const n = await this._u32(); if (n > 200) throw err('protocol'); const s = n ? (await this.io.read(n, this.timeout)).toString('latin1') : ''; await this._reply(); return s; })) || '';
      d.sn = (await this._optional(async () => { const parts = []; for (let a = 0; a < 12; a += 4) { await this.io.write([C.GET_SN, ...le32(a), C.EOC]); parts.push(await this.io.read(4, this.timeout)); await this._reply(); } return Buffer.concat(parts).toString('hex').toUpperCase(); })) || '';
      d.extfSize = (await this._optional(() => this.getInfo(INFO.EXTF_SIZE))) || 0;
    }
    this.info = d;
    return d;
  }

  // Yazmadan önce: kart kimliği ve flash boyutu uyuyor mu? (33 = AUAV-X2.1 bootloader'ı, fmuv2/3 yazılımını (9) kabul eder)
  static compatible(boardId, fwId) { return boardId === fwId || (boardId === 33 && fwId === 9); }

  check(fw) {
    const d = this.info;
    if (!d) throw err('protocol', 'identify');
    if (!Bootloader.compatible(d.boardId, fw.boardId)) throw Object.assign(err('board_mismatch', `${fw.boardId} ≠ ${d.boardId}`), { fw: fw.boardId, board: d.boardId });
    if (fw.image.length > d.flashSize) throw err('flash_too_small', `${fw.image.length} > ${d.flashSize}`);
    if (fw.extf.length > d.extfSize) throw err('extf_too_small', `${fw.extf.length} > ${d.extfSize}`);
  }

  async _crc() { await this.io.write([C.GET_CRC, C.EOC]); const v = await this._u32(20000); await this._reply(); return v; }
  async _extfCrc(size) { await this.io.write([C.EXTF_GET_CRC, ...le32(size), C.EOC]); const v = await this._u32(30000); await this._reply(); return v; }

  async sameFirmware(fw) {
    if (this.info.blRev < 3) return false;
    await this.sync();
    if (fw.image.length && (await this._crc()) !== crcPadded(fw.image, this.info.flashSize)) return false;
    if (fw.extf.length && (await this._extfCrc(fw.extf.length)) !== crc32(fw.extf)) return false;
    return true;
  }

  async _program(op, data, step, progress) {
    for (let i = 0; i < data.length; i += CHUNK) {
      const part = data.subarray(i, i + CHUNK);
      await this.io.write(Buffer.concat([Buffer.from([op, part.length]), part, Buffer.from([C.EOC])]));
      await this._reply(3000);
      progress(step, Math.min(100, ((i + part.length) / data.length) * 100));
    }
  }

  async upload(fw, progress = () => {}) {
    this.check(fw);
    if (fw.image.length) {
      // Önce iç flash silinir: dış flash yazılırken kesilirse kart eski yazılımı yarım dış flash'la çalıştırmasın
      progress('erase', 0);
      await this.sync();
      await this.getInfo(INFO.BL_REV); // bazı bootloader'lar silmeden önce sync + get_device ister
      await this.io.write([C.CHIP_ERASE, C.EOC]);
      await this._reply(40000);
      progress('erase', 100);
    }
    if (fw.extf.length) {
      progress('extf-erase', 0);
      await this.sync();
      await this.getInfo(INFO.BL_REV);
      await this.io.write([C.EXTF_ERASE, ...le32(fw.extf.length), C.EOC]);
      await this._reply();
      for (let pct = 0; pct < 95;) { pct = (await this.io.read(1, 30000))[0]; progress('extf-erase', Math.min(100, pct)); }
      for (;;) { const b = (await this.io.read(1, 30000))[0]; if (b !== C.INSYNC) continue; const c = (await this.io.read(1, 5000))[0]; if (c === C.OK) break; throw err('op_failed'); }
      progress('extf-erase', 100);
      await this._program(C.EXTF_PROG_MULTI, fw.extf, 'extf-program', progress);
      progress('extf-verify', 0);
      if ((await this._extfCrc(fw.extf.length)) !== crc32(fw.extf)) throw err('verify_failed', 'extf');
      progress('extf-verify', 100);
    }
    if (fw.image.length) {
      await this._program(C.PROG_MULTI, fw.image, 'program', progress);
      progress('verify', 0);
      if (this.info.blRev === 2) await this._verifyRead(fw.image, progress);
      else { const got = await this._crc(); const want = crcPadded(fw.image, this.info.flashSize); if (got !== want) throw err('verify_failed', `0x${got.toString(16)} ≠ 0x${want.toString(16)}`); }
      progress('verify', 100);
    }
  }

  async _verifyRead(data, progress) { // yalnız protokol 2
    await this.io.write([C.CHIP_VERIFY, C.EOC]);
    await this._reply();
    for (let i = 0; i < data.length; i += CHUNK) {
      const part = data.subarray(i, i + CHUNK);
      await this.io.write([C.READ_MULTI, part.length, C.EOC]);
      const got = await this.io.read(part.length, 3000);
      if (!got.equals(part)) throw err('verify_failed', `@${i}`);
      await this._reply();
      progress('verify', Math.min(100, ((i + part.length) / data.length) * 100));
    }
  }

  async reboot() { try { await this.io.write([C.REBOOT, C.EOC]); await this._reply(500); } catch { /* kart hemen kopar */ } }
}

module.exports = { Bootloader, ByteIO, CODES: C, INFO };
