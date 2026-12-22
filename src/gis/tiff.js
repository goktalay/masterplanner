'use strict';

// GeoTIFF okuyucu (TIFF ve BigTIFF): dosyanın yalnız gereken blokları okunur, çok gigabaytlık ortofotolar da açılır.
//   const t = openTiff(yol, { decode }) ; t.levels[k] = { w, h, … } (0 = tam çözünürlük, sonrakiler gömülü küçük kopyalar)
//   t.block(level, bx, by) → { data: Uint8Array | Float32Array…, w, h, spp } ; t.geo = { a: [6 katsayı], proj }
// Sıkıştırma: yok, LZW, PackBits, Deflate, JPEG (decode(jpeg) → { rgba, w, h } ile). Örnek türleri: 1/2/4/8/16/32/64 bit tamsayı ve gerçek.
const fs = require('fs');
const zlib = require('zlib');
const P = require('./proj');

const fail = (code, detail) => Object.assign(new Error(code), { code, detail });
const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 };
const MAX_BLOCK = 512 * 1048576;

function lzw(src, size) {
  const out = Buffer.alloc(size); let n = 0; const pre = new Uint16Array(4097); const ch = new Uint8Array(4097); const len = new Uint16Array(4097); for (let i = 0; i < 256; i++) { ch[i] = i; len[i] = 1; }
  let bits = 9; let next = 258; let prev = -1; let acc = 0; let have = 0; let p = 0;
  const put = (c) => { let q = c; let k = n + len[c]; const e = k; while (k > n) { k--; if (k < size) out[k] = ch[q]; q = pre[q]; } n = e; return out[e - len[c]]; };
  while (n < size) {
    while (have < bits) { if (p >= src.length) return out; acc = ((acc << 8) | src[p++]) >>> 0 & 0xffffff; have += 8; }
    const code = (acc >>> (have - bits)) & ((1 << bits) - 1); have -= bits; acc &= (1 << have) - 1;
    if (code === 257) break; if (code === 256) { bits = 9; next = 258; prev = -1; continue; }
    if (prev < 0) { if (code > 255) throw fail('unreadable', 'LZW'); put(code); prev = code; continue; }
    const first = (c) => { while (len[c] > 1) c = pre[c]; return ch[c]; };
    if (code < next) { const f = first(code); if (next < 4096) { pre[next] = prev; ch[next] = f; len[next] = len[prev] + 1; next++; } put(code); } else { if (next >= 4096 || code > next) throw fail('unreadable', 'LZW'); pre[next] = prev; ch[next] = first(prev); len[next] = len[prev] + 1; next++; put(code); }
    prev = code; if (next >= (1 << bits) - 1 && bits < 12) bits++;
  }
  return out;
}
function packbits(src, size) { const out = Buffer.alloc(size); let n = 0; let p = 0; while (p < src.length && n < size) { const c = src.readInt8(p++); if (c >= 0) { src.copy(out, n, p, p + c + 1); p += c + 1; n += c + 1; } else if (c !== -128) { out.fill(src[p++], n, Math.min(size, n + 1 - c)); n += 1 - c; } } return out; }

// Tablolar ayrı duran JPEG karosunu tek dosyaya çevirir; Adobe işareti renk uzayını kesinleştirir (0: RGB, 1: YCbCr)
function joinJpeg(tables, b, ycc) {
  if (b[0] !== 0xff || b[1] !== 0xd8) throw fail('unreadable', 'JPEG'); const adobe = Buffer.from([0xff, 0xee, 0, 14, 0x41, 0x64, 0x6f, 0x62, 0x65, 0, 100, 0, 0, 0, 0, ycc ? 1 : 0]);
  return Buffer.concat([b.subarray(0, 2), adobe, ...(tables && tables.length > 4 ? [tables.subarray(2, tables.length - 2)] : []), b.subarray(2)]);
}

function openTiff(file, { decode } = {}) {
  const fd = fs.openSync(file, 'r'); const size = fs.fstatSync(fd).size; let closed = false;
  const read = (pos, n) => { if (!(pos >= 0) || n < 0 || pos + n > size) throw fail('unreadable', 'kısa dosya'); const b = Buffer.alloc(n); let o = 0; while (o < n) { const k = fs.readSync(fd, b, o, n - o, pos + o); if (!k) throw fail('unreadable'); o += k; } return b; };
  const close = () => { if (!closed) { closed = true; fs.closeSync(fd); } };
  try {
    const hd = read(0, 16); const le = hd.toString('latin1', 0, 2) === 'II'; if (!le && hd.toString('latin1', 0, 2) !== 'MM') throw fail('not_tiff');
    const u16 = (b, o) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o)); const u32 = (b, o) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o)); const u64 = (b, o) => Number(le ? b.readBigUInt64LE(o) : b.readBigUInt64BE(o));
    const big = u16(hd, 2) === 43; if (!big && u16(hd, 2) !== 42) throw fail('not_tiff'); const off = big ? u64 : u32; const ow = big ? 8 : 4;
    const f32 = (b, o) => (le ? b.readFloatLE(o) : b.readFloatBE(o)); const f64 = (b, o) => (le ? b.readDoubleLE(o) : b.readDoubleBE(o));
    const VAL = { 1: (b, o) => b[o], 2: (b, o) => b[o], 7: (b, o) => b[o], 6: (b, o) => b.readInt8(o), 3: u16, 4: u32, 13: u32, 8: (b, o) => (le ? b.readInt16LE(o) : b.readInt16BE(o)), 9: (b, o) => (le ? b.readInt32LE(o) : b.readInt32BE(o)), 5: (b, o) => u32(b, o) / u32(b, o + 4), 11: f32, 12: f64, 16: u64, 18: u64, 17: u64 };
    function ifd(at) {
      const n = big ? u64(read(at, 8), 0) : u16(read(at, 2), 0); if (n > 4096) throw fail('unreadable'); const es = big ? 20 : 12; const b = read(at + (big ? 8 : 2), n * es + ow); const tags = {};
      for (let i = 0; i < n; i++) { const o = i * es; const tag = u16(b, o); const type = u16(b, o + 2); const cnt = big ? u64(b, o + 4) : u32(b, o + 4); const sz = SIZE[type]; if (!sz || cnt * sz > 256 * 1048576) continue; const vo = o + (big ? 12 : 8);
        const get = () => (cnt * sz <= ow ? b.subarray(vo, vo + cnt * sz) : read(off(b, vo), cnt * sz)); let v;
        tags[tag] = () => { if (v === undefined) { const d = get(); if (type === 2) v = d.toString('latin1').replace(/\0+$/, ''); else if (type === 7 || type === 1) v = d; else { v = new Float64Array(cnt); for (let k = 0; k < cnt; k++) v[k] = VAL[type](d, k * sz); } } return v; }; }
      return { tags, next: off(b, n * es) };
    }
    const one = (t, k, d) => (t[k] ? t[k]()[0] : d);
    function level(t) {
      const w = one(t, 256); const h = one(t, 257); const spp = one(t, 277, 1); const bits = one(t, 258, 1); const fmt = one(t, 339, 1); if (!(w > 0 && h > 0) || w * h > 4e11) throw fail('unreadable');
      const tiled = !!t[322]; const comp = one(t, 259, 1); const planar = one(t, 284, 1); const bw = tiled ? one(t, 322) : w; let bh = tiled ? one(t, 323) : Math.min(h, one(t, 278, h));
      const L = { w, h, spp, bits, fmt, comp, planar, tiled, bw, pred: one(t, 317, 1), photo: one(t, 262, spp >= 3 ? 2 : 1), extra: t[338] ? [...t[338]()] : [], fill: one(t, 266, 1), offs: t[tiled ? 324 : 273], cnts: t[tiled ? 325 : 279], tables: t[347], palette: t[320], sub: one(t, 254, 0), nodata: t[42113] ? Number(t[42113]()) : null };
      if (!L.offs || ![1, 5, 7, 8, 32946, 32773].includes(comp)) throw fail('compression', String(comp)); if (![1, 2, 4, 8, 16, 32, 64].includes(bits) || (bits < 8 && spp > 1)) throw fail('compression', `${bits} bit`); if (comp === 7 && (bits !== 8 || planar === 2 || (spp !== 1 && spp !== 3))) throw fail('compression', 'JPEG');
      // Tek parça ve sıkıştırılmamış satır şeritleri: küçük sanal şeritlere bölünür, bütün dosya belleğe alınmaz
      L.rowBytes = Math.ceil((bw * (planar === 2 ? 1 : spp) * bits) / 8); L.srcH = bh; L.virtual = 0; if (!tiled && comp === 1 && bh > 64 && L.rowBytes * bh > 1048576) { L.virtual = 64; bh = 64; }
      L.bh = bh; L.nx = Math.ceil(w / bw); L.ny = Math.ceil(h / bh); if (L.rowBytes * bh * (planar === 2 ? spp : 1) > MAX_BLOCK) throw fail('too_large'); return L;
    }
    const levels = []; const masks = []; let first = null; let at = off(hd, big ? 8 : 4); const seen = new Set();
    while (at && !seen.has(at) && seen.size < 64) { seen.add(at); const d = ifd(at); at = d.next; if (!first) { first = d.tags; levels.push(level(first)); } else { try { const l = level(d.tags); if (l.sub & 4) masks.push(l); else if (l.sub & 1 && l.w < levels[levels.length - 1].w && l.spp === levels[0].spp) levels.push(l); } catch { /* küçük kopya okunamıyorsa kullanılmaz */ } } }
    if (!first) throw fail('not_tiff'); for (const l of levels) l.mask = masks.find((m) => m.w === l.w && m.h === l.h && m.spp === 1) || null;

    // Coğrafi konum: [x0, xs, xr, y0, yr, ys]  X = x0 + s*xs + r*xr, Y = y0 + s*yr + r*ys
    let a = null; const sc = first[33550] && first[33550](); const tp = first[33922] && first[33922](); const mt = first[34264] && first[34264]();
    if (mt && mt.length >= 16) a = [mt[3], mt[0], mt[1], mt[7], mt[4], mt[5]]; else if (sc && tp) a = [tp[3] - tp[0] * sc[0], sc[0], 0, tp[4] + tp[1] * sc[1], 0, -sc[1]];
    const keys = {}; if (first[34735]) { const d = first[34735](); const db = first[34736] ? first[34736]() : []; const as = first[34737] ? first[34737]() : ''; for (let i = 4; i + 3 < d.length && i < 4 + d[3] * 4; i += 4) keys[d[i]] = d[i + 1] === 0 ? d[i + 3] : d[i + 1] === 34736 ? db[d[i + 3]] : String(as).slice(d[i + 3], d[i + 3] + d[i + 2]).replace(/\|$/, ''); }
    let geo = null; if (a) { if (keys[1025] === 2) { a[0] -= (a[1] + a[2]) / 2; a[3] -= (a[4] + a[5]) / 2; } geo = { a, keys, proj: Object.keys(keys).length ? P.fromGeoKeys(keys) : null }; }

    function raw(L, i, rows, plane = 0) { // bir kaynak bloğun açılmış baytları
      const k = i + plane * Math.ceil(L.w / L.bw) * Math.ceil(L.h / L.srcH); const o = L.offs()[k]; const n = L.cnts ? L.cnts()[k] : L.rowBytes * rows; if (!o || !n) return null; const want = L.rowBytes * rows; const b = read(o, Math.min(n, size - o)); let d;
      if (L.comp === 1) d = b; else if (L.comp === 5) d = lzw(b, want); else if (L.comp === 32773) d = packbits(b, want); else { try { d = zlib.inflateSync(b, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: want + 65536 }); } catch (e) { throw fail('unreadable', e.message); } }
      if (d.length < want) d = Buffer.concat([d, Buffer.alloc(want - d.length)]); return d;
    }
    // Baytlar → örnekler (yer sırası dosyanınkinden makineninkine, öngörücü çözülür)
    function samples(L, d, w, rows, spp) {
      const n = w * rows * spp; const bps = L.bits / 8;
      if (L.bits < 8) { const o = new Uint8Array(n); const m = (1 << L.bits) - 1; for (let y = 0, k = 0; y < rows; y++) for (let x = 0; x < w; x++, k++) { const q = x * L.bits; o[k] = (d[y * L.rowBytes + (q >> 3)] >> (8 - L.bits - (q & 7))) & m; } return o; }
      let b = d.subarray(0, n * bps);
      if (L.pred === 3) { const out = Buffer.alloc(b.length); const rb = w * spp * bps; for (let y = 0; y < rows; y++) { const r = Buffer.from(b.subarray(y * rb, (y + 1) * rb)); for (let i = spp; i < rb; i++) r[i] = (r[i] + r[i - spp]) & 255; for (let i = 0; i < w * spp; i++) for (let k = 0; k < bps; k++) out[y * rb + i * bps + (bps - 1 - k)] = r[k * w * spp + i]; } b = out; } else { b = Buffer.from(b); if (!le && bps > 1) { if (bps === 2) b.swap16(); else if (bps === 4) b.swap32(); else b.swap64(); } }
      const A = L.fmt === 3 ? (bps === 4 ? Float32Array : bps === 8 ? Float64Array : null) : L.fmt === 2 ? { 1: Int8Array, 2: Int16Array, 4: Int32Array }[bps] : { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array }[bps]; if (!A) throw fail('compression', `${L.bits} bit`);
      const o = new A(b.buffer.slice(b.byteOffset, b.byteOffset + n * bps)); if (L.pred === 2) for (let y = 0; y < rows; y++) for (let i = y * w * spp + spp, e = (y + 1) * w * spp; i < e; i++) o[i] += o[i - spp]; return o;
    }
    function block(L, bx, by) {
      const w = L.bw; const h = L.tiled ? L.bh : Math.min(L.bh, L.h - by * L.bh); let src = by * Math.ceil(L.w / L.bw) + bx;
      if (L.virtual) { // sanal şerit: doğrudan satır aralığı (iki asıl şeride yayılabilir)
        const get = (pl) => { const parts = []; let y = by * L.bh; const e = y + h; while (y < e) { const s = Math.floor(y / L.srcH); const r = y - s * L.srcH; const k = Math.min(e - y, L.srcH - r); const o = L.offs()[s + pl * Math.ceil(L.h / L.srcH)]; parts.push(read(o + r * L.rowBytes, k * L.rowBytes)); y += k; } return Buffer.concat(parts); };
        if (L.planar === 2) return weave(L, w, h, get); return { data: samples({ ...L, pred: 1 }, get(0), w, h, L.spp), w, h, spp: L.spp };
      }
      if (L.comp === 7) { if (!decode) throw fail('compression', 'JPEG'); const o = L.offs()[src]; const n = L.cnts()[src]; if (!o || !n) return null; const j = decode(joinJpeg(L.tables && L.tables(), read(o, n), L.photo === 6)); if (!j) throw fail('unreadable', 'JPEG'); return { data: j.rgba, w: j.w, h: j.h, spp: 4, jpeg: true }; }
      if (L.planar === 2) { let any = false; const r = weave(L, w, h, (pl) => { const d = raw(L, src, h, pl); if (d) any = true; return d || Buffer.alloc(L.rowBytes * h); }); return any ? r : null; }
      const d = raw(L, src, h); return d ? { data: samples(L, d, w, h, L.spp), w, h, spp: L.spp } : null;
    }
    function weave(L, w, h, get) { let out = null; for (let p = 0; p < L.spp; p++) { const s = samples(L, get(p), w, h, 1); if (!out) out = new s.constructor(w * h * L.spp); for (let i = 0; i < s.length; i++) out[i * L.spp + p] = s[i]; } return { data: out, w, h, spp: L.spp }; }
    return { file, size, levels, geo, block, close };
  } catch (e) { close(); throw e; }
}
module.exports = { openTiff, lzw, packbits };
