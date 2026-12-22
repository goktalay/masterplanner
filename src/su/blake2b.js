'use strict';

// BLAKE2b-512 (RFC 7693). Electron'un şifreleme kitaplığında (BoringSSL) 'blake2b512' olmadığı için burada; 32 bitlik yarımlarla, büyük dosyalarda da hızlı.
const IV = new Uint32Array([0xf3bcc908, 0x6a09e667, 0x84caa73b, 0xbb67ae85, 0xfe94f82b, 0x3c6ef372, 0x5f1d36f1, 0xa54ff53a, 0xade682d1, 0x510e527f, 0x2b3e6c1f, 0x9b05688c, 0xfb41bd6b, 0x1f83d9ab, 0x137e2179, 0x5be0cd19]);
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
SIGMA.push(SIGMA[0], SIGMA[1]);

const v = new Uint32Array(32);
const m = new Uint32Array(32);

function g(a, b, c, d, x, y) {
  let lo; let hi; let t0; let t1;
  // a += b + x
  lo = v[a] + v[b]; hi = v[a + 1] + v[b + 1] + (lo > 0xffffffff ? 1 : 0); lo >>>= 0;
  lo += m[x]; hi += m[x + 1] + (lo > 0xffffffff ? 1 : 0);
  v[a] = lo; v[a + 1] = hi;
  // d = rotr(d ^ a, 32)
  t0 = v[d] ^ v[a]; t1 = v[d + 1] ^ v[a + 1]; v[d] = t1; v[d + 1] = t0;
  // c += d; b = rotr(b ^ c, 24)
  lo = v[c] + v[d]; v[c + 1] = v[c + 1] + v[d + 1] + (lo > 0xffffffff ? 1 : 0); v[c] = lo;
  t0 = v[b] ^ v[c]; t1 = v[b + 1] ^ v[c + 1]; v[b] = (t0 >>> 24) | (t1 << 8); v[b + 1] = (t1 >>> 24) | (t0 << 8);
  // a += b + y
  lo = v[a] + v[b]; hi = v[a + 1] + v[b + 1] + (lo > 0xffffffff ? 1 : 0); lo >>>= 0;
  lo += m[y]; hi += m[y + 1] + (lo > 0xffffffff ? 1 : 0);
  v[a] = lo; v[a + 1] = hi;
  // d = rotr(d ^ a, 16)
  t0 = v[d] ^ v[a]; t1 = v[d + 1] ^ v[a + 1]; v[d] = (t0 >>> 16) | (t1 << 16); v[d + 1] = (t1 >>> 16) | (t0 << 16);
  // c += d; b = rotr(b ^ c, 63)
  lo = v[c] + v[d]; v[c + 1] = v[c + 1] + v[d + 1] + (lo > 0xffffffff ? 1 : 0); v[c] = lo;
  t0 = v[b] ^ v[c]; t1 = v[b + 1] ^ v[c + 1]; v[b] = (t1 >>> 31) | (t0 << 1); v[b + 1] = (t0 >>> 31) | (t1 << 1);
}

function compress(hs, buf, off, total, last) {
  for (let i = 0; i < 16; i++) { v[i] = hs[i]; v[i + 16] = IV[i]; }
  v[24] ^= total >>> 0;
  v[25] ^= Math.floor(total / 0x100000000);
  if (last) { v[28] = ~v[28]; v[29] = ~v[29]; }
  for (let i = 0; i < 32; i++) { const p = off + i * 4; m[i] = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16) | (buf[p + 3] << 24); }
  for (const s of SIGMA) {
    g(0, 8, 16, 24, s[0] * 2, s[1] * 2); g(2, 10, 18, 26, s[2] * 2, s[3] * 2); g(4, 12, 20, 28, s[4] * 2, s[5] * 2); g(6, 14, 22, 30, s[6] * 2, s[7] * 2);
    g(0, 10, 20, 30, s[8] * 2, s[9] * 2); g(2, 12, 22, 24, s[10] * 2, s[11] * 2); g(4, 14, 16, 26, s[12] * 2, s[13] * 2); g(6, 8, 18, 28, s[14] * 2, s[15] * 2);
  }
  for (let i = 0; i < 16; i++) hs[i] ^= v[i] ^ v[i + 16];
}

// parçalar: Buffer dizisi → 64 baytlık özet
function blake2b512(...parts) {
  const data = parts.length === 1 ? parts[0] : Buffer.concat(parts);
  const hs = Uint32Array.from(IV);
  hs[0] ^= 0x01010040;
  let off = 0;
  while (data.length - off > 128) { compress(hs, data, off, off + 128, false); off += 128; }
  const tail = new Uint8Array(128);
  tail.set(data.subarray(off));
  compress(hs, tail, 0, data.length, true);
  return Buffer.from(hs.buffer, 0, 64);
}

module.exports = { blake2b512 };
