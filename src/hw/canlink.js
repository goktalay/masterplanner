'use strict';
// CAN çoklu yayın (mcast) paketi: ArduPilot SITL/AP_Periph ve Mission Planner StartmcastCAN ile aynı biçim.
const { crc16 } = require('./dronecan');

const MAGIC = 0x2934;
const PORT = 57732;
const group = (bus) => `239.65.82.${bus}`;

function packMcast({ id, data, fd }) {
  const b = Buffer.alloc(10 + data.length);
  b.writeUInt16LE(MAGIC, 0);
  b.writeUInt16LE(fd ? 1 : 0, 4);
  b.writeUInt32LE(((id & 0x1FFFFFFF) + 0x80000000) >>> 0, 6);
  Buffer.from(data).copy(b, 10);
  b.writeUInt16LE(crc16(b.subarray(4)), 2);
  return b;
}
function parseMcast(b) {
  if (b.length < 11 || b.length > 74 || b.readUInt16LE(0) !== MAGIC || crc16(b.subarray(4)) !== b.readUInt16LE(2)) return null;
  const id = b.readUInt32LE(6);
  if (!(id & 0x80000000)) return null;
  return { id: id & 0x1FFFFFFF, data: Buffer.from(b.subarray(10)), fd: !!(b.readUInt16LE(4) & 1), ext: true };
}
module.exports = { packMcast, parseMcast, group, PORT };
