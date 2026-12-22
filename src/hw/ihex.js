'use strict';
// Intel HEX okuyucu (Radio/IHex.cs karşılığı): bitişik blokları birleştirir, 64 KB üstü için bank bildirir.
const bad = (d) => Object.assign(new Error(d), { code: 'hw_fw_file' });

function parseIhex(text) {
  const blocks = []; // [{ addr, data }]
  let upper = 0; let banked = false; let ended = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || ended) continue;
    if (line[0] !== ':' || line.length < 11 || line.length % 2 === 0 || !/^[0-9a-f]+$/i.test(line.slice(1))) throw bad('satır biçimi');
    const b = Buffer.from(line.slice(1), 'hex');
    if (b.reduce((s, x) => (s + x) & 0xFF, 0) !== 0) throw bad('sağlama toplamı');
    const len = b[0]; const type = b[3];
    if (b.length !== len + 5) throw bad('uzunluk');
    if (type === 0) {
      const addr = upper * 65536 + b.readUInt16BE(1);
      const data = b.subarray(4, 4 + len);
      const prev = blocks[blocks.length - 1];
      if (prev && prev.addr + prev.data.length === addr) prev.data = Buffer.concat([prev.data, data]);
      else blocks.push({ addr, data: Buffer.from(data) });
    } else if (type === 4) { upper = b.readUInt16BE(4); if (upper) banked = true; } else if (type === 1) ended = true;
  }
  if (!blocks.length) throw bad('veri yok');
  blocks.sort((a, b) => a.addr - b.addr);
  const merged = [];
  for (const x of blocks) {
    const p = merged[merged.length - 1];
    if (p && p.addr + p.data.length === x.addr) p.data = Buffer.concat([p.data, x.data]); else merged.push(x);
  }
  return { blocks: merged, banked, size: merged.reduce((s, x) => s + x.data.length, 0) };
}
module.exports = { parseIhex };
