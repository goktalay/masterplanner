'use strict';

// .bin dosyasını kayıt kayıt, ham baytlarıyla dolaşır (çözmeden): fn(tür, tampon, konum, boy, biçim | null, dosyadaki konum)
// FMT kaydında biçim = { type, name, len, format, columns }. Tanımsız baytlar atlanır ve sayılır.
const fs = require('fs');

const str = (b, o, n) => { let e = o; while (e < o + n && b[e]) e++; return b.toString('latin1', o, e); };
async function eachRecord(file, fn, { onProgress } = {}) {
  const size = (await fs.promises.stat(file)).size; const lens = new Uint16Array(256); lens[128] = 89; let rest = null; let base = 0; let garbage = 0; let count = 0;
  for await (const c of fs.createReadStream(file, { highWaterMark: 4 * 1048576 })) {
    const b = rest && rest.length ? Buffer.concat([rest, c]) : c; const n = b.length; let p = 0;
    while (p + 3 <= n) {
      if (b[p] !== 0xa3 || b[p + 1] !== 0x95 || !lens[b[p + 2]]) { garbage++; p++; continue; } const type = b[p + 2]; const len = lens[type]; if (p + len > n) break; let def = null;
      if (type === 128) { def = { type: b[p + 3], len: b[p + 4], name: str(b, p + 5, 4), format: str(b, p + 9, 16), columns: str(b, p + 25, 64).split(',').map((s) => s.trim()) }; if (def.type !== 128 && def.len >= 3) lens[def.type] = def.len; }
      fn(type, b, p, len, def, base + p); count++; p += len;
    }
    rest = Buffer.from(b.subarray(p)); base += p; if (onProgress) onProgress((base + rest.length) / size);
  }
  return { garbage: garbage + (rest ? rest.length : 0), count, size };
}
module.exports = { eachRecord };
