'use strict';

// Kayıt deposu: her ileti türü için ham kayıtlar art arda bloklarda tutulur, sütunlar istenince Float64Array olarak açılır.
// Böylece yüzlerce MB'lık kayıt tek geçişte alınır ve bellekte dosya boyu + kullanılan sütunlar kadar yer tutar.
//   new Table(ad, alanlar, kayıtBoyu)   alan: { name, type, off, len (metinde bayt), scale, unit, mult }
//     type: i8 u8 i16 u16 i32 u32 i64 u64 f16 f32 f64 | str
//   push(tampon, konum, uzunluk, t, sıra)   times() seqs() col(alan) value(satır, alan) instances() rows(örnek)
//   Log: { kind, tables: Map, params, param(ad), order (sıra → tablo no), utc0 (x=0 anının Unix ms karşılığı | null) }

class Grow {
  constructor(T, n = 64) { this.a = new T(n); this.n = 0; }
  push(v) { if (this.n === this.a.length) { const b = new this.a.constructor(this.n * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
  view() { return this.a.subarray(0, this.n); }
}

function half(h) {
  const s = h & 0x8000 ? -1 : 1; const e = (h >> 10) & 31; const f = h & 1023;
  return e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
}
const READ = {
  i8: (d, o) => d.getInt8(o), u8: (d, o) => d.getUint8(o), i16: (d, o) => d.getInt16(o, true), u16: (d, o) => d.getUint16(o, true), i32: (d, o) => d.getInt32(o, true), u32: (d, o) => d.getUint32(o, true),
  i64: (d, o) => d.getInt32(o + 4, true) * 4294967296 + d.getUint32(o, true), u64: (d, o) => d.getUint32(o + 4, true) * 4294967296 + d.getUint32(o, true),
  f16: (d, o) => half(d.getUint16(o, true)), f32: (d, o) => d.getFloat32(o, true), f64: (d, o) => d.getFloat64(o, true),
};
const SIZE = { i8: 1, u8: 1, i16: 2, u16: 2, i32: 4, u32: 4, i64: 8, u64: 8, f16: 2, f32: 4, f64: 8 };

const REC_SHIFT = 8; const REC = 1 << REC_SHIFT;

class Table {
  constructor(name, fields, recLen) {
    this.name = name; this.fields = fields; this.recLen = recLen;
    this.index = new Map(fields.map((f, i) => [f.name, i]));
    this.blocks = []; this.views = []; this.n = 0;
    this.t = new Grow(Float64Array); this.seq = new Grow(Uint32Array);
    this.inst = null; // örnek alanının adı
    this.cols = new Map(); this._rows = null;
  }

  has(f) { return this.index.has(f); }
  field(f) { const i = this.index.get(f); return i === undefined ? null : this.fields[i]; }
  isText(f) { const x = this.field(f); return !!x && x.type === 'str'; }

  push(buf, pos, len, t, seq) {
    const i = this.n & (REC - 1);
    if (!i) { const b = new Uint8Array(REC * this.recLen); this.blocks.push(b); this.views.push(new DataView(b.buffer)); }
    const b = this.blocks[this.blocks.length - 1]; const o = i * this.recLen; const n = len < this.recLen ? len : this.recLen;
    if (n > 48) b.set(buf.subarray(pos, pos + n), o); else for (let k = 0; k < n; k++) b[o + k] = buf[pos + k];
    this.n++; this.t.push(t); this.seq.push(seq);
    if (this.cols.size) { this.cols.clear(); this._rows = null; }
  }

  times() { return this.t.view(); }
  seqs() { return this.seq.view(); }

  num(row, f) { const d = this.views[row >> REC_SHIFT]; const v = READ[f.type](d, (row & (REC - 1)) * this.recLen + f.off); return f.scale ? v * f.scale : v; }

  text(row, f) {
    const b = this.blocks[row >> REC_SHIFT]; const o = (row & (REC - 1)) * this.recLen + f.off;
    let e = o; while (e < o + f.len && b[e]) e++;
    return Buffer.from(b.buffer, o, e - o).toString('utf8');
  }

  // Görüntülenecek değer: sayı ya da metin
  value(row, name) { const f = this.field(name); return !f ? undefined : f.type === 'str' ? this.text(row, f) : this.num(row, f); }

  col(name) {
    let c = this.cols.get(name);
    if (c) return c;
    const f = this.field(name);
    if (!f) return null;
    c = new Float64Array(this.n);
    if (f.type === 'str') for (let i = 0; i < this.n; i++) { const s = this.text(i, f).trim(); c[i] = s === '' ? NaN : Number(s); } else {
      const rd = READ[f.type]; const L = this.recLen; const s = f.scale || 1;
      for (let b = 0, i = 0; i < this.n; b++) { const d = this.views[b]; const e = Math.min(this.n, i + REC); for (let o = f.off; i < e; i++, o += L) c[i] = rd(d, o); }
      if (s !== 1) for (let i = 0; i < this.n; i++) c[i] *= s;
    }
    this.cols.set(name, c);
    return c;
  }

  _byInst() {
    if (this._rows) return this._rows;
    const m = new Map();
    if (this.inst) {
      const c = this.col(this.inst); const g = new Map();
      for (let i = 0; i < this.n; i++) { let x = g.get(c[i]); if (!x) { x = new Grow(Uint32Array); g.set(c[i], x); } x.push(i); }
      for (const k of [...g.keys()].sort((a, b) => a - b)) m.set(k, g.get(k).view());
    }
    this._rows = m;
    return m;
  }
  instances() { return [...this._byInst().keys()]; }
  rows(inst) { return this._byInst().get(inst) || new Uint32Array(0); }

  // Bir alanın zaman ve değer dizileri; inst null ise bütün satırlar
  series(name, inst = null) {
    const c = this.col(name); const t = this.times();
    if (!c) return null;
    if (inst === null || inst === undefined || !this.inst) return { x: t, y: c };
    const r = this.rows(inst); const x = new Float64Array(r.length); const y = new Float64Array(r.length);
    for (let i = 0; i < r.length; i++) { x[i] = t[r[i]]; y[i] = c[r[i]]; }
    return { x, y };
  }
  // Birincil örneğin serisi (örnek alanı yoksa hepsi)
  main(name) { const k = this.instances(); return this.series(name, k.length ? k[0] : null); }
}

class Log {
  constructor(kind) {
    this.kind = kind; this.tables = new Map(); this.list = []; this.order = new Grow(Uint16Array, 4096);
    this.params = new Map(); // ad → { value, def, first, changes: [[t, değer]] }
    this.utc0 = null; this.errors = 0; this.size = 0; this.info = {}; this.vehicle = null; this.firmware = ''; this.pm = null;
  }
  add(table) { table.id = this.list.length; this.list.push(table); this.tables.set(table.name, table); return table; }
  get count() { return this.order.n; }
  push(table, buf, pos, len, t) { table.push(buf, pos, len, t, this.order.n); this.order.push(table.id); }
  // sıra no → { table, row }
  at(seq) { const T = this.list[this.order.a[seq]]; const s = T.seqs(); let lo = 0; let hi = s.length; while (lo < hi) { const m = (lo + hi) >> 1; if (s[m] < seq) lo = m + 1; else hi = m; } return { table: T, row: lo }; }
  setParam(name, value, t, def) {
    const p = this.params.get(name);
    if (!p) this.params.set(name, { value, def, first: value, changes: [[t, value]] }); else { if (!Object.is(p.value, value)) p.changes.push([t, value]); p.value = value; if (def !== undefined) p.def = def; }
  }
  param(name) { const p = this.params.get(name); return p ? p.value : undefined; }
  range() { let a = Infinity; let b = -Infinity; for (const T of this.list) if (T.n && T.timed !== false) { const t = T.times(); a = Math.min(a, t[0]); b = Math.max(b, t[T.n - 1]); } return a <= b ? [a, b] : [0, 0]; }
}

const bisect = (x, v) => { let lo = 0; let hi = x.length; while (lo < hi) { const m = (lo + hi) >> 1; if (x[m] < v) lo = m + 1; else hi = m; } return lo; };

module.exports = { Table, Log, Grow, bisect, SIZE, half };
