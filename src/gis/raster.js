'use strict';

// Coğrafi görüntüden (GeoTIFF, GeoPackage karoları) istenen Web Mercator karosunu üretir.
//   src: { levels: [{ w, h, spp, bits, fmt, photo, extra, nodata, palette, bw, bh, a?, mask? }], geo: { a, proj }, block(L, bx, by) → { data, w, h, spp, jpeg? } | null }
//   const r = createRaster(src); r.box → [güney, kuzey, batı, doğu]; r.maxzoom; await r.tile(z, x, y) → RGBA Uint8Array (256×256) | null
// Gömülü küçük kopyası olmayan büyük görüntülerde ilk uzak bakışta seyreltilmiş bir önizleme kurulur. Ağır döngüler aralarda olay kuyruğuna yer açar.

const N = 256; const GRID = 16; const PREVIEW = 4096; const CACHE = 192 * 1048576;
const tick = () => new Promise((r) => setImmediate(r));
const lonOf = (x, z) => (x / 2 ** z) * 360 - 180;
const latOf = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
// Yükseklik rampası (alçak → yüksek)
const RAMP = [[38, 84, 124], [62, 128, 96], [132, 170, 98], [218, 202, 128], [186, 134, 82], [136, 96, 78], [244, 244, 244]];
const ramp = (k) => { const q = Math.max(0, Math.min(1, k)) * (RAMP.length - 1); const i = Math.min(RAMP.length - 2, Math.floor(q)); const f = q - i; return RAMP[i].map((v, j) => v + (RAMP[i + 1][j] - v) * f); };

function createRaster(src) {
  const { levels, geo } = src; const L0 = levels[0]; const cache = new Map(); let bytes = 0; let stats = null; let preview = null; let closed = false;
  const affine = (L) => { if (L.a) return L.a; const kx = L0.w / L.w; const ky = L0.h / L.h; const a = geo.a; return [a[0], a[1] * kx, a[2] * ky, a[3], a[4] * kx, a[5] * ky]; };
  const inverse = (L) => (L.inv ||= (() => { const [x0, xs, xr, y0, yr, ys] = affine(L); const d = xs * ys - xr * yr; return (x, y) => [((x - x0) * ys - (y - y0) * xr) / d, ((y - y0) * xs - (x - x0) * yr) / d]; })());
  // Kapsam: kenarlar boyunca örneklenir (dönük ve izdüşümlü görüntülerde köşeler yetmez)
  const [x0, xs, xr, y0, yr, ys] = affine(L0); const edge = []; for (let i = 0; i <= 16; i++) { const u = (i / 16) * L0.w; const v = (i / 16) * L0.h; edge.push([u, 0], [u, L0.h], [0, v], [L0.w, v]); }
  const ll = edge.map(([u, v]) => geo.proj.inv(x0 + u * xs + v * xr, y0 + u * yr + v * ys)).filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]) && Math.abs(q[0]) <= 90.001 && Math.abs(q[1]) <= 180.001);
  if (ll.length < 4) throw Object.assign(new Error('no_georef'), { code: 'no_georef' });
  const box = [Math.min(...ll.map((q) => q[0])), Math.max(...ll.map((q) => q[0])), Math.min(...ll.map((q) => q[1])), Math.max(...ll.map((q) => q[1]))];
  // Tam çözünürlüğün denk geldiği yakınlaştırma (en fazla iki basamak üstüne kadar karo verilir)
  const wpx = Math.max(1e-9, (box[3] - box[2]) / Math.max(L0.w, 1)); const native = Math.log2(360 / (N * wpx)); const maxzoom = Math.max(4, Math.min(24, Math.ceil(native) + 1));

  function block(L, bx, by) {
    const k = `${L.key ||= Math.random()}|${bx}|${by}`; const hit = cache.get(k); if (hit !== undefined) { cache.delete(k); cache.set(k, hit); return hit; }
    const b = src.block(L, bx, by); const n = b ? b.data.byteLength : 64; bytes += n; cache.set(k, b); for (const [q, v] of cache) { if (bytes <= CACHE || q === k) break; bytes -= v ? v.data.byteLength : 64; cache.delete(q); } return b;
  }
  // Üç ve daha çok bantlı 'gri' görüntüler (çok bantlı uydu/kamera): ilk üç bant renk sayılır
  const bandsOf = (L) => (L.photo === 2 || L.photo === 6 || (L.photo === 1 && L.spp - (L.extra || []).filter((v) => v === 1 || v === 2).length >= 3) ? 3 : L.photo === 5 ? 4 : 1); const alphaOf = (L) => { const n = bandsOf(L); if (L.spp <= n || !L.extra) return -1; const i = L.extra.findIndex((v) => v === 1 || v === 2); return i < 0 ? -1 : L.spp - L.extra.length + i; };
  const plain = L0.bits <= 8 && L0.fmt !== 3 && L0.fmt !== 2; const single = bandsOf(L0) === 1 && L0.photo !== 3; const terrain = single && (L0.fmt === 3 || L0.fmt === 2) && L0.spp - (alphaOf(L0) >= 0 ? 1 : 0) === 1;
  const isNo = (v) => Number.isNaN(v) || (L0.nodata !== null && L0.nodata !== undefined && (v === L0.nodata || (L0.fmt === 3 && Math.abs(v - L0.nodata) <= Math.abs(L0.nodata) * 1e-6))) || (terrain && (v < -1e30 || v > 1e30));
  // 8 bitten geniş örnekler: görüntüye yayılmış bloklardan yüzde 2–98 aralığı
  async function measure() {
    if (stats || plain) return; const L = levels[levels.length - 1]; const total = L.nx * L.ny; const step = Math.max(1, Math.floor(total / 48)); const v = [];
    for (let i = 0; i < total; i += step) { const b = block(L, i % L.nx, Math.floor(i / L.nx)); await tick(); if (!b) continue; const n = b.w * b.h; const s = Math.max(1, Math.floor(n / 1500)); for (let p = 0; p < n; p += s) for (let c = 0; c < Math.min(3, bandsOf(L)); c++) { const q = b.data[p * b.spp + c]; if (!isNo(q) && Number.isFinite(q)) v.push(q); } }
    v.sort((a, b) => a - b); const at = (k) => v[Math.min(v.length - 1, Math.floor(v.length * k))]; const lo = v.length ? at(terrain ? 0.005 : 0.02) : 0; const hi = v.length ? at(terrain ? 0.995 : 0.98) : 1; stats = { lo, hi: hi > lo ? hi : lo + 1 };
  }
  // Bir örneği RGBA'ya çevirip toplama ekler: out = [r, g, b, a] (a ile çarpılmış)
  const pal = L0.photo === 3 && L0.palette ? L0.palette() : null; const palK = pal ? pal.length / 3 : 0; const max1 = (1 << Math.min(8, L0.bits)) - 1;
  function add(L, b, i, out) {
    const d = b.data; const o = i * b.spp; let a = 255;
    if (b.rgba || b.jpeg) { if (b.rgba) a = d[o + 3]; if (!a) return; if (!b.rgba && L0.nodata !== null && L0.nodata !== undefined && d[o] === L0.nodata && d[o + 1] === L0.nodata && d[o + 2] === L0.nodata) return; out[0] += d[o] * a; out[1] += d[o + 1] * a; out[2] += d[o + 2] * a; out[3] += a; return; }
    const ai = L.ai === undefined ? (L.ai = alphaOf(L)) : L.ai; if (ai >= 0) { const q = d[o + ai]; a = L.bits === 8 ? q : L.fmt === 3 ? Math.min(1, q) * 255 : (q / (2 ** L.bits - 1)) * 255; if (!(a > 0)) return; }
    let r; let g; let bl;
    if (pal) { const q = d[o]; if (isNo(q)) return; r = pal[q] / 257; g = pal[palK + q] / 257; bl = pal[2 * palK + q] / 257; } else if (single) {
      const q = d[o]; if (isNo(q)) return; if (plain) { r = (q / max1) * 255; if (L.photo === 0) r = 255 - r; g = bl = r; } else { const k = (q - stats.lo) / (stats.hi - stats.lo); if (terrain) [r, g, bl] = ramp(k); else { r = Math.max(0, Math.min(255, (L.photo === 0 ? 1 - k : k) * 255)); g = bl = r; } }
    } else {
      const f = plain ? (q) => q : (q) => Math.max(0, Math.min(255, ((q - stats.lo) / (stats.hi - stats.lo)) * 255)); if (isNo(d[o]) && isNo(d[o + 1]) && isNo(d[o + 2])) return; r = f(d[o]); g = f(d[o + 1]); bl = f(d[o + 2]);
      if (L.photo === 5) { const k = 1 - f(d[o + 3]) / 255; r = (255 - r) * k; g = (255 - g) * k; bl = (255 - bl) * k; }
    }
    out[0] += r * a; out[1] += g * a; out[2] += bl * a; out[3] += a;
  }
  const masked = (L, x, y) => { const M = L.mask; if (!M) return false; const b = block(M, Math.floor(x / M.bw), Math.floor(y / M.bh)); return !b || !b.data[(y % M.bh) * b.w + (x % M.bw)]; };
  // Seyreltilmiş önizleme: her bloktan yalnız gereken örnekler
  function buildPreview() {
    return (preview ||= (async () => {
      const L = levels[levels.length - 1]; const k = Math.ceil(Math.max(L.w, L.h) / PREVIEW); const w = Math.ceil(L.w / k); const h = Math.ceil(L.h / k); const data = new Uint8Array(w * h * 4); const px = [0, 0, 0, 0]; let n = 0;
      for (let by = 0; by < L.ny; by++) for (let bx = 0; bx < L.nx; bx++) {
        if (closed) return null; const X = bx * L.bw; const Y = by * L.bh; const X1 = Math.min(L.w, X + L.bw); const Y1 = Math.min(L.h, Y + L.bh); const fx = Math.ceil((X - (k >> 1)) / k); const fy = Math.ceil((Y - (k >> 1)) / k); if (fy * k + (k >> 1) >= Y1 || fx * k + (k >> 1) >= X1) continue;
        let b; try { b = src.block(L, bx, by); } catch { b = null; } if (b) for (let j = fy; j < h && j * k + (k >> 1) < Y1; j++) for (let i = fx; i < w && i * k + (k >> 1) < X1; i++) { const sx = i * k + (k >> 1); const sy = j * k + (k >> 1); if (sx - X >= b.w || sy - Y >= b.h || masked(L, sx, sy)) continue; px[0] = px[1] = px[2] = px[3] = 0; add(L, b, (sy - Y) * b.w + (sx - X), px); if (px[3]) { const o = (j * w + i) * 4; for (let c = 0; c < 3; c++) data[o + c] = px[c] / px[3]; data[o + 3] = px[3]; } }
        if (++n % 4 === 0) await tick();
      }
      const P = { w, h, spp: 4, bw: w, bh: h, nx: 1, ny: 1, one: { data, w, h, spp: 4, rgba: true } }; const a = affine(L); P.a = [a[0], a[1] * k, a[2] * k, a[3], a[4] * k, a[5] * k]; levels.push(P); return P;
    })());
  }
  const get = (L, bx, by) => (L.one ? L.one : block(L, bx, by));
  async function tile(z, x, y) {
    const n = 2 ** z; if (!(z >= 0 && z <= 30) || x < 0 || y < 0 || x >= n || y >= n) return null; const w = lonOf(x, z); const e = lonOf(x + 1, z); const top = latOf(y, z); const bot = latOf(y + 1, z); if (e < box[2] || w > box[3] || top < box[0] || bot > box[1]) return null;
    await measure();
    // Karo → kaynak koordinatı: ızgara düğümlerinde tam hesap, aralarda doğrusal aradeğer
    const G = GRID + 1; const gx = new Float64Array(G * G); const gy = new Float64Array(G * G); for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) { const q = geo.proj.fwd(latOf(y + j / GRID, z), lonOf(x + i / GRID, z)); gx[j * G + i] = q[0]; gy[j * G + i] = q[1]; }
    const p0 = inverse(L0); const mid = (GRID / 2) * G + GRID / 2; const a = p0(gx[mid], gy[mid]); const b1 = p0(gx[mid + 1], gy[mid + 1]); const scale = Math.hypot(b1[0] - a[0], b1[1] - a[1]) / (N / GRID);
    let real = levels.filter((q) => !q.one); const pick = (l) => { let best = l[0]; for (const q of l) if (L0.w / q.w <= scale * 1.05 && q.w < best.w) best = q; return best; }; let L = pick(real); const small = real[real.length - 1];
    if (L === small && Math.max(L.w, L.h) > PREVIEW && scale / (L0.w / L.w) > 3) { const P = await buildPreview(); if (!P) return null; if (L0.w / P.w <= scale * 1.6) L = P; }
    const inv = inverse(L); const px = new Float64Array(G * G); const py = new Float64Array(G * G); for (let i = 0; i < G * G; i++) { const q = inv(gx[i], gy[i]); px[i] = q[0]; py[i] = q[1]; }
    const ss = scale / (L0.w / L.w) > 1.3 ? 2 : 1; const S = N / GRID; const out = new Uint8Array(N * N * 4); const acc = [0, 0, 0, 0]; let any = false; let cb = null; let cx = -1; let cy = -1; let loads = 0; const off = ss === 1 ? [0.5] : [0.25, 0.75];
    for (let j = 0; j < GRID; j++) { for (let i = 0; i < GRID; i++) {
      const o = j * G + i; const ax = px[o]; const bx = px[o + 1]; const ccx = px[o + G]; const dx = px[o + G + 1]; const ay = py[o]; const by = py[o + 1]; const ccy = py[o + G]; const dy = py[o + G + 1];
      if (Math.max(ax, bx, ccx, dx) < 0 || Math.max(ay, by, ccy, dy) < 0 || Math.min(ax, bx, ccx, dx) >= L.w || Math.min(ay, by, ccy, dy) >= L.h) continue;
      for (let v = 0; v < S; v++) for (let u = 0; u < S; u++) {
        acc[0] = acc[1] = acc[2] = acc[3] = 0;
        for (const ov of off) for (const ou of off) {
          const fu = (u + ou) / S; const fv = (v + ov) / S; const sx = Math.floor((ax * (1 - fu) + bx * fu) * (1 - fv) + (ccx * (1 - fu) + dx * fu) * fv); const sy = Math.floor((ay * (1 - fu) + by * fu) * (1 - fv) + (ccy * (1 - fu) + dy * fu) * fv); if (sx < 0 || sy < 0 || sx >= L.w || sy >= L.h) continue;
          const kx = Math.floor(sx / L.bw); const ky = Math.floor(sy / L.bh); if (kx !== cx || ky !== cy) { cx = kx; cy = ky; const before = cache.size; cb = get(L, kx, ky); if (cache.size !== before) loads++; }
          if (!cb) continue; const lx = sx - kx * L.bw; const ly = sy - ky * L.bh; if (lx >= cb.w || ly >= cb.h || masked(L, sx, sy)) continue; add(L, cb, ly * cb.w + lx, acc);
        }
        if (acc[3]) { const q = ((j * S + v) * N + i * S + u) * 4; out[q] = acc[0] / acc[3]; out[q + 1] = acc[1] / acc[3]; out[q + 2] = acc[2] / acc[3]; out[q + 3] = acc[3] / (ss * ss); any = true; }
      }
      if (loads > 6) { loads = 0; await tick(); if (closed) return null; }
    } }
    return any ? out : null;
  }
  return { box, maxzoom, tile, stats: () => stats, terrain, close() { closed = true; cache.clear(); bytes = 0; } };
}
module.exports = { createRaster, lonOf, latOf };
