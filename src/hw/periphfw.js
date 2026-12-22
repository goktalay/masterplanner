'use strict';
// CAN düğümü yazılımları: çevrimiçi arama (CubePilot, ArduPilot AP_Periph) ve .bin/.apj/.zip çözümü.
const zlib = require('zlib');
const bad = (d) => Object.assign(new Error(d), { code: 'hw_fw_file' });

const MANIFEST = 'https://firmware.ardupilot.org/manifest.json.gz';
/** CubePilot adresi: '…/UAVCAN/[beta/]<ad>/<donanım 0.0##>/firmware.bin' (DroneCAN.LookForUpdate) */
function cubepilotUrl(name, hwMajor, hwMinor, beta) {
  if (!/^com\.(hex|cubepilot)\.[\w.-]+$/.test(name)) return null;
  const v = Number(`${hwMajor}.${hwMinor}`);
  const text = v.toFixed(3).replace(/0{1,2}$/, '');
  return `https://firmware.cubepilot.org/UAVCAN/${beta ? 'beta/' : ''}${name}/${text}/firmware.bin`;
}
/** ArduPilot listesinden düğüm adına uyan yazılım. */
function periphEntry(manifest, name, beta) {
  const list = ((manifest && manifest.firmware) || []).filter((f) => f.vehicletype === 'AP_Periph' && f['mav-type'] === 'CAN_PERIPHERAL' && f['mav-firmware-version-type'] === (beta ? 'BETA' : 'OFFICIAL')
    && (f.format === 'bin' || f.format === 'zip') && f.platform && String(name).endsWith(f.platform));
  list.sort((a, b) => b.platform.length - a.platform.length || (a.format === 'bin' ? -1 : 1));
  return list[0] || null;
}
/** Zip içindeki ilk .bin (saklanmış ya da deflate). */
function unzipBin(b) {
  let e = b.length - 22; while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw bad('zip');
  let p = b.readUInt32LE(e + 16);
  for (let n = b.readUInt16LE(e + 10); n > 0; n--) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) break;
    const method = b.readUInt16LE(p + 10); const size = b.readUInt32LE(p + 20); const nl = b.readUInt16LE(p + 28); const at = b.readUInt32LE(p + 42);
    if (/\.bin$/i.test(b.toString('utf8', p + 46, p + 46 + nl))) {
      const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28); const raw = b.subarray(start, start + size);
      return method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw, { maxOutputLength: 32 << 20 });
    }
    p += 46 + nl + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
  }
  throw bad('zip: .bin yok');
}
/** Dosya adına göre ham görüntü. */
function firmwareImage(name, data) {
  if (/\.zip$/i.test(name)) return unzipBin(data);
  if (/\.apj$/i.test(name)) { try { return zlib.inflateSync(Buffer.from(JSON.parse(data.toString('utf8')).image, 'base64'), { maxOutputLength: 32 << 20 }); } catch (e) { throw bad(e.message); } }
  if (!data.length) throw bad('boş');
  return data;
}
module.exports = { cubepilotUrl, periphEntry, unzipBin, firmwareImage, MANIFEST };
