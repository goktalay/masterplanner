'use strict';

// PX4 ULog (.ulg) → Log. Kaynak: Mission Planner ULog.cs ve PX4 ULog dosya biçimi.
// 16 baytlık başlık, ardından [boy u16][tür u8][gövde]. Konu adı tablo adı olur; çoklu örnekler "multi_id" alanıyla ayrılır (sensor_accel[1].x).

const { Table, Log } = require('./store');

const T = { int8_t: ['i8', 1], uint8_t: ['u8', 1], bool: ['u8', 1], char: ['u8', 1], int16_t: ['i16', 2], uint16_t: ['u16', 2], int32_t: ['i32', 4], uint32_t: ['u32', 4], int64_t: ['i64', 8], uint64_t: ['u64', 8], float: ['f32', 4], double: ['f64', 8] };
const NAV = { 0: 'Manual', 1: 'Altitude', 2: 'Position', 3: 'Mission', 4: 'Hold', 5: 'Return', 6: 'Position Slow', 10: 'Acro', 12: 'Descend', 13: 'Termination', 14: 'Offboard', 15: 'Stabilized', 17: 'Takeoff', 18: 'Land', 19: 'Follow Me', 20: 'Precision Land', 21: 'Orbit', 22: 'VTOL Takeoff' };
const LEVEL = { 48: 'EMERG', 49: 'ALERT', 50: 'CRIT', 51: 'ERR', 52: 'WARNING', 53: 'NOTICE', 54: 'INFO', 55: 'DEBUG' };

class UlogParser {
  constructor() { this.log = new Log('ulog'); this.formats = new Map(); this.subs = new Map(); this.rest = null; this.bytes = 0; this.head = false; this.last = null; this.t0 = null; }

  push(chunk) {
    this.bytes += chunk.length;
    const b = this.rest && this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk; const n = b.length; let p = 0; this.rest = null;
    if (!this.head) {
      if (n < 16) { this.rest = b; return; }
      if (b.toString('latin1', 0, 4) !== 'ULog' || b[4] !== 1 || b[5] !== 0x12 || b[6] !== 0x35) throw Object.assign(new Error('ULog başlığı yok'), { code: 'bad_log' });
      this.t0 = Number(b.readBigUInt64LE(8)) / 1e6; this.head = true; p = 16;
    }
    while (p + 3 <= n) {
      const len = b.readUInt16LE(p); const type = b[p + 2];
      if (!/[A-Za-z]/.test(String.fromCharCode(type))) { this._bad(); p++; continue; } // bozuk yer: sonraki geçerli başlığa kadar ilerle
      if (p + 3 + len > n) break;
      this._msg(String.fromCharCode(type), b, p + 3, len);
      p += 3 + len;
    }
    this.rest = p < n ? Buffer.from(b.subarray(p)) : null;
  }
  _bad() { this.log.errors++; }

  _msg(k, b, p, len) {
    switch (k) {
      case 'F': { const s = b.toString('latin1', p, p + len); const c = s.indexOf(':'); if (c > 0) this.formats.set(s.slice(0, c), s.slice(c + 1).split(';').filter(Boolean).map((x) => { const i = x.trim().lastIndexOf(' '); const m = /^([\w/]+)(?:\[(\d+)\])?$/.exec(x.trim().slice(0, i)); return m ? { type: m[1], n: m[2] ? Number(m[2]) : 0, name: x.trim().slice(i + 1) } : null; }).filter(Boolean)); break; }
      case 'I': { const kl = b[p]; const key = b.toString('latin1', p + 1, p + 1 + kl); const v = this._value(key.split(' ')[0], b, p + 1 + kl, p + len); this.log.info[key.split(' ').pop()] = v; break; }
      case 'P': { const kl = b[p]; const key = b.toString('latin1', p + 1, p + 1 + kl); this.log.setParam(key.split(' ').pop(), this._value(key.split(' ')[0], b, p + 1 + kl, p + len), this.t || 0); break; }
      case 'Q': { const kl = b[p + 1]; const key = b.toString('latin1', p + 2, p + 2 + kl); const q = this.log.params.get(key.split(' ').pop()); if (q && b[p] & 1) q.def = this._value(key.split(' ')[0], b, p + 2 + kl, p + len); break; }
      case 'A': {
        const multi = b[p]; const id = b.readUInt16LE(p + 1); const name = b.toString('latin1', p + 3, p + len);
        let tb = this.log.tables.get(name);
        if (!tb) {
          const fields = [{ name: 'multi_id', type: 'u8', off: 0, len: 1 }]; const size = this._flat(name, '', 1, fields, 0);
          if (!size) break;
          tb = new Table(name, fields, size); tb.inst = 'multi_id'; const ts = tb.field('timestamp'); tb.ts = ts ? ts.off : null; this.log.add(tb);
        }
        this.subs.set(id, { tb, multi, buf: Buffer.alloc(tb.recLen) });
        break;
      }
      case 'D': {
        const s = this.subs.get(b.readUInt16LE(p)); if (!s) break;
        const { tb, buf } = s; buf.fill(0); buf[0] = s.multi; b.copy(buf, 1, p + 2, Math.min(p + len, p + 2 + buf.length - 1));
        const t = tb.ts !== null ? (buf.readUInt32LE(tb.ts) + buf.readUInt32LE(tb.ts + 4) * 4294967296) / 1e6 : this.t || 0;
        this.t = t; this.log.push(tb, buf, 0, buf.length, t);
        break;
      }
      case 'L': case 'C': {
        const o = k === 'C' ? 2 : 0; const lv = LEVEL[b[p]] || ''; const t = Number(b.readBigUInt64LE(p + 1 + o)) / 1e6; const text = b.toString('utf8', p + 9 + o, p + len);
        if (!this.msgs) { this.msgs = this.log.add(new Table('logged_message', [{ name: 'timestamp', type: 'f64', off: 0, len: 8 }, { name: 'level', type: 'str', off: 8, len: 8 }, { name: 'message', type: 'str', off: 16, len: 240 }], 256)); }
        const r = Buffer.alloc(256); r.writeDoubleLE(t * 1e6, 0); r.write(lv, 8, 8); r.write(text, 16, 239); this.log.push(this.msgs, r, 0, 256, t);
        break;
      }
      case 'O': this.log.info.dropouts = (this.log.info.dropouts || 0) + 1; this.log.info.dropoutMs = (this.log.info.dropoutMs || 0) + b.readUInt16LE(p); break;
      default:
    }
  }

  // Biçimi düz alan listesine açar (iç içe türler "ad.alan", diziler "ad[i]")
  _flat(type, prefix, off, out, depth) {
    const fmt = this.formats.get(type); if (!fmt || depth > 6) return 0;
    let o = off;
    for (const f of fmt) {
      const base = T[f.type]; const pad = f.name.startsWith('_padding');
      if (base) { if (f.type === 'char' && f.n) out.push({ name: prefix + f.name, type: 'str', off: o, len: f.n }); else if (!pad) for (let i = 0; i < (f.n || 1); i++) out.push({ name: prefix + f.name + (f.n ? `[${i}]` : ''), type: base[0], off: o + i * base[1], len: base[1], ...(f.n ? { arr: prefix + f.name } : {}) }); o += base[1] * (f.n || 1); } else for (let i = 0; i < (f.n || 1); i++) { const e = this._flat(f.type, `${prefix}${f.name}${f.n ? `[${i}]` : ''}.`, o, out, depth + 1); if (!e) return 0; o = e; }
    }
    return o;
  }

  _value(type, b, a, e) {
    const m = /^(\w+?)(?:\[(\d+)\])?$/.exec(type); if (!m) return null;
    if (m[1] === 'char') return b.toString('utf8', a, e).replace(/\0+$/, '');
    const f = T[m[1]]; if (!f || a + f[1] > e) return null;
    const d = new DataView(b.buffer, b.byteOffset + a, e - a);
    return { i8: () => d.getInt8(0), u8: () => d.getUint8(0), i16: () => d.getInt16(0, true), u16: () => d.getUint16(0, true), i32: () => d.getInt32(0, true), u32: () => d.getUint32(0, true), i64: () => Number(d.getBigInt64(0, true)), u64: () => Number(d.getBigUint64(0, true)), f32: () => d.getFloat32(0, true), f64: () => d.getFloat64(0, true) }[f[0]]();
  }

  end() {
    const { log } = this; log.size = this.bytes; log.px4 = true;
    if (!this.head) throw Object.assign(new Error('ULog başlığı yok'), { code: 'bad_log' });
    const h = log.tables.get('vehicle_status'); const ty = h && h.n && h.has('system_type') ? h.value(0, 'system_type') : null;
    log.vehicle = { 1: 'plane', 2: 'copter', 13: 'copter', 14: 'copter', 10: 'rover', 19: 'plane', 20: 'plane', 21: 'plane', 22: 'plane' }[ty] || (log.params.has('MC_ROLL_P') ? 'copter' : null);
    log.firmware = `PX4 ${log.info.ver_sw_branch || log.info.ver_sw || ''}`.trim();
    const g = log.tables.get('vehicle_gps_position') || log.tables.get('sensor_gps');
    if (g && g.has('time_utc_usec')) { const u = g.col('time_utc_usec'); const t = g.times(); for (let i = 0; i < g.n; i++) if (u[i] > 1e15) { log.utc0 = u[i] / 1000 - t[i] * 1000; break; } }
    return log;
  }
}

module.exports = { UlogParser, NAV };
