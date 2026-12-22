'use strict';

// Hangi dosyalara dokunulabilir: kullanıcının pencerede seçtikleri ve kayıt klasörünün içi. Sayfadan gelen yol bunun dışındaysa reddedilir.
const fs = require('fs');
const path = require('path');

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const allowed = new Set(); const dirs = new Set();
const allow = (p) => { allowed.add(real(p)); return p; };
const allowDir = (p) => { dirs.add(real(p)); return p; };
const inside = (dir, p) => { const r = path.relative(dir, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
function check(p, base) {
  if (typeof p !== 'string' || !p) throw Object.assign(new Error('dosya yok'), { code: 'not_found' });
  const r = real(p); if (allowed.has(r)) return p; for (const d of [...dirs, ...(base ? [real(base)] : [])]) if (r === d || inside(d, r)) return p;
  throw Object.assign(new Error('bu dosyaya izin yok'), { code: 'denied' });
}
module.exports = { allow, allowDir, check, inside, real };
