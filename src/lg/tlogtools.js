'use strict';

// Telemetri kaydını kesme: [from, to] saniye aralığındaki ham kayıtlar yeni .tlog dosyasına aynen kopyalanır.
const fs = require('fs');
const { eachFrame } = require('./tlog');

async function cut(file, out, { from, to, keepParams = true, onProgress } = {}) {
  if (!(to > from)) throw Object.assign(new Error('aralık'), { code: 'bad_range' });
  if (fs.realpathSync(file) === (fs.existsSync(out) ? fs.realpathSync(out) : out)) throw Object.assign(new Error('aynı dosya'), { code: 'same_file' });
  const parts = []; let t0 = null; let n = 0; let bytes = 0; let w = null; const pend = []; let pb = 0; const fd = fs.openSync(out, 'w');
  const flush = () => { if (pb) { fs.writeSync(fd, Buffer.concat(pend)); pend.length = 0; pb = 0; } }; const put = (b) => { pend.push(Buffer.from(b)); pb += b.length; n++; bytes += b.length; if (pb > 1048576) flush(); };
  try {
    await eachFrame(file, (t, b, s, e, def) => {
      if (t0 === null) t0 = t; const x = (t - t0) / 1000; const rec = b.subarray(s - 8, e);
      // Aralıktan önceki son parametre değerleri korunur (kesilen kayıtta da parametre okunabilsin); zamanları aralık başına alınır
      if (x < from) { if (keepParams && def && def.name === 'PARAM_VALUE') parts.push(Buffer.from(rec)); return; } if (x > to) return;
      if (!w) { w = true; const us = BigInt(Math.round(t * 1000)); for (const p of parts) { p.writeBigUInt64BE(us, 0); put(p); } } put(rec);
    }, { onProgress });
    flush();
  } finally { fs.closeSync(fd); }
  if (!w) { fs.rmSync(out, { force: true }); throw Object.assign(new Error('aralıkta ileti yok'), { code: 'bad_range' }); }
  return { path: out, count: n, bytes };
}
module.exports = { cut };
