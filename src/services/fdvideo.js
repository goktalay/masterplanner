'use strict';

// HUD arkasındaki ağ videosu: kaynağı ana süreç açar, tam JPEG kareleri 'frame' olayıyla pencereye verir (kareler
// böylece HUD tuvaline çizilir; kayıt ve anlık görüntü çalışır).
//   http(s)://…  MJPEG (multipart) akışı ya da tek JPEG (yinelenerek okunur)
//   rtsp(s)/rtmp/udp/tcp/srt://…  bilgisayarda kurulu ffmpeg varsa onunla MJPEG'e çevrilir (yoksa { error: 'no_ffmpeg' })
// Kaynakta GStreamer boru hattı yazılabiliyordu; keyfî komut çalıştırmamak için yalnız adres kabul edilir.

const { spawn } = require('child_process');
const { JpegSplitter } = require('../renderer/pages/fd-core.js');

const HTTP = /^https?:\/\/[^\s]+$/i;
const STREAM = /^(rtsps?|rtmps?|udp|tcp|srt|rtp):\/\/[^\s]+$/i;
const MIN_GAP = 40; // en çok 25 kare/sn
const kind = (url) => (HTTP.test(url) ? 'http' : STREAM.test(url) ? 'ffmpeg' : null);
const ffmpegArgs = (url) => ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', 'nobuffer', '-flags', 'low_delay', ...(/^rtsp/i.test(url) ? ['-rtsp_transport', 'tcp'] : []), '-i', url, '-an', '-sn', '-r', '25', '-vf', 'scale=w=min(1280\\,iw):h=-2', '-c:v', 'mjpeg', '-q:v', '5', '-f', 'image2pipe', 'pipe:1'];

function create(ctx, { run = spawn } = {}) {
  let cur = null; // { stop() }

  function stop() { if (cur) { const c = cur; cur = null; c.stop(); } return { ok: true }; }

  function sink(token) {
    const split = new JpegSplitter(); let last = 0;
    return (chunk) => {
      if (cur !== token) return 0;
      const frames = split.push(chunk);
      const now = Date.now();
      if (frames.length && now - last >= MIN_GAP) { last = now; ctx.emit('frame', frames[frames.length - 1]); }
      return frames.length;
    };
  }

  async function http(url, token) {
    const ac = new AbortController();
    token.stop = () => ac.abort();
    const push = sink(token);
    let r;
    try { r = await ctx.fetch(url, { signal: ac.signal, cache: 'no-store' }); } catch (e) { return { ok: false, error: 'connect_failed', detail: e.message }; }
    if (!r.ok || !r.body) { ac.abort(); return { ok: false, error: 'connect_failed', detail: `HTTP ${r.status}` }; }
    const type = r.headers.get('content-type') || '';
    if (!/multipart|image\/jpe?g|octet-stream/i.test(type)) { ac.abort(); return { ok: false, error: 'not_video', detail: type }; }
    const single = /image\/jpe?g/i.test(type);
    (async () => {
      try {
        for (;;) {
          const rd = r.body.getReader();
          for (;;) { const { done, value } = await rd.read(); if (done || cur !== token) break; push(value); }
          if (!single || cur !== token) break;
          await new Promise((ok) => setTimeout(ok, 200));
          r = await ctx.fetch(url, { signal: ac.signal, cache: 'no-store' });
        }
      } catch { /* kesildi */ }
      if (cur === token) { cur = null; ctx.emit('ended', {}); }
    })();
    return { ok: true };
  }

  function ffmpeg(url, token) {
    return new Promise((resolve) => {
      let answered = false; let err = '';
      const answer = (r) => { if (!answered) { answered = true; clearTimeout(timer); resolve(r); } };
      const p = run('ffmpeg', ffmpegArgs(url), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const push = sink(token);
      const timer = setTimeout(() => { answer({ ok: false, error: 'timeout', detail: err }); if (cur === token) stop(); }, 15000);
      token.stop = () => { p.kill('SIGKILL'); answer({ ok: false, error: 'cancelled' }); };
      p.on('error', (e) => { if (cur === token) cur = null; answer({ ok: false, error: e.code === 'ENOENT' ? 'no_ffmpeg' : 'connect_failed', detail: e.message }); });
      p.stdout.on('data', (d) => { if (push(d)) answer({ ok: true }); });
      p.stderr.on('data', (d) => { err = (err + d).slice(-400); });
      p.on('close', () => { const was = cur === token; if (was) cur = null; if (!answered) answer({ ok: false, error: 'connect_failed', detail: err.trim() }); else if (was) ctx.emit('ended', { detail: err.trim() }); });
    });
  }

  return {
    methods: {
      async start(url) {
        stop();
        const u = String(url || '').trim(); const k = kind(u);
        if (!k) return { ok: false, error: 'bad_url' };
        const token = { stop() {} };
        cur = token;
        const r = await (k === 'http' ? http(u, token) : ffmpeg(u, token));
        if (!r.ok && cur === token) cur = null;
        return r;
      },
      stop,
    },
    dispose: stop,
  };
}

module.exports = { name: 'fdvideo', create, kind, ffmpegArgs };
