'use strict';

// Yazılım dosyaları: .apj / .px4 (JSON + zlib + base64) ve Intel HEX. Kaynak: Mission Planner ExtLibs/px4uploader/Firmware.cs,
// Utilities/Firmware.cs (readIntelHEXv2) ve ExtLibs/Utilities/apj_tool.cs.
//   parseApj(metin | Buffer) → { boardId, boardRevision, image: Buffer, imageSize, extf: Buffer, extfSize, version, gitHash, summary, description, usbId, buildTime, flashTotal, json }

const zlib = require('zlib');

const fail = (code, detail) => Object.assign(new Error(detail || code), { code });

const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; }
// Bootloader'ın CRC32'si: başlangıç 0, sonda tersleme yok
function crc32(buf, state = 0) { let s = state >>> 0; for (let i = 0; i < buf.length; i++) s = CRC[(s ^ buf[i]) & 0xff] ^ (s >>> 8); return s >>> 0; }
// Görüntünün, flash'ın sonuna kadar 0xFF ile doldurulmuş CRC'si
function crcPadded(buf, size) { let s = crc32(buf); for (let i = buf.length; i < size; i++) s = CRC[(s ^ 0xff) & 0xff] ^ (s >>> 8); return s >>> 0; }

const MAX_IMAGE = 64 * 1048576;
function unpack(b64, size, what) {
  let raw;
  try { raw = zlib.inflateSync(Buffer.from(String(b64 || ''), 'base64'), { maxOutputLength: MAX_IMAGE }); } catch (e) { throw fail('bad_file', `${what}: ${e.message}`); }
  if (raw.length !== size) throw fail('bad_file', `${what}: ${raw.length} ≠ ${size}`);
  const pad = (4 - (raw.length % 4)) % 4; // bootloader 4'ün katlarıyla yazar
  return pad ? Buffer.concat([raw, Buffer.alloc(pad, 0xff)]) : raw;
}

function parseApj(input) {
  let j;
  try { j = JSON.parse(String(input).replace(/^\ufeff/, '')); } catch { throw fail('bad_file', 'JSON'); }
  if (!j || typeof j !== 'object' || !Number.isInteger(j.board_id)) throw fail('bad_file', 'board_id');
  const imageSize = Number(j.image_size) || 0; const extfSize = Number(j.extf_image_size) || 0;
  if (imageSize <= 0 && extfSize <= 0) throw fail('bad_file', 'image_size');
  return {
    boardId: j.board_id, boardRevision: Number(j.board_revision) || 0,
    image: imageSize > 0 ? unpack(j.image, imageSize, 'image') : Buffer.alloc(0), imageSize,
    extf: extfSize > 0 ? unpack(j.extf_image, extfSize, 'extf_image') : Buffer.alloc(0), extfSize,
    version: String(j.version || ''), gitHash: String(j.git_identity || j.ardupilot_git_hash || ''), summary: String(j.summary || ''), description: String(j.description || ''),
    usbId: String(j.USBID || ''), buildTime: Number(j.build_time) || 0, flashTotal: Number(j.flash_total) || 0, json: j,
  };
}

// Öntanımlı parametreleri .apj içine göm (Mission Planner "Sign/APJ" aracı, ArduPilot apj_tool.py)
const PARM_MAGIC = Buffer.concat([Buffer.from('PARMDEF\0', 'latin1'), Buffer.from([0x55, 0x37, 0xf4, 0xa0, 0x38, 0x5d, 0x48, 0x5b])]);
function embedParams(input, paramText) {
  const fw = parseApj(input);
  const text = String(paramText).replace(/^\ufeff/, '').replace(/\r/g, '');
  if (/[^\x00-\x7f]/.test(text)) throw fail('bad_params');
  const lines = text.split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
  if (!lines.length || lines.some((l) => !/^@?[A-Za-z][A-Za-z0-9_]*[\s,=]+-?[\d.]+([eE][-+]?\d+)?(\s*@READONLY)?$/.test(l))) throw fail('bad_params', lines.find((l) => !/^@?[A-Za-z]\w*[\s,=]+-?[\d.]/.test(l)));
  const img = Buffer.from(fw.image.subarray(0, fw.imageSize));
  const at = img.indexOf(PARM_MAGIC);
  if (at < 0) throw fail('no_param_area');
  const o = at + PARM_MAGIC.length;
  const max = img.readUInt16LE(o);
  if (text.length > max) throw fail('params_too_long', `${text.length} > ${max}`);
  img.fill(0, o + 4, o + 4 + max);
  img.writeUInt16LE(text.length, o + 2);
  img.write(text, o + 4, 'latin1');
  return JSON.stringify({ ...fw.json, image: zlib.deflateSync(img, { level: 9 }).toString('base64'), image_size: img.length }, null, 4);
}

// Intel HEX → 0 adresinden başlayan bitişik görüntü (APM 2.x yazılımları)
function parseHex(text) {
  const flash = Buffer.alloc(1048576, 0xff);
  let base = 0; let total = 0; let end = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith(':')) continue;
    const b = Buffer.from(line.slice(1), 'hex');
    if (b.length < 5 || b.length !== (line.length - 1) / 2 || b.length !== b[0] + 5) throw fail('bad_file', line.slice(0, 20));
    if (b.reduce((a, x) => (a + x) & 0xff, 0) !== 0) throw fail('bad_file', 'checksum');
    const addr = b.readUInt16BE(1); const type = b[3]; const data = b.subarray(4, 4 + b[0]);
    if (type === 0) { const a = base + addr; if (a + data.length > flash.length) throw fail('too_large'); data.copy(flash, a); total = Math.max(total, a + data.length); } else if (type === 1) { end = true; break; } else if (type === 2) base = data.readUInt16BE(0) << 4; else if (type === 4) base = data.readUInt16BE(0) * 65536;
  }
  if (!end || !total) throw fail('bad_file', 'EOF');
  return flash.subarray(0, total);
}

module.exports = { parseApj, embedParams, parseHex, crc32, crcPadded, PARM_MAGIC };
