'use strict';
// CubeID yazılımı (MP: ConfigCubeID): MAVLink üzerinden bileşen 236'ya CUBEPILOT_FIRMWARE_UPDATE_*.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { sleep, err } = require('../hw/port');

const URL = 'https://firmware.cubepilot.org/UAVCAN/com.cubepilot.cubeid/1.0/serial_fw_update.bin';
const COMP = 236; const CHUNK = 252;
let table = null;
function crc32(b) { if (zlib.crc32) return zlib.crc32(b) >>> 0; if (!table) table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }); let c = 0xFFFFFFFF; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

function create(ctx, { quietMs = 30000 } = {}) {
  let cancel = false; let busy = false;
  return {
    methods: {
      cancel: () => { cancel = true; return { ok: true }; },
      async flash(source) {
        if (busy) return { ok: false, error: 'busy' };
        const v = ctx.vehicle(); if (!v) return { ok: false, error: 'not_connected' };
        busy = true; cancel = false;
        let onMsg;
        try {
          let image; let name;
          if (source === 'file') { const f = await ctx.openFile({ filters: [{ name: 'BIN', extensions: ['bin'] }] }); if (!f) return { ok: false, error: 'user' }; image = await fs.promises.readFile(f); name = path.basename(f); } else {
            ctx.emit('progress', { stage: 'download', ratio: 0 });
            let r; try { r = await ctx.fetch(URL); } catch (e) { throw err('hw_download', e.message); }
            if (!r.ok) throw err('hw_download', `HTTP ${r.status} · ${URL}`);
            image = Buffer.from(await r.arrayBuffer()); name = 'serial_fw_update.bin';
          }
          if (!image.length) throw err('hw_fw_file');
          const crc = crc32(image); let offset = -1; let last = Date.now();
          onMsg = (m) => {
            if (m.name !== 'CUBEPILOT_FIRMWARE_UPDATE_RESP') return;
            offset = m.fields.offset; last = Date.now();
            if (offset < image.length) { const data = Buffer.alloc(253); image.copy(data, 0, offset, Math.min(image.length, offset + CHUNK)); v.send('ENCAPSULATED_DATA', { seqnr: Math.floor(offset / CHUNK), data }); }
            ctx.emit('progress', { stage: 'write', ratio: Math.min(1, offset / image.length) });
          };
          ctx.session.on('message', onMsg);
          let startAt = 0;
          while (offset < image.length) {
            if (cancel) throw err('user');
            if (!ctx.vehicle()) throw err('link_closed');
            if (Date.now() - last > quietMs) throw err('hw_cubeid');
            if (Date.now() - Math.max(startAt, offset >= 0 ? last : 0) >= 1000) { startAt = Date.now(); v.send('CUBEPILOT_FIRMWARE_UPDATE_START', { target_system: v.sysid, target_component: COMP, size: image.length, crc }); ctx.emit('progress', { stage: offset < 0 ? 'wait' : 'write', ratio: Math.max(0, offset) / image.length }); }
            await sleep(100);
          }
          return { ok: true, name, size: image.length };
        } finally { busy = false; if (onMsg) ctx.session.off('message', onMsg); }
      },
    },
    dispose() { cancel = true; },
  };
}
module.exports = { name: 'hwcubeid', create, crc32 };
