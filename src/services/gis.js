'use strict';

// Harita katmanları hizmeti (GeoTIFF, GeoPackage, KML/KMZ, GPX, SHP, GeoJSON): MapKit "Katmanlar" bölümü ve bütün haritalar kullanır.
//   Olay: 'changed' (liste değişti). Katmanlar bütün bağlantılarda ortaktır; dosyalar yerinde kalır, yalnız yolları saklanır.
const { layers, RASTER, VECTOR } = require('../gis/layers');

// Gömülü JPEG/PNG karoları Chromium çözer (ek kitaplık gerekmez)
function decode(buf) {
  const { nativeImage } = require('electron'); const im = nativeImage.createFromBuffer(Buffer.from(buf)); if (im.isEmpty()) return null;
  const { width: w, height: h } = im.getSize(); const b = im.toBitmap(); if (b.length !== w * h * 4) return null; const o = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i += 4) { const a = b[i + 3]; const k = a && a < 255 ? 255 / a : 1; o[i] = b[i + 2] * k; o[i + 1] = b[i + 1] * k; o[i + 2] = b[i] * k; o[i + 3] = a; }
  return { rgba: o, w, h };
}
exports.name = 'gis';
exports.create = (ctx) => {
  layers.configure({ load: () => ctx.load('layers', []), save: (v) => ctx.save('layers', v), decode });
  const off = layers.onChange(() => ctx.emit('changed'));
  const guard = (fn) => async (...a) => { try { return { ok: true, ...(await fn(...a)) }; } catch (e) { return { ok: false, error: e.code && /^[a-z_]+$/.test(e.code) ? e.code : /^[a-z_]+$/.test(e.message) ? e.message : 'unreadable', detail: e.detail || (e.code ? undefined : e.message) }; } };
  return { methods: {
    list: guard(async () => ({ list: await layers.list() })),
    add: guard(async ({ title } = {}) => { const files = await ctx.openFile({ title, multi: true, filters: [{ name: 'GeoTIFF, GeoPackage, KML, SHP…', extensions: [...new Set([...RASTER, ...VECTOR])] }] }); if (!files) return { canceled: true }; const added = []; const failed = []; for (const f of files) { try { added.push(...await layers.add(f)); } catch (e) { failed.push({ file: require('path').basename(f), error: e.code || e.message, detail: e.detail }); } } return { added, failed }; }),
    update: guard((id, patch) => { layers.update(id, patch || {}); }),
    move: guard((id, d) => { layers.move(id, d < 0 ? -1 : 1); }),
    remove: guard((id) => { layers.remove(id); }),
    features: guard(async (id) => ({ data: await layers.features(id) })),
  }, dispose: off };
};
