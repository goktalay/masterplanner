'use strict';
// SiK telsiz önyükleyicisi (Radio/Uploader.cs) ve RFD900x ailesinin XMODEM yüklemesi (Radio/XModem.cs).
const { sleep, err } = require('./port');

const C = { OK: 0x10, FAILED: 0x11, INSYNC: 0x12, EOC: 0x20, GET_SYNC: 0x21, GET_DEVICE: 0x22, CHIP_ERASE: 0x23, LOAD_ADDRESS: 0x24, PROG_FLASH: 0x25, READ_FLASH: 0x26, PROG_MULTI: 0x27, READ_MULTI: 0x28, REBOOT: 0x30 };
const PROG_MAX = 32;
const READ_MAX = 255;

const BOARDS = {
  0x4D: { name: 'RF50' }, 0x4E: { name: 'HM-TRP', url: 'hm_trp' }, 0x42: { name: 'RFD900', url: 'rfd900' }, 0x43: { name: 'RFD900a', url: 'rfd900a' }, 0x50: { name: 'HB1060' },
  0x81: { name: 'RFD900u' }, 0x82: { name: 'RFD900+' }, 0x83: { name: 'RFD900x', x: true }, 0x84: { name: 'RFD900x2', x: true }, 0x85: { name: 'RFD900ux2', x: true }, 0x88: { name: 'RFD900ux', x: true },
};
const FREQS = { 0x43: 433, 0x47: 470, 0x86: 868, 0x91: 915 };

class Uploader {
  constructor(port) { this.port = port; this.timeout = 2000; }
  send(...bytes) { return this.port.write(Buffer.from(bytes.flatMap((b) => (Buffer.isBuffer(b) ? [...b] : [b])))); }
  async byte() { const b = await this.port.readByte(this.timeout); if (b < 0) throw err('timeout'); return b; }
  async getSync() {
    const a = await this.byte();
    if (a !== C.INSYNC) throw err('hw_boot', `0x${a.toString(16)} (INSYNC beklenirken)`);
    const b = await this.byte();
    if (b !== C.OK) throw err('hw_boot', `0x${b.toString(16)} (OK beklenirken)`);
  }
  async sync() { this.port.flush(); await this.send(C.GET_SYNC, C.EOC); await this.getSync(); }
  async trySync(times = 4) {
    const keep = this.timeout; this.timeout = 400;
    try {
      for (let i = 0; i < times; i++) {
        try { await this.sync(); return true; } catch (e) { if (e.code === 'link_closed') throw e; }
        await this.port.write(Buffer.alloc(PROG_MAX + 2, C.EOC)); // yarım kalmış komutu tamamla
        await sleep(100); this.port.flush();
      }
      return false;
    } finally { this.timeout = keep; }
  }
  async device() {
    await this.send(C.GET_DEVICE, C.EOC);
    const id = await this.byte(); const freq = await this.byte();
    await this.getSync();
    this.id = id;
    return { id, freq };
  }
  async erase() { await this.send(C.CHIP_ERASE, C.EOC); await sleep(this.eraseWait ?? 2000); const keep = this.timeout; this.timeout = 20000; try { await this.getSync(); } finally { this.timeout = keep; } }
  async address(a) {
    const b = [a & 0xFF, (a >> 8) & 0xFF];
    if (this.id & 0x80) b.push((a >> 16) & 0xFF);
    await this.send(C.LOAD_ADDRESS, ...b, C.EOC); await this.getSync();
  }
  async progMulti(d) { await this.send(C.PROG_MULTI, d.length, d, C.EOC); await this.getSync(); }
  async verifyMulti(d) {
    await this.send(C.READ_MULTI, d.length, C.EOC);
    for (let i = 0; i < d.length; i++) if ((await this.byte()) !== d[i]) throw err('hw_verify', `+${i}`);
    await this.getSync();
  }
  async reboot() { await this.send(C.REBOOT); }

  /** hex: parseIhex sonucu. onProgress(aşama, oran) */
  async upload(hex, onProgress = () => {}, cancelled = () => false) {
    if (!(await this.trySync())) throw err('hw_no_boot');
    const dev = await this.device();
    if (hex.banked && !(dev.id & 0x80)) throw err('hw_fw_board');
    onProgress('erase', 0);
    await this.erase();
    for (const phase of ['write', 'verify']) {
      let done = 0; const step = phase === 'write' ? PROG_MAX : READ_MAX;
      for (const b of hex.blocks) {
        await this.address(b.addr);
        for (let i = 0; i < b.data.length; i += step) {
          if (cancelled()) throw err('user');
          const part = b.data.subarray(i, i + step);
          await (phase === 'write' ? this.progMulti(part) : this.verifyMulti(part));
          done += part.length; onProgress(phase, done / hex.size);
        }
      }
    }
    await this.reboot();
    return dev;
  }
}

// ─── XMODEM-CRC (128 bayt) ────────────────────────────────────────────────────
function xcrc(d) { let c = 0; for (const b of d) { c ^= b << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF; } return c; }
function xblock(data, n) {
  const p = Buffer.alloc(133, 0x26);
  p[0] = 0x01; p[1] = n & 0xFF; p[2] = 255 - (n & 0xFF);
  Buffer.from(data).copy(p, 3, 0, 128);
  p.writeUInt16BE(xcrc(p.subarray(3, 131)), 131);
  return p;
}
async function xmodemSend(port, data, onProgress = () => {}, cancelled = () => false) {
  const ack = async () => { let b; do { b = await port.readByte(2000); } while (b === 0x43); return b === 0x06; };
  const total = Math.ceil(data.length / 128);
  for (let i = 0; i < total; i++) {
    let ok = false;
    for (let r = 0; r < 10 && !ok; r++) { if (cancelled()) throw err('user'); port.flush(); await port.write(xblock(data.subarray(i * 128, i * 128 + 128), i + 1)); ok = await ack(); }
    if (!ok) throw err('hw_xmodem');
    onProgress('write', (i + 1) / total);
  }
  for (let r = 0; r < 10; r++) { await port.write(Buffer.from([0x04])); if (await ack()) return true; }
  throw err('hw_xmodem');
}

module.exports = { Uploader, C, BOARDS, FREQS, xmodemSend, xblock, xcrc };
