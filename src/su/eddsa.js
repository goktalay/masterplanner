'use strict';

// EdDSA (Curve25519 + BLAKE2b): ArduPilot'un güvenli önyükleyicisinin kullandığı monocypher 3.1 imzası.
// Standart Ed25519'dan tek farkı özet işlevidir (SHA-512 yerine BLAKE2b-512); bu yüzden node:crypto kullanılamaz.
//   publicKey(seed32) → 32 bayt   sign(seed32, msg) → 64 bayt   verify(pub, msg, sig) → bool
const crypto = require('crypto');
const { blake2b512 } = require('./blake2b');

const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const mod = (a, m = P) => { const r = a % m; return r < 0n ? r + m : r; };
function pow(b, e) { let r = 1n; let x = mod(b); for (let k = e; k > 0n; k >>= 1n) { if (k & 1n) r = r * x % P; x = x * x % P; } return r; }
const inv = (a) => pow(a, P - 2n);
const D = mod(-121665n * inv(121666n));
const SQRT_M1 = pow(2n, (P - 1n) / 4n);

const le = (buf) => BigInt(`0x${Buffer.from(buf).reverse().toString('hex') || '0'}`);
const toLe = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex').reverse();

function recoverX(y, sign) {
  if (y >= P) return null;
  const u = mod(y * y - 1n); const w = mod(D * y * y + 1n);
  let x = mod(u * pow(w, 3n)) * pow(u * pow(w, 7n), (P - 5n) / 8n) % P;
  const chk = mod(w * x * x);
  if (chk !== u) { if (chk !== mod(-u)) return null; x = x * SQRT_M1 % P; }
  if (x === 0n && sign) return null;
  return (x & 1n) === BigInt(sign) ? x : P - x;
}
// Genişletilmiş koordinatlar [X, Y, Z, T]
const ZERO = [0n, 1n, 1n, 0n];
function add([x1, y1, z1, t1], [x2, y2, z2, t2]) {
  const a = mod((y1 - x1) * (y2 - x2)); const b = mod((y1 + x1) * (y2 + x2)); const c = mod(2n * D * t1 * t2); const d = mod(2n * z1 * z2);
  const e = b - a; const f = d - c; const g = d + c; const h = b + a;
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)];
}
function mul(p, n) { let r = ZERO; let q = p; for (let k = n; k > 0n; k >>= 1n) { if (k & 1n) r = add(r, q); q = add(q, q); } return r; }
const BY = mod(4n * inv(5n));
const BX = recoverX(BY, 0);
const B = [BX, BY, 1n, mod(BX * BY)];
function enc([x, y, z]) { const zi = inv(z); const b = toLe(mod(y * zi)); if (mod(x * zi) & 1n) b[31] |= 0x80; return b; }
function dec(buf) {
  const b = Buffer.from(buf); const sign = b[31] >> 7; b[31] &= 0x7f;
  const y = le(b); const x = recoverX(y, sign);
  return x === null ? null : [x, y, 1n, mod(x * y)];
}

function expand(seed) {
  if (!Buffer.isBuffer(seed) || seed.length !== 32) throw new Error('bad_key');
  const h = blake2b512(seed);
  const a = Buffer.from(h.subarray(0, 32));
  a[0] &= 248; a[31] &= 127; a[31] |= 64;
  return { a: le(a), prefix: h.subarray(32) };
}
const generate = () => crypto.randomBytes(32);
const publicKey = (seed) => enc(mul(B, expand(seed).a));
function sign(seed, msg) {
  const { a, prefix } = expand(seed);
  const A = enc(mul(B, a));
  const r = mod(le(blake2b512(prefix, msg)), L);
  const R = enc(mul(B, r));
  const k = mod(le(blake2b512(R, A, msg)), L);
  return Buffer.concat([R, toLe(mod(r + k * a, L))]);
}
function verify(pub, msg, sig) {
  if (sig.length !== 64 || pub.length !== 32) return false;
  const A = dec(pub); const s = le(sig.subarray(32));
  if (!A || s >= L) return false;
  const k = mod(le(blake2b512(sig.subarray(0, 32), pub, msg)), L);
  const neg = [mod(-A[0]), A[1], A[2], mod(-A[3])];
  return enc(add(mul(B, s), mul(neg, k))).equals(Buffer.from(sig.subarray(0, 32)));
}

module.exports = { generate, publicKey, sign, verify };
