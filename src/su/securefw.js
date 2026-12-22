'use strict';

// ArduPilot güvenli önyükleme dosyaları ve SECURE_COMMAND yükleri (Electron'suz).
// Kaynak: Tools/scripts/signing/make_secure_fw.py, make_secure_bl.py, libraries/AP_CheckFirmware
const crypto = require('crypto');
const zlib = require('zlib');
const { sign } = require('./eddsa');

const BL_MARK = Buffer.from('4ecf4ea5a6b6f729', 'hex'); // önyükleyicideki açık anahtar tablosu
const FW_MARK = Buffer.from('41a3e5f265699207', 'hex'); // yazılımdaki imzalı uygulama tanımı
const DESC_LEN = 92;
const SIG_VERSION = 30437n;
const SIG_VERSION_EXTF = 30438n;
const MAX_KEYS = 10;
const AP_KEYS = ['WJbbpbjOz/yMB3JxnvqyTUInCQdZcStkA0qhn2ldhPI=', 'X8jdVqxIIUmCuMSi8IhTZ40VkXW0gbRczzMtdSghqCI=', 'snNHkX96F9A+/ISppHZrc1jjPo3jMNN+g2PToKhWSgA='];
const fail = (code) => Object.assign(new Error(code), { code });

const encodeKey = (type, key) => `${type}_KEYV1:${key.toString('base64')}`;
// .dat metni → { type: 'PRIVATE'|'PUBLIC', key }
function decodeKey(text) {
  const m = /^\s*(PRIVATE|PUBLIC)_KEYV1:([A-Za-z0-9+/=]+)\s*$/.exec(String(text));
  const key = m && Buffer.from(m[2], 'base64');
  if (!key || key.length !== 32) throw fail('su_bad_key');
  return { type: m[1], key };
}

// Önyükleyiciye açık anahtarları yazar (önce ArduPilot'unkiler istenirse, sonra verilenler)
function signBootloader(bin, keys) {
  const at = bin.indexOf(BL_MARK);
  if (at < 0) throw fail('su_no_bl_mark');
  if (keys.length > MAX_KEYS) throw fail('su_too_many');
  const out = Buffer.from(bin);
  if (at + 8 + MAX_KEYS * 32 > out.length) throw fail('su_no_bl_mark');
  out.fill(0, at + 8, at + 8 + MAX_KEYS * 32);
  keys.forEach((k, i) => k.copy(out, at + 8 + i * 32));
  return out;
}

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
// ArduPilot crc32_small: başlangıç 0, sonda ters çevirme yok
function crc32Small(buf) { let c = 0; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return c >>> 0; }

const sigBlock = (sig, version) => { const b = Buffer.alloc(12); b.writeUInt32LE(sig.length + 8, 0); b.writeBigUInt64LE(version, 4); return Buffer.concat([b, sig]); };

// apj metni + 32 baytlık özel anahtar → imzalı apj metni
function signApj(text, seed) {
  let d;
  try { d = JSON.parse(text); } catch { throw fail('su_bad_apj'); }
  if (!d || typeof d.image !== 'string') throw fail('su_bad_apj');
  let img; let extf;
  try { img = zlib.inflateSync(Buffer.from(d.image, 'base64')); extf = d.extf_image ? zlib.inflateSync(Buffer.from(d.extf_image, 'base64')) : Buffer.alloc(0); } catch { throw fail('su_bad_apj'); }
  const mark = img.indexOf(FW_MARK);
  if (mark < 0 || mark + 8 + DESC_LEN + 12 > img.length) throw fail('su_no_fw_mark');
  const at = mark + 8;
  const size = img.readUInt32LE(at + 8);
  if (size < at + DESC_LEN + 12 || size > img.length) throw fail('su_no_fw_mark');
  img = Buffer.from(img.subarray(0, size));
  img.writeUInt32LE(extf.length, at + DESC_LEN + 4);
  const a = img.subarray(0, at); const b = img.subarray(at + DESC_LEN);
  img.writeUInt32LE(crc32Small(a), at);
  img.writeUInt32LE(crc32Small(b), at + 4);
  sigBlock(sign(seed, Buffer.concat([a, b])), SIG_VERSION).copy(img, at + 16);
  if (extf.length) {
    const lens = Buffer.alloc(12); lens.writeUInt32LE(a.length, 0); lens.writeUInt32LE(b.length, 4); lens.writeUInt32LE(extf.length, 8);
    img = Buffer.concat([img, sigBlock(sign(seed, Buffer.concat([Buffer.from('ArduPilotFwSig2'), lens, a, b, extf])), SIG_VERSION_EXTF)]);
  }
  d.image = zlib.deflateSync(img, { level: 9 }).toString('base64');
  if (Number.isFinite(d.flash_total)) d.flash_free = d.flash_total - img.length;
  d.image_size = img.length;
  d.extf_image_size = extf.length;
  d.signed_firmware = true;
  d.sha = crypto.createHash('sha512').update(img).digest('base64');
  return JSON.stringify(d, null, 4);
}

// ---- MAVLink SECURE_COMMAND ----
const OP = { GET_SESSION_KEY: 0, REMOVE_PUBLIC_KEYS: 2, GET_PUBLIC_KEYS: 3, SET_PUBLIC_KEYS: 4 };
const KEYS_PER_MSG = 6;
// → ileti alanları. seed verilirse imzalanır: seq + op + veri + (oturum anahtarı; anahtar isteğinin kendisi hariç)
function secureCommand({ sequence, operation, data = Buffer.alloc(0), session = null, seed = null }) {
  const head = Buffer.alloc(8); head.writeUInt32LE(sequence >>> 0, 0); head.writeUInt32LE(operation, 4);
  const parts = [head, data];
  if (operation !== OP.GET_SESSION_KEY && session) parts.push(session);
  const sig = seed ? sign(seed, Buffer.concat(parts)) : Buffer.alloc(0);
  if (data.length + sig.length > 220) throw fail('su_too_many');
  const body = Buffer.alloc(220);
  data.copy(body); sig.copy(body, data.length);
  return { sequence: sequence >>> 0, operation, data_length: data.length, sig_length: sig.length, data: [...body] };
}
// GET_PUBLIC_KEYS yanıtı → { index, keys }
function parseKeys(bytes) {
  const keys = [];
  for (let p = 1; p + 32 <= bytes.length; p += 32) keys.push(Buffer.from(bytes.slice(p, p + 32)));
  return { index: bytes[0], keys };
}

module.exports = { BL_MARK, FW_MARK, DESC_LEN, AP_KEYS, MAX_KEYS, KEYS_PER_MSG, OP, encodeKey, decodeKey, signBootloader, signApj, crc32Small, secureCommand, parseKeys };
