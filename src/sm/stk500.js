'use strict';

// STK500v2: APM 1/2.x (ATmega2560, 115200 baud) yazılım yükleme. Kaynak: Mission Planner ExtLibs/Arduino/ArduinoSTKv2.cs + UploadArduino.
//   const p = new Stk500(duplex); await p.connect(); await p.upload(görüntü, onProgress(adım, yüzde)); await p.leave();
// Port açılınca DTR/RTS düşürülüp kaldırılarak kart sıfırlanır (çağıranın işi: stream.set).

const { ByteIO } = require('./bootloader');
const err = (code, detail) => Object.assign(new Error(detail || code), { code });
const FLASH_MAX = 262144 - 8192; // bootloader bölümü hariç
const SIG_2560 = [0x1e, 0x98, 0x01];

class Stk500 {
  constructor(stream) { this.io = new ByteIO(stream); this.seq = 1; }

  async cmd(body, ms = 1000) {
    const seq = this.seq; this.seq = (this.seq + 1) & 0xff;
    const head = Buffer.from([0x1b, seq, body.length >> 8, body.length & 0xff, 0x0e]);
    const pkt = Buffer.concat([head, Buffer.from(body), Buffer.alloc(1)]);
    pkt[pkt.length - 1] = pkt.subarray(0, -1).reduce((a, x) => a ^ x, 0);
    this.io.flush();
    await this.io.write(pkt);
    while ((await this.io.read(1, ms))[0] !== 0x1b);
    const h = await this.io.read(4, ms);
    const n = h.readUInt16BE(1);
    if (h[3] !== 0x0e || n > 600) throw err('protocol');
    const rest = await this.io.read(n + 1, ms);
    if ([0x1b, ...h, ...rest].reduce((a, x) => a ^ x, 0) !== 0) throw err('protocol', 'checksum');
    if (h[0] !== seq || rest[0] !== body[0]) throw err('protocol', 'sequence');
    if (rest[1] !== 0) throw err('op_failed', `0x${rest[1].toString(16)}`);
    return rest.subarray(0, n);
  }

  _addr(a) { const w = a >> 1; return this.cmd([0x06, (w >> 24) & 0xff, (w >> 16) & 0xff, (w >> 8) & 0xff, w & 0xff]); }

  async connect() {
    for (let i = 0; ; i++) { try { await this._addr(0); break; } catch (e) { if (i >= 5 || e.code === 'port_closed') throw e; } }
    const sig = [];
    for (let i = 0; i < 3; i++) sig.push((await this.cmd([0x1b, 0, 0, 0, i]))[2]);
    if (sig.some((x, i) => x !== SIG_2560[i])) throw err('board_mismatch', sig.map((x) => x.toString(16)).join(' '));
  }

  async upload(image, progress = () => {}) {
    if (image.length > FLASH_MAX) throw err('flash_too_small', `${image.length} > ${FLASH_MAX}`);
    for (let a = 0; a < image.length; a += 256) {
      const part = Buffer.alloc(256, 0xff);
      image.copy(part, 0, a, Math.min(image.length, a + 256));
      await this._addr(a);
      await this.cmd(Buffer.concat([Buffer.from([0x13, 1, 0, 0, 0, 0, 0, 0, 0, 0]), part]), 3000);
      progress('program', Math.min(100, ((a + 256) / image.length) * 100));
    }
    for (let a = 0; a < image.length; a += 256) {
      await this._addr(a);
      const got = (await this.cmd([0x14, 1, 0], 3000)).subarray(2, 258);
      const n = Math.min(256, image.length - a);
      if (!got.subarray(0, n).equals(image.subarray(a, a + n))) throw err('verify_failed', `@${a}`);
      progress('verify', Math.min(100, ((a + 256) / image.length) * 100));
    }
  }

  async leave() { try { await this.cmd([0x11]); } catch { /* yok */ } }
}

module.exports = { Stk500, FLASH_MAX };
