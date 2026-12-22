'use strict';

// Salt okunur, küçük SQLite okuyucu (GeoPackage için): tablo ağacını baştan sona gezer, taşma sayfalarını ve -wal dosyasındaki işlenmiş sayfaları okur.
//   const db = openSqlite(yol); db.tables() → [{ name, sql, cols, root }]; for (const r of db.rows('ad')) r.get('sütun'); db.close()
// Satırlar tembel okunur: r.get yalnız istenen alanı çözer, büyük BLOB'lar istenmedikçe diskten alınmaz.
const fs = require('fs');

const fail = (code, detail) => Object.assign(new Error(code), { code, detail });
function varint(b, o) { let v = 0; for (let i = 0; i < 8; i++) { const c = b[o + i]; v = v * 128 + (c & 127); if (c < 128) return [v, o + i + 1]; } return [v * 256 + b[o + 8], o + 9]; }
const intAt = (b, o, n) => { if (n <= 6) return b.readIntBE(o, n); return Number(b.readBigInt64BE(o)); };
const LEN = [0, 1, 2, 3, 4, 6, 8, 8, 0, 0];

// CREATE TABLE metninden sütun adları ve satır numarasının takma adı (INTEGER PRIMARY KEY)
function columns(sql) {
  const s = String(sql || ''); const at = s.indexOf('('); if (at < 0) return { cols: [], rowid: -1 }; const parts = []; let depth = 0; let q = ''; let cur = '';
  for (let i = at + 1; i < s.length; i++) { const c = s[i]; if (q) { cur += c; if (c === q) q = ''; continue; } if (c === '-' && s[i + 1] === '-') { while (i < s.length && s[i] !== '\n') i++; continue; } if (c === '"' || c === "'" || c === '`' || c === '[') { q = c === '[' ? ']' : c; cur += c; continue; } if (c === '(') depth++; if (c === ')') { if (!depth) break; depth--; } if (c === ',' && !depth) { parts.push(cur); cur = ''; } else cur += c; }
  parts.push(cur); const cols = []; let rowid = -1; let pk = '';
  for (const p of parts) { const t = p.trim(); if (/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(t)) { const m = /PRIMARY\s+KEY\s*\(\s*["`[]?([^"`\],)]+)["`\]]?\s*\)/i.exec(t); if (m) pk = m[1].trim(); continue; } const m = /^(?:"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|'([^']+)'|([^\s]+))\s*([\s\S]*)$/.exec(t); if (!m) continue; const name = (m[1] || m[2] || m[3] || m[4] || m[5]).replace(/""/g, '"'); if (/^INTEGER\b/i.test(m[6]) && /PRIMARY\s+KEY/i.test(m[6]) && !/DESC/i.test(m[6])) rowid = cols.length; cols.push({ name, type: (/^[\w ()]+/.exec(m[6]) || [''])[0].trim() }); }
  if (pk && rowid < 0) { const i = cols.findIndex((c) => c.name.toLowerCase() === pk.toLowerCase()); if (i >= 0 && /^INTEGER$/i.test(cols[i].type.split(/\s/)[0])) rowid = i; }
  return { cols, rowid };
}

function openSqlite(file) {
  const fd = fs.openSync(file, 'r'); const total = fs.fstatSync(fd).size; let closed = false; const close = () => { if (!closed) { closed = true; fs.closeSync(fd); if (wfd !== null) fs.closeSync(wfd); } }; let wfd = null;
  try {
    const hd = Buffer.alloc(100); if (fs.readSync(fd, hd, 0, 100, 0) < 100 || hd.toString('latin1', 0, 15) !== 'SQLite format 3') throw fail('not_gpkg');
    const page = hd.readUInt16BE(16) === 1 ? 65536 : hd.readUInt16BE(16); const usable = page - hd[20]; const enc = ['utf8', 'utf8', 'utf16le', 'utf16be'][hd.readUInt32BE(56)] || 'utf8'; if (page < 512 || usable < 480) throw fail('not_gpkg');
    // -wal: son işlenmiş (commit) çerçeveye kadar olan sayfalar asıl dosyanın önüne geçer
    const wal = new Map(); try { wfd = fs.openSync(`${file}-wal`, 'r'); const wh = Buffer.alloc(32); const ws = fs.fstatSync(wfd).size; if (ws >= 32 && fs.readSync(wfd, wh, 0, 32, 0) === 32 && (wh.readUInt32BE(0) & 0xfffffffe) === 0x377f0682 && wh.readUInt32BE(8) === page) { const pend = new Map(); const f = Buffer.alloc(24); for (let o = 32; o + 24 + page <= ws; o += 24 + page) { fs.readSync(wfd, f, 0, 24, o); if (!f.subarray(8, 16).equals(wh.subarray(16, 24))) break; pend.set(f.readUInt32BE(0), o + 24); if (f.readUInt32BE(4)) { for (const [k, v] of pend) wal.set(k, v); pend.clear(); } } } } catch { /* -wal yok */ }
    const cache = new Map();
    const pg = (n) => { let b = cache.get(n); if (b) return b; if (!(n >= 1)) throw fail('unreadable'); b = Buffer.alloc(page); const w = wal.get(n); const got = w !== undefined ? fs.readSync(wfd, b, 0, page, w) : (n - 1) * page < total ? fs.readSync(fd, b, 0, page, (n - 1) * page) : 0; if (got < page) throw fail('unreadable', `sayfa ${n}`); if (cache.size > 512) cache.delete(cache.keys().next().value); cache.set(n, b); return b; };
    // Yaprak hücresinin yükü: yerel parça + taşma zinciri
    function payload(c, need = Infinity) { if (c.size <= c.local.length) return c.local; const want = Math.min(c.size, need); if (want <= c.local.length) return c.local; const parts = [c.local]; let n = c.local.length; let next = c.over; let guard = 0; while (next && n < want) { const b = pg(next); const k = Math.min(usable - 4, c.size - n); parts.push(Buffer.from(b.subarray(4, 4 + k))); n += k; next = b.readUInt32BE(0); if (++guard > 4e6) throw fail('unreadable'); } return Buffer.concat(parts); }
    function* cells(root) {
      const stack = [root]; const seen = new Set();
      while (stack.length) {
        const no = stack.pop(); if (seen.has(no)) throw fail('unreadable'); seen.add(no); const b = pg(no); const h = no === 1 ? 100 : 0; const type = b[h]; const n = b.readUInt16BE(h + 3);
        if (type === 5) { const kids = []; for (let i = 0; i < n; i++) kids.push(b.readUInt32BE(b.readUInt16BE(h + 12 + i * 2))); kids.push(b.readUInt32BE(h + 8)); for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]); continue; }
        if (type !== 13) throw fail('unreadable', 'ağaç');
        for (let i = 0; i < n; i++) { let o = b.readUInt16BE(h + 8 + i * 2); let size; let id; [size, o] = varint(b, o); [id, o] = varint(b, o); const X = usable - 35; let loc = size; if (size > X) { const M = Math.floor(((usable - 12) * 32) / 255) - 23; const K = M + ((size - M) % (usable - 4)); loc = K <= X ? K : M; } yield { id, size, local: b.subarray(o, o + loc), over: size > loc ? b.readUInt32BE(o + loc) : 0 }; }
      }
    }
    function* scan(root, cols, rowid, from = cells(root)) {
      const at = new Map(cols.map((c, i) => [c.name.toLowerCase(), i]));
      for (const c of from) {
        let head = null; const parse = () => { if (head) return head; let [hl, o] = varint(c.local, 0); const src = hl > c.local.length ? payload(c, hl) : c.local; const ty = []; while (o < hl) { let t; [t, o] = varint(src, o); ty.push(t); } const off = []; let p = hl; for (const t of ty) { off.push(p); p += t >= 12 ? Math.floor((t - 12) / 2) : LEN[t] || 0; } head = { ty, off, end: p }; return head; };
        const value = (i) => { const d = parse(); if (i === rowid) return c.id; const t = d.ty[i]; if (t === undefined || t === 0) return null; if (t === 8) return 0; if (t === 9) return 1; const o = d.off[i]; const n = t >= 12 ? Math.floor((t - 12) / 2) : LEN[t]; const b = o + n <= c.local.length ? c.local : payload(c, o + n); if (t < 7) return intAt(b, o, n); if (t === 7) return b.readDoubleBE(o); if (t % 2 === 0) return Buffer.from(b.subarray(o, o + n)); const s = b.subarray(o, o + n); return enc === 'utf16be' ? Buffer.from(s).swap16().toString('utf16le') : s.toString(enc); };
        yield { id: c.id, value, get: (n) => { const i = at.get(String(n).toLowerCase()); return i === undefined ? null : value(i); } };
      }
    }
    // Satır numarasıyla tek satır (b-ağacında arama)
    function* one(root, id) {
      let no = root; for (let depth = 0; depth < 40; depth++) {
        const b = pg(no); const h = no === 1 ? 100 : 0; const n = b.readUInt16BE(h + 3); if (b[h] === 13) { for (const c of cells(no)) if (c.id === id) { yield c; return; } return; } if (b[h] !== 5) throw fail('unreadable', 'ağaç');
        let lo = 0; let hi = n; while (lo < hi) { const m = (lo + hi) >> 1; const o = b.readUInt16BE(h + 12 + m * 2); if (varint(b, o + 4)[0] >= id) hi = m; else lo = m + 1; } no = lo < n ? b.readUInt32BE(b.readUInt16BE(h + 12 + lo * 2)) : b.readUInt32BE(h + 8);
      }
    }
    const list = []; for (const r of scan(1, ['type', 'name', 'tbl_name', 'rootpage', 'sql'].map((name) => ({ name })), -1)) if (r.get('type') === 'table' && r.get('rootpage')) { const sql = r.get('sql') || ''; list.push({ name: r.get('name'), root: r.get('rootpage'), sql, ...columns(sql), without: /WITHOUT\s+ROWID/i.test(sql) }); }
    const table = (n) => list.find((t) => t.name.toLowerCase() === String(n).toLowerCase()) || null;
    return { file, tables: () => list, table, rows(n) { const t = table(n); if (!t || t.without) return []; return scan(t.root, t.cols, t.rowid); }, byId(n, id) { const t = table(n); return t && !t.without ? scan(t.root, t.cols, t.rowid, one(t.root, id)).next().value || null : null; }, close };
  } catch (e) { close(); throw e; }
}
module.exports = { openSqlite, columns };
