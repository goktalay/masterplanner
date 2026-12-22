'use strict';

// Bayt → MAVLink çözümü, sensör kimliği (DEV_ID) çözümü, ileti/komut tanımları (birim ve ad bilgisiyle)
const mav = require('../mav/mavlink');
const META = require('../data/tl-mavmeta.json');

const big = (_k, v) => (typeof v === 'bigint' ? v.toString() : Buffer.isBuffer(v) ? [...v] : v);
const plain = (o) => JSON.parse(JSON.stringify(o, big));

// "0xFD 0x05", "fd0500…", "253, 5, 0" (temp.cs: a–f ya da 0x varsa onaltılık, yoksa onluk)
function parseBytes(text) {
  const s = String(text || '').trim(); if (!s) return null;
  const parts = s.split(/[\s,;:]+/).filter(Boolean);
  if (parts.length === 1) { const h = s.replace(/^0x/i, ''); return /^([0-9a-f]{2})+$/i.test(h) ? Buffer.from(h, 'hex') : null; }
  const hex = parts.some((p) => /^0x|[a-f]/i.test(p));
  const v = parts.map((p) => (hex ? (/^(0x)?[0-9a-f]{1,2}$/i.test(p) ? parseInt(p.replace(/^0x/i, ''), 16) : NaN) : /^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return v.every((x) => x >= 0 && x <= 255) ? Buffer.from(v) : null;
}
// Çerçeveleri sağlama hatasıyla birlikte listeler
function frames(buf) {
  const out = []; let i = 0;
  while (i < buf.length) {
    const v2 = buf[i] === 0xfd; if (!v2 && buf[i] !== 0xfe) { i++; continue; }
    const len = buf[i + 1]; const head = v2 ? 10 : 6; const signed = v2 && !!(buf[i + 2] & 1); const total = head + len + 2 + (signed ? 13 : 0);
    if (buf.length < i + head) { out.push({ offset: i, error: 'short' }); break; }
    const b = buf.subarray(i, i + total); const id = v2 ? b[7] | (b[8] << 8) | (b[9] << 16) : b[5]; const def = mav.MESSAGES_BY_ID[id];
    const r = { offset: i, version: v2 ? 2 : 1, len, seq: b[v2 ? 4 : 2], sysid: b[v2 ? 5 : 3], compid: b[v2 ? 6 : 4], msgid: id, name: def ? def.name : '', signed };
    if (b.length < total) { out.push({ ...r, error: 'short', missing: total - b.length }); break; }
    const given = b.readUInt16LE(head + len);
    if (!def) { r.error = 'unknown'; r.crc = given; } else {
      const body = Buffer.concat([b.subarray(1, head + len), Buffer.from([def.crcExtra])]); r.crc = given; r.expected = mav.crcX25(body, 0, body.length); r.crcExtra = def.crcExtra;
      if (r.crc !== r.expected) r.error = 'crc'; else { const m = new mav.MavParser().push(b)[0]; if (m && m.fields) r.fields = plain(m.fields); }
    }
    out.push(r); i += r.error === 'crc' ? 1 : total;
  }
  return out;
}

const T = {
  bus: ['UNKNOWN', 'I2C', 'SPI', 'UAVCAN', 'SITL', 'MSP', 'SERIAL'],
  compass: { 1: 'HMC5883_OLD', 7: 'HMC5883', 2: 'LSM303D', 4: 'AK8963', 5: 'BMM150', 6: 'LSM9DS1', 8: 'LIS3MDL', 9: 'AK09916', 10: 'IST8310', 11: 'ICM20948', 12: 'MMC3416', 13: 'QMC5883L', 14: 'MAG3110', 15: 'SITL', 16: 'IST8308', 17: 'RM3100', 18: 'RM3100_2', 19: 'MMC5983', 20: 'AK09918', 21: 'AK09915', 22: 'QMC5883P', 23: 'BMM350', 24: 'IIS2MDC', 25: 'LIS2MDL', 26: 'AF9838', 27: 'AK09940A' },
  imu: { 9: 'BMI160', 16: 'L3G4200D', 17: 'ACC_LSM303D', 18: 'ACC_BMA180', 19: 'ACC_MPU6000', 22: 'ACC_MPU9250', 23: 'ACC_IIS328DQ', 24: 'ACC_LSM9DS1', 33: 'GYR_MPU6000', 34: 'GYR_L3GD20', 36: 'GYR_MPU9250', 37: 'GYR_I3G4250D', 38: 'GYR_LSM9DS1', 39: 'ICM20789', 40: 'ICM20689', 41: 'BMI055', 42: 'SITL', 43: 'BMI088', 44: 'ICM20948', 45: 'ICM20648', 46: 'ICM20649', 47: 'ICM20602', 48: 'ICM20601', 49: 'ADIS1647X', 50: 'SERIAL', 51: 'ICM40609', 52: 'ICM42688', 53: 'ICM42605', 54: 'ICM40605', 55: 'IIM42652', 56: 'BMI270', 57: 'BMI085', 58: 'ICM42670', 59: 'ICM45686', 60: 'SCHA63T', 61: 'IIM42653', 62: 'LSM6DSV16X', 63: 'ASM330', 64: 'ADIS16607', 65: 'ZEROONE_FPGA_SCH16T', 66: 'LSM6DSV32X', 67: 'LSM6DSK320X', 68: 'ICM56686' },
  baro: { 1: 'SITL', 2: 'BMP085', 3: 'BMP280', 4: 'BMP388', 5: 'DPS280', 6: 'DPS310', 7: 'FBM320', 8: 'ICM20789', 9: 'KELLERLD', 10: 'LPS2XH', 11: 'MS5611', 12: 'SPL06', 13: 'DRONECAN', 14: 'MSP', 15: 'ICP101XX', 16: 'ICP201XX', 17: 'MS5607', 18: 'MS5837_30BA', 19: 'MS5637', 20: 'BMP390', 21: 'BMP581', 22: 'SPA06', 23: 'AUAV', 24: 'MS5837_02BA' },
  airspeed: { 1: 'SITL', 2: 'MS4525', 3: 'MS5525', 4: 'DLVR', 5: 'MSP', 6: 'SDP3X', 7: 'DRONECAN', 8: 'ANALOG', 9: 'NMEA', 10: 'ASP5033', 11: 'AUAV', 12: 'SCRIPTING' },
};
function devid(value, param = '') {
  const id = Number(value) >>> 0; const dt = (id >>> 16) & 0xff; const pick = /COMPASS/.test(param) ? ['compass'] : /BARO/.test(param) ? ['baro'] : /ASP|ARSPD/.test(param) ? ['airspeed'] : /INS|IMU/.test(param) ? ['imu'] : ['compass', 'imu', 'baro', 'airspeed'];
  return { id, param, bus: T.bus[id & 7] || String(id & 7), busNo: (id >>> 3) & 0x1f, address: (id >>> 8) & 0xff, devtype: dt, names: pick.map((k) => [k, T[k][dt]]).filter((x) => x[1]) };
}
// Metindeki bütün kimlikler ("COMPASS_DEV_ID 97539" satırları)
function devids(text) { const out = []; for (const l of String(text || '').split(/\r?\n/)) { const name = (/[A-Z][A-Z0-9_]{3,}/.exec(l) || [''])[0]; for (const m of l.replace(name, ' ').matchAll(/(?<![\w.])\d+(?![\w.])/g)) { const n = Number(m[0]); if (n > 0 && n <= 0xffffffff) out.push(devid(n, name)); } } return out; }

let defs = null;
function definitions() {
  if (!defs) defs = {
    messages: Object.values(mav.MESSAGES).map((m) => ({ id: m.id, name: m.name, fields: m.fields.map((f) => { const x = (META.m[m.name] || {})[f.name] || []; return [f.name, f.type, f.length, x[0] || '', x[1] || '', f.extension ? 1 : 0]; }) })).sort((a, b) => a.name.localeCompare(b.name)),
    commands: Object.values(mav.COMMANDS).map((c) => ({ id: c.id, name: c.name, params: c.params, meta: META.c[c.id] || [] })).sort((a, b) => a.name.localeCompare(b.name)),
    enums: mav.ENUMS,
  };
  return defs;
}
module.exports = { parseBytes, frames, devid, devids, definitions, plain, META };
