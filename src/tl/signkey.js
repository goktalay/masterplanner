'use strict';

// MAVLink imzalama anahtarları (AuthKeys.cs): parola → SHA-256, güç puanı, SETUP_SIGNING alanları
const crypto = require('crypto');
const fromPass = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest();
function fromBase64(s) { const t = String(s || '').trim(); const b = Buffer.from(t, 'base64'); return b.length === 32 && b.toString('base64') === t ? b : null; }
function strength(pw) {
  const s = String(pw || ''); const n = s.length; if (!n) return { score: 0, level: 'weak' }; const c = (re) => (s.match(re) || []).length;
  const up = c(/[A-Z]/g); const lo = c(/[a-z]/g); const di = c(/[0-9]/g); const sy = c(/[^A-Za-z0-9]/g); const mid = (s.slice(1, -1).match(/[^A-Za-z]/g) || []).length;
  let v = n * 4 + (up ? (n - up) * 2 : 0) + (lo ? (n - lo) * 2 : 0) + di * 4 + sy * 6 + mid * 2; if (up + lo === n) v -= n; if (di === n) v -= n;
  return { score: v, level: v <= 40 ? 'weak' : v <= 60 ? 'good' : 'strong' };
}
// 2015-01-01'den bu yana 10 µs birimiyle
const timestamp = (now = Date.now()) => BigInt(now - Date.UTC(2015, 0, 1)) * 100n;
const setup = (key, now) => ({ secret_key: [...(key || Buffer.alloc(32))], initial_timestamp: key ? timestamp(now) : 0n });
module.exports = { fromPass, fromBase64, strength, timestamp, setup };
