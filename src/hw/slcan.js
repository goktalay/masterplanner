'use strict';
// SLCAN metin çerçeveleri (DroneCAN.ReadMessageSLCAN / PackageMessageSLCAN).
const { dlcToLen, lenToDlc } = require('./dronecan');

const hex = (n, w) => n.toString(16).toUpperCase().padStart(w, '0');

function format({ id, data, fd }) {
  const dlc = lenToDlc(data.length);
  const len = dlcToLen(dlc);
  const body = data.length === len ? data : Buffer.concat([data, Buffer.alloc(len - data.length)]);
  return `${fd ? 'B' : 'T'}${hex((id & 0x1FFFFFFF) >>> 0, 8)}${dlc.toString(16).toUpperCase()}${Buffer.from(body).toString('hex').toUpperCase()}\r`;
}

/** Tek satır → { id, data, fd, ext } ya da null. */
function parse(line) {
  const s = line.replace(/[\x07\r\n]/g, '');
  const m = /^([TtDdBb])/.exec(s);
  if (!m) return null;
  const ext = m[1] === m[1].toUpperCase();
  const fd = m[1] !== 'T' && m[1] !== 't';
  const n = ext ? 8 : 3;
  const idText = s.slice(1, 1 + n);
  if (!/^[0-9a-f]+$/i.test(idText) || idText.length !== n) {
    const again = s.indexOf('T', 1); // bozulan satırın içinde yeni çerçeve başlamış olabilir
    return again > 0 ? parse(s.slice(again)) : null;
  }
  const dlc = parseInt(s[1 + n], 16);
  if (Number.isNaN(dlc)) return null;
  const len = dlcToLen(dlc);
  const body = s.slice(2 + n, 2 + n + len * 2);
  if (!len || body.length !== len * 2 || !/^[0-9a-f]+$/i.test(body)) return null;
  return { id: parseInt(idText, 16), data: Buffer.from(body, 'hex'), fd, ext };
}

/** Bayt akışını satırlara ayırır. */
class LineReader {
  constructor(onLine) { this.buf = ''; this.onLine = onLine; }
  feed(chunk) {
    this.buf += Buffer.from(chunk).toString('latin1');
    let i;
    while ((i = this.buf.search(/[\r\x07]/)) >= 0) { const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); if (line) this.onLine(line); }
    if (this.buf.length > 4096) this.buf = this.buf.slice(-256);
  }
}

/** Açılış dizisi: kapat, hız (S8 = 1 Mbit), aç. */
const openSequence = (speed = 8) => ['\r\r\r', 'C\r', `S${speed}\r`, 'O\r'];
const closeSequence = () => 'C\r';

module.exports = { format, parse, LineReader, openSequence, closeSequence };
