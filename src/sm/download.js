'use strict';

// Önbellekli indirme (SITL ikilileri, manifest, yazılım dosyaları). Mission Planner Download.getFilefromNet davranışı:
// dosya sunucudakiyle aynıysa yeniden indirilmez, yarım inen dosya yerine konmaz. Ek olarak: içerik özeti (sha256) yan dosyada
// tutulur ve önbellekteki dosya bozulmuşsa yeniden indirilir; ağ yoksa sağlam önbellek kullanılır ({ stale: true }).
//   const dl = createDownloader({ fetch });
//   await dl.get(url, dosya, { onProgress({ received, total }), signal, check(ilkBaytlar) → hata kodu | null, maxAgeMs, force })
//     → { ok: true, file, size, sha256, cached, stale } | { ok: false, error: 'not_found' | 'network' | 'incomplete' | 'bad_file' | 'cancelled', detail }

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const metaPath = (file) => `${file}.meta.json`;
const readMeta = (file) => { try { return JSON.parse(fs.readFileSync(metaPath(file), 'utf8')); } catch { return null; } };

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex')));
  });
}

// Önbellekteki dosya sağlamsa yan bilgisi, değilse null
async function cachedInfo(file, url) {
  const m = readMeta(file);
  if (!m || (url && m.url !== url)) return null;
  try { if (fs.statSync(file).size !== m.size) return null; return (await sha256File(file)) === m.sha256 ? m : null; } catch { return null; }
}

function createDownloader({ fetch }) {
  const running = new Map(); // dosya → söz: aynı dosya iki kez indirilmez

  async function run(url, file, { onProgress, signal, check, maxAgeMs = 0, force = false }) {
    const old = await cachedInfo(file, url);
    const done = (m, extra) => ({ ok: true, file, size: m.size, sha256: m.sha256, cached: false, stale: false, ...extra });
    if (old && !force && maxAgeMs && Date.now() - old.checkedAt < maxAgeMs) return done(old, { cached: true });
    const save = (m) => fs.writeFileSync(metaPath(file), JSON.stringify(m));
    let res;
    try {
      const headers = {};
      if (old && !force) { if (old.etag) headers['If-None-Match'] = old.etag; if (old.lastModified) headers['If-Modified-Since'] = old.lastModified; }
      res = await fetch(url, { headers, signal, cache: 'no-store' });
    } catch (e) {
      if (signal && signal.aborted) return { ok: false, error: 'cancelled' };
      return old ? done(old, { cached: true, stale: true }) : { ok: false, error: 'network', detail: String((e && e.message) || e) };
    }
    if (res.status === 304 && old) { save({ ...old, checkedAt: Date.now() }); return done(old, { cached: true }); }
    if (!res.ok) {
      if (old && res.status >= 500) return done(old, { cached: true, stale: true });
      return { ok: false, error: res.status === 404 ? 'not_found' : 'network', detail: `HTTP ${res.status} ${url}` };
    }
    const etag = res.headers.get('etag'); const lastModified = res.headers.get('last-modified');
    const encoded = !!res.headers.get('content-encoding');
    const total = encoded ? 0 : Number(res.headers.get('content-length')) || 0;
    if (old && !force && total === old.size && ((etag && etag === old.etag) || (!etag && lastModified && lastModified === old.lastModified))) {
      try { await res.body.cancel(); } catch { /* yok */ }
      save({ ...old, checkedAt: Date.now() });
      return done(old, { cached: true });
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const part = `${file}.part`;
    const fd = await fs.promises.open(part, 'w');
    const hash = crypto.createHash('sha256');
    let received = 0; let first = null; let last = 0;
    const fail = async (r) => { await fd.close().catch(() => {}); await fs.promises.rm(part, { force: true }); return r; };
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        const buf = Buffer.from(value);
        if (!first) {
          first = buf;
          const bad = check ? check(first) : null;
          if (bad) { reader.cancel().catch(() => {}); return await fail({ ok: false, error: bad, detail: url }); }
        }
        hash.update(buf);
        await fd.write(buf);
        received += buf.length;
        if (onProgress && Date.now() - last > 100) { last = Date.now(); onProgress({ received, total }); }
      }
    } catch (e) {
      return fail(signal && signal.aborted ? { ok: false, error: 'cancelled' } : { ok: false, error: 'network', detail: String((e && e.message) || e) });
    }
    if ((total && received !== total) || !received) return fail({ ok: false, error: 'incomplete', detail: `${received} / ${total}` });
    await fd.close();
    try { await fs.promises.rename(part, file); } catch (e) { await fs.promises.rm(part, { force: true }); return { ok: false, error: 'write_failed', detail: e.message }; } // çalışan .exe üzerine yazılamaz
    if (onProgress) onProgress({ received, total: received });
    const m = { url, size: received, sha256: hash.digest('hex'), etag, lastModified, checkedAt: Date.now() };
    save(m);
    return done(m);
  }

  return {
    get(url, file, opts = {}) {
      if (running.has(file)) return running.get(file);
      const p = run(url, file, opts).catch((e) => ({ ok: false, error: 'write_failed', detail: String((e && e.message) || e) })).finally(() => running.delete(file));
      running.set(file, p);
      return p;
    },
    cachedInfo,
  };
}

// Çalıştırılabilir dosya denetimi: sunucu hata sayfası (HTML) indirilip çalıştırılmaya kalkılmasın
const isExe = (platform) => (b) => (platform === 'win32' ? (b[0] === 0x4d && b[1] === 0x5a ? null : 'bad_file') : (b.length > 3 && b[0] === 0x7f && b.toString('latin1', 1, 4) === 'ELF' ? null : 'bad_file'));

// Sınama: MPL_SM_MIRROR=http://127.0.0.1:1234 → bütün adresler <ayna>/<sunucu>/<yol> olur
function mirrored(url, mirror = process.env.MPL_SM_MIRROR) {
  if (!mirror) return url;
  const u = new URL(url);
  return `${mirror.replace(/\/$/, '')}/${u.host}${u.pathname}${u.search}`;
}

module.exports = { createDownloader, isExe, mirrored, sha256File };
