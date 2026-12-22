'use strict';
// SBP ve NMEA çerçeveleri, NTRIP istemci metni ve Septentrio/Unicore yapılandırma komutları.
// Kaynak: ExtLibs/Utilities/{sbp,nmea,Septentrio,Unicore}.cs, ExtLibs/Comms/CommsNTRIP.cs.

function crcX(b) { let c = 0; for (const x of b) { c ^= x << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF; } return c; }

class SbpReader {
  constructor() { this.buf = []; }
  reset() { this.buf = []; }
  push(byte) {
    if (!this.buf.length && byte !== 0x55) return null;
    this.buf.push(byte); const b = this.buf;
    if (b.length < 6 || b.length < b[5] + 8) return null;
    this.buf = []; const p = Buffer.from(b);
    if (crcX(p.subarray(1, p.length - 2)) !== p.readUInt16LE(p.length - 2)) return null;
    return { type: p.readUInt16LE(1), packet: p };
  }
}

const nmeaSum = (body) => { let c = 0; for (const ch of body) c ^= ch.charCodeAt(0); return c.toString(16).toUpperCase().padStart(2, '0'); };
class NmeaReader {
  constructor() { this.s = ''; }
  reset() { this.s = ''; }
  push(byte) {
    const ch = String.fromCharCode(byte);
    if (ch === '$') { this.s = '$'; return null; }
    if (!this.s) return null;
    if (ch !== '\n') { this.s += ch; if (this.s.length > 120) this.s = ''; return null; }
    const m = /^\$([^*]+)\*([0-9A-F]{2})\r?$/i.exec(this.s); this.s = '';
    return m && nmeaSum(m[1]) === m[2].toUpperCase() ? { type: m[1].split(',')[0], fields: m[1].split(',') } : null;
  }
}

const degMin = (v, w) => { const a = Math.abs(v); let d = Math.floor(a); let m = Math.round((a - d) * 60 * 1e4) / 1e4; if (m >= 60) { d++; m = 0; } return `${String(d).padStart(w, '0')}${m.toFixed(4).padStart(7, '0')}`; };
/** GGA tümcesi. fixType: MAVLink GPS_FIX_TYPE */
function gga({ lat, lng, alt = 0, fixType = 3, sats = 10, hdop = 1 }, now = new Date()) {
  const q = { 4: 2, 5: 5, 6: 4 }[fixType] || 1;
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const time = `${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}.${p(Math.floor(now.getUTCMilliseconds() / 10))}`;
  const body = `GPGGA,${time},${degMin(lat, 2)},${lat < 0 ? 'S' : 'N'},${degMin(lng, 3)},${lng < 0 ? 'W' : 'E'},${q},${p(sats)},${hdop.toFixed(1)},${alt.toFixed(2)},M,0,M,0.0,0`;
  return `$${body}*${nmeaSum(body)}\r\n`;
}

// ─── NTRIP ────────────────────────────────────────────────────────────────────
/** 'ntrip://kullanıcı:parola@sunucu:2101/BAGLANTI' → alanlar (kullanıcı adında @ olabilir). */
function parseUrl(url) {
  const m = /^(?:(https?|ntrips?):\/\/)?(?:(.*)@)?([^/@:]+|\[[^\]]+\])(?::(\d+))?(?:\/(.*))?$/i.exec(String(url).trim());
  if (!m) return null;
  const tls = /^(https|ntrips)$/i.test(m[1] || '') || m[4] === '443';
  const [user, ...rest] = (m[2] || '').split(':');
  const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  return { tls, host: m[3], port: Number(m[4]) || (tls ? 443 : 2101), user: dec(user), pass: dec(rest.join(':')), mount: m[5] || '' };
}
function ntripRequest({ host, port, mount = '', user = '', pass = '', v1 = false }) {
  const path = `/${encodeURI(String(mount).replace(/^\//, ''))}`;
  if (/[\r\n]/.test(`${host}${path}`)) throw Object.assign(new Error('adres'), { code: 'hw_ntrip' });
  return [`GET ${path} HTTP/1.${v1 ? 0 : 1}`, ...(v1 ? [] : [`Host: ${host}:${port}`, 'Ntrip-Version: Ntrip/2.0']), 'User-Agent: NTRIP MasterPlanner/1.0',
    ...(user ? [`Authorization: Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`] : []), 'Connection: close', '', ''].join('\r\n');
}

/** HTTP/ICY yanıt başlığını ayırır, parçalı (chunked) gövdeyi açar. */
class NtripReader {
  constructor() { this.buf = Buffer.alloc(0); this.head = null; this.need = 0; }
  /** → { status?, body:Buffer } ; status yalnız başlık tamamlanınca bir kez gelir. */
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    let status;
    if (!this.head) {
      const text = this.buf.toString('latin1', 0, Math.min(this.buf.length, 8192));
      const icy = /^ICY\s+(\d+)[^\r\n]*\r?\n(\r?\n)?/.exec(text);
      const at = text.indexOf('\r\n\r\n');
      const src = /^SOURCETABLE\s+(\d+)/.exec(text);
      let end; let line;
      if (icy) { end = icy[0].length; line = icy[0]; } else if (at >= 0) { end = at + 4; line = text.slice(0, at); } else return { body: Buffer.alloc(0) };
      const code = icy ? icy[1] : src ? src[1] : (/^HTTP\/\d(?:\.\d)?\s+(\d+)/.exec(line) || [])[1];
      this.head = { code: Number(code) || 0, table: !!src || /content-type:\s*gnss\/sourcetable/i.test(line), chunked: /transfer-encoding:\s*chunked/i.test(line), first: line.split(/\r?\n/)[0] };
      status = this.head; this.buf = this.buf.subarray(end);
    }
    if (!this.head.chunked) { const body = this.buf; this.buf = Buffer.alloc(0); return { status, body }; }
    const out = [];
    for (;;) {
      if (this.need > 0) { const n = Math.min(this.need, this.buf.length); out.push(this.buf.subarray(0, n)); this.buf = this.buf.subarray(n); this.need -= n; if (this.need) break; this.skip = true; }
      if (this.skip) { if (this.buf.length < 2) break; this.buf = this.buf.subarray(2); this.skip = false; }
      const i = this.buf.indexOf('\r\n'); if (i < 0) break;
      this.need = parseInt(this.buf.toString('latin1', 0, i), 16) || 0; this.buf = this.buf.subarray(i + 2);
      if (!this.need) { this.ended = true; break; }
    }
    return { status, body: Buffer.concat(out) };
  }
}

/** Kaynak tablosu STR satırları. */
function parseSourceTable(text) {
  return String(text).split(/\r?\n/).filter((l) => l.startsWith('STR;')).map((l) => {
    const f = l.split(';');
    return { mount: f[1] || '', place: f[2] || '', format: f[3] || '', details: f[4] || '', carrier: Number(f[5]) || 0, nav: f[6] || '', network: f[7] || '', country: f[8] || '', lat: Number(f[9]) || 0, lng: Number(f[10]) || 0, nmea: f[11] === '1', auth: f[15] || 'N', bitrate: Number(f[17]) || 0 };
  });
}

// ─── Septentrio / Unicore ─────────────────────────────────────────────────────
const SEPT_PORTS = 'USB1+USB2+COM1+COM2';
const SEPT_BAUDS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800];
const septentrio = {
  detect: 'gecm\n',
  portOf: (text) => { const m = /(COM\d+|USB\d+|IP\d+|BT\d+)\s*>/i.exec(text); return m ? m[1] : null; },
  com: (port, baud = 115200) => (/^(USB|IP|BT)\d+$/i.test(port) ? null : `setCOMSettings,${/COM/.test(port) ? port : 'COM1+COM2'},baud${baud},bits8,No,bit1,none\n`),
  base: (port) => ['setPVTMode,Static,All,Auto\n', `setDataInOut,${port || SEPT_PORTS},Auto,+RTCMv3\n`],
  fixed: (lat, lng, alt) => [`setStaticPosGeodetic,Geodetic1,${lat.toFixed(9)},${lng.toFixed(9)},${alt.toFixed(4)},WGS84\n`, 'setPVTMode,Static,,Geodetic1\n'],
  auto: () => ['setPVTMode,Static,,auto\n'],
  output: (port, level, signals) => { const n = { lite: 3, basic: 4, full: 7 }[level] || 4; const s = { G: 107, R: 108, E: 109, C: 112 }; return `setRTCMv3Output,${port || SEPT_PORTS},${['RTCM1006', 'RTCM1033', 'RTCM1230', ...Object.keys(s).filter((k) => signals.includes(k)).map((k) => `RTCM${s[k]}${n}`)].join('+')}\n`; },
  interval: (sec) => `setRTCMv3Interval,MSM3+MSM4+MSM7+RTCM1005|6+RTCM1033+RTCM1230,${sec.toFixed(1)}\n`,
};
const unicoreCommands = () => ['GPGGA COM3 1', 'mode base time 60 2 2.5', ...[1006, 1033, 1074, 1124, 1084, 1094].map((n) => `rtcm${n} com3 1`), 'saveconfig'].map((c) => `${c}\r\n`);

module.exports = { SbpReader, NmeaReader, crcX, nmeaSum, gga, parseUrl, ntripRequest, NtripReader, parseSourceTable, septentrio, SEPT_BAUDS, SEPT_PORTS, unicoreCommands };
