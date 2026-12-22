'use strict';

// Kurulum sayfalarının ortak çizim ve canlı veri yardımcıları (globalThis.SuUi)
globalThis.SuUi = (() => {
  // Araç türü: bağlıysa araçtan, değilse bağlantının bilinen türünden
  function kind(v, S) {
    if (v && v.vehicle && v.vehicle !== 'other') return v.vehicle;
    const c = (S && S.connection) || {};
    const k = c.vehicle && c.vehicle !== 'auto' ? c.vehicle : (c.local && c.local.vehicle) || '';
    return k === 'boat' ? 'rover' : k === 'other' ? '' : k;
  }
  // Sayfanın görüneceği araçlar; tür bilinmiyorsa gösterilir. ap: yalnız ArduPilot
  const only = (kinds, { ap = true, params = null } = {}) => (v, S) => {
    if (ap && v && v.firmware === 'px4') return false;
    const k = kind(v, S);
    if (k && kinds && !kinds.includes(k)) return false;
    if (params && S && S.params && S.params.size > 50 && !params.some((n) => S.params.has(n))) return false;
    return true;
  };
  const kindOf = (ctx) => kind(ctx.vehicle, Planner.S);

  // ---- Canlı kanallar ----
  const grab = (f, key, n) => { const out = []; for (let i = 1; i <= n; i++) { const v = f[key(i)]; out.push(v === undefined || v === 65535 ? 0 : v); } return out; };
  function rcLive(ctx, fn, opts) {
    let full = false;
    ctx.onMessage(['RC_CHANNELS', 'RC_CHANNELS_RAW'], (m) => {
      if (m.name === 'RC_CHANNELS') { full = true; fn(grab(m.fields, (i) => `chan${i}_raw`, 18)); } else if (!full) fn(grab(m.fields, (i) => `chan${i}_raw`, 8));
    }, opts);
    if (ctx.tm.rc && ctx.tm.rc.length) fn(ctx.tm.rc);
  }
  function servoLive(ctx, fn) {
    const all = Array(32).fill(0);
    ctx.onMessage('SERVO_OUTPUT_RAW', (m) => { const o = m.fields.port === 1 ? 16 : 0; grab(m.fields, (i) => `servo${i}_raw`, 16).forEach((v, i) => { all[o + i] = v; }); fn(all); });
    if (ctx.tm.servo && ctx.tm.servo.length) { ctx.tm.servo.forEach((v, i) => { all[i] = v; }); fn(all); }
  }

  // Kanal çubuğu: canlı değer + en küçük/büyük/orta işaretleri
  function bar(label, { lo = 800, hi = 2200 } = {}) {
    const el = h(`<div class="su-bar"><span class="su-bl">${label}</span><div class="su-tr"><u></u><i></i><b></b></div><output>—</output></div>`);
    const x = (v) => `${Math.min(100, Math.max(0, (v - lo) / (hi - lo) * 100))}%`;
    const i = el.querySelector('.su-tr i'); const u = el.querySelector('u'); const b = el.querySelector('.su-tr b'); const o = el.querySelector('output');
    el.set = (v) => { const on = v > 0; el.classList.toggle('off', !on); i.style.width = on ? x(v) : '0'; o.textContent = on ? v : '—'; };
    el.range = (a, c, trim) => { const good = a !== null && c !== null && a !== undefined && c !== undefined && c >= a; u.style.display = good ? '' : 'none'; if (good) { u.style.insetInlineStart = x(a); u.style.width = `calc(${x(c)} - ${x(a)})`; } b.style.display = trim ? '' : 'none'; if (trim) b.style.insetInlineStart = x(trim); };
    el.range(null, null, 0);
    return el;
  }

  // ---- Üstten gövde çizimi ----
  // motors: [{ n, testOrder, x (ileri), y (sağ), dir }]
  function frameSvg(motors, { labels = true, letters = false, active = null, cls = '' } = {}) {
    const S = 74; const seen = new Map();
    const pts = motors.map((m) => { const k = `${m.x.toFixed(2)},${m.y.toFixed(2)}`; const c = seen.get(k) || 0; seen.set(k, c + 1); return { ...m, px: m.y * S, py: -m.x * S, stack: c }; });
    const r = motors.length > 8 ? 17 : 22;
    const arms = pts.filter((p) => !p.stack).map((p) => `<line x1="0" y1="0" x2="${p.px}" y2="${p.py}"/>`).join('');
    const rot = pts.map((p) => {
      const cx = p.px + p.stack * 13; const cy = p.py + p.stack * 13; const cw = p.dir === 'cw'; const a = r - 4;
      const arrow = p.dir ? `<path class="su-dir" d="M ${cx - a * 0.8} ${cy - a * 0.6} A ${a} ${a} 0 0 1 ${cx + a * 0.8} ${cy - a * 0.6}"/><path class="su-tip" d="${cw ? `M ${cx + a * 0.8 + 3.5} ${cy - a * 0.6 - 4} l -1 8 l -7 -3 z` : `M ${cx - a * 0.8 - 3.5} ${cy - a * 0.6 - 4} l 1 8 l 7 -3 z`}"/>` : '';
      const L2 = letters ? String.fromCharCode(64 + p.testOrder) : p.n;
      return `<g class="su-mot ${p.dir || 'nodir'} ${active !== null && active === p.testOrder ? 'on' : ''}" data-m="${p.testOrder}"><circle cx="${cx}" cy="${cy}" r="${r}"/>${arrow}${labels ? `<text x="${cx}" y="${cy + 6}">${L2}</text>` : ''}</g>`;
    }).join('');
    const ext = 114;
    return `<svg class="su-frame ${cls}" viewBox="${-ext} ${-ext} ${ext * 2} ${ext * 2}" aria-hidden="true"><g class="su-arms">${arms}</g><rect class="su-hub" x="-15" y="-19" width="30" height="38" rx="9"/><path class="su-nose" d="M 0 -31 l 8 13 l -16 0 z"/>${rot}</svg>`;
  }

  // ---- Üç boyutlu araç çizimi (izometrik SVG): roll/pitch/yaw radyan ----
  function craftSvg(roll, pitch, yaw = 0, { cls = '' } = {}) {
    const cr = Math.cos(roll); const sr = Math.sin(roll); const cp = Math.cos(pitch); const sp = Math.sin(pitch); const cy = Math.cos(yaw); const sy = Math.sin(yaw);
    const R = ([x, y, z]) => [cp * cy * x + (sr * sp * cy - cr * sy) * y + (cr * sp * cy + sr * sy) * z, cp * sy * x + (sr * sp * sy + cr * cy) * y + (cr * sp * sy - sr * cy) * z, -sp * x + sr * cp * y + cr * cp * z];
    // Kamera: arkadan sağ üstten
    const A = -0.62; const E = 0.5; const ca = Math.cos(A); const sa = Math.sin(A); const ce = Math.cos(E); const se = Math.sin(E);
    const view = ([n, e, d]) => { const rx = e * ca + n * sa; const fw = n * ca - e * sa; return [rx * 78, (d * ce - fw * se) * 78, fw * ce + d * se]; };
    const poly = (pts, c, raw) => { const q = pts.map((p) => view(raw ? p : R(p))); return { z: q.reduce((s, p) => s + p[2], 0) / q.length, s: `<polygon class="${c}" points="${q.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}"/>` }; };
    const disc = (x, y, z, r, c, raw) => poly(Array.from({ length: 22 }, (_, i) => [x + r * Math.cos(i / 22 * 6.2832), y + r * Math.sin(i / 22 * 6.2832), z]), c, raw);
    const box = (x0, x1, y0, y1, z0, z1, c) => [[[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], [[x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]], [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]].map((f, i) => poly(f, `${c} f${i}`));
    const parts = [...box(-0.42, 0.42, -0.2, 0.2, -0.1, 0.12, 'su-body'), poly([[0.46, -0.16, 0], [0.8, 0, 0], [0.46, 0.16, 0]], 'su-nose')];
    for (const [x, y] of [[0.62, 0.62], [0.62, -0.62], [-0.62, 0.62], [-0.62, -0.62]]) { parts.push(poly([[x * 0.3, y * 0.3 - 0.03, 0], [x * 0.3, y * 0.3 + 0.03, 0], [x, y + 0.03, 0], [x, y - 0.03, 0]], 'su-arm')); parts.push(disc(x, y, -0.08, 0.32, 'su-prop')); }
    for (const y of [-0.22, 0.22]) parts.push(poly([[-0.34, y, 0.34], [0.34, y, 0.34], [0.34, y, 0.3], [-0.34, y, 0.3]], 'su-arm'), poly([[-0.2, y, 0.1], [-0.16, y, 0.1], [-0.16, y, 0.32], [-0.2, y, 0.32]], 'su-arm'), poly([[0.2, y, 0.1], [0.16, y, 0.1], [0.16, y, 0.32], [0.2, y, 0.32]], 'su-arm'));
    parts.sort((a, b) => b.z - a.z);
    return `<svg class="su-craft ${cls}" viewBox="-105 -100 210 205" aria-hidden="true">${disc(0, 0, 0.98, 1, 'su-ground', true).s}${parts.map((p) => p.s).join('')}</svg>`;
  }

  // ---- Kapsama küresi (80 bölüm) ----
  function globe(el) {
    const tris = SuLogic.geodesic();
    const cv = h('<canvas class="su-globe"></canvas>'); el.appendChild(cv);
    let bits = null; let dir = null; let pts = null; let a = 0;
    function draw() {
      const w = cv.clientWidth; if (!w) return;
      const dpr = window.devicePixelRatio || 1; if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = cv.width; }
      const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, w);
      const c = w / 2; const r = c * 0.9; const ca = Math.cos(a); const sa = Math.sin(a); const ce = Math.cos(0.4); const se = Math.sin(0.4);
      const pr = ([x, y, z]) => { const X = x * ca - y * sa; const Y = x * sa + y * ca; const Zu = -z; return [c + X * r, c - (Zu * ce - Y * se * -1 * -1) * r, -(Y * ce) + Zu * se]; };
      const col = { on: Kit.css('--accent'), line: Kit.css('--border-strong'), txt: Kit.css('--text-3'), warn: Kit.css('--warn') };
      if (bits) {
        for (const front of [false, true]) tris.forEach((t3, i) => {
          const q = t3.map(pr); const z = (q[0][2] + q[1][2] + q[2][2]) / 3; if ((z > 0) !== front) return;
          g.beginPath(); q.forEach((p, k) => (k ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.closePath();
          if (bits[i]) { g.globalAlpha = front ? 0.75 : 0.18; g.fillStyle = col.on; g.fill(); }
          g.globalAlpha = front ? 0.9 : 0.25; g.strokeStyle = col.line; g.lineWidth = 1; g.stroke();
        });
      } else { g.strokeStyle = col.line; g.beginPath(); g.arc(c, c, r, 0, 7); g.stroke(); }
      if (pts) { g.fillStyle = col.on; for (const p of pts) { const q = pr(p); g.globalAlpha = q[2] > 0 ? 0.9 : 0.25; g.fillRect(q[0] - 1, q[1] - 1, 2.4, 2.4); } }
      if (dir) { const q = pr(dir); g.globalAlpha = q[2] > 0 ? 1 : 0.4; g.strokeStyle = g.fillStyle = col.warn; g.lineWidth = 2; g.beginPath(); g.moveTo(c, c); g.lineTo(q[0], q[1]); g.stroke(); g.beginPath(); g.arc(q[0], q[1], 4.5, 0, 7); g.fill(); }
      g.globalAlpha = 1;
    }
    return { el: cv, set(o) { if ('bits' in o) bits = o.bits; if ('dir' in o) dir = o.dir; if ('pts' in o) pts = o.pts; draw(); }, tick() { a += 0.03; draw(); } };
  }

  // Onay sorusu: confirmBox'tan farkı, tehlikeli olmayan işlerde nötr, tehlikelilerde uyarı simgesi
  const ask = (title, html, { okText, danger = false } = {}) => openModal({ title, iconName: danger ? 'alert' : 'info', body: `<div class="su-ask">${html}</div>`, buttons: [{ label: t('common.giveUp'), value: false }, { label: okText, cls: danger ? 'primary danger-primary' : 'primary', value: true }] });

  // Yeniden başlatma düğmesi ve sorusu
  async function askReboot(ctx) {
    if (!(await ask(t('pl.rebootFc'), esc(t('pl.rebootMsg')), { okText: t('pl.rebootFc') }))) return false;
    return Kit.done(await ctx.call('reboot'));
  }
  const rebootBtn = (ctx) => Kit.btn(t('pl.rebootFc'), { icon: 'refresh', cls: 'sm', online: true }, () => askReboot(ctx));

  // [[ad, değer]…] sırayla yazar; araçta olmayanlar atlanır → { ok, written, failed: [ad] }
  async function writeAll(ctx, list, onStep) {
    const failed = []; let written = 0;
    for (const [n, v] of list) {
      if (!ctx.hasParam(n)) continue;
      const cur = ctx.param(n);
      if (cur !== undefined && Math.abs(cur - v) <= 1e-6 * Math.max(1, Math.abs(v))) { written++; if (onStep) onStep(n, true); continue; }
      const r = await ctx.setParam(n, v);
      if (r.ok) written++; else failed.push(n);
      if (onStep) onStep(n, r.ok);
      if (!r.ok && ['not_connected', 'disconnected'].includes(r.error)) break;
    }
    return { ok: !failed.length, written, failed };
  }
  function wrote(r) {
    if (r.ok) toast(t('pl.wroteN', { n: r.written }), { type: 'ok' }); else toast(t('pl.failed'), { type: 'err', sub: r.failed.join(', ') });
    return r.ok;
  }
  const link = (url) => { const b = h(`<button type="button" class="btn ghost sm">${icon('open')}<span>${esc(t('su.docs'))}</span></button>`); b.onclick = () => window.api.openUrl(url); return b; };

  // 'calibration' olayının metni: araçtan gelen cümle ya da hata kodunun karşılığı
  const calText = (e) => (!e.text ? '' : /^[a-z_]+$/.test(e.text) ? tOpt(`pl.err.${e.text}`, '') : e.text);
  // Kısa kalibrasyonlar (jiroskop, barometre, seviye…) ve PX4 yönergeleri için küçük panel
  function calPanel(ctx, el, k) {
    const box = h('<div class="su-cal hidden"><div class="su-prog"><i></i></div><p></p></div>'); el.appendChild(box);
    ctx.on('calibration', (e) => {
      if (e.kind !== k) return;
      const end = ['done', 'failed', 'cancelled'].includes(e.state);
      box.classList.remove('hidden'); box.dataset.s = e.state;
      if (Number.isFinite(e.percent)) box.querySelector('i').style.width = `${e.percent}%`; else if (e.state === 'done') box.querySelector('i').style.width = '100%';
      const tx = calText(e);
      if (tx || end) box.querySelector('p').textContent = tx || t(e.state === 'done' ? 'pl.done' : e.state === 'cancelled' ? 'su.cancelled' : 'pl.failed');
    });
    return box;
  }

  // Sayfa kabuğu: çevrimdışı uyarısı, parametre listesi yenilenince yeniden kurulum.  ctx.refresh(): sonradan eklenen denetimler için
  const mount = (id, fn) => (el, ctx) => {
    const root = h('<div class="su"></div>'); el.appendChild(root);
    ctx.refresh = Kit.needOnline(ctx, root);
    ctx.on('paramlist', () => Planner.open(id, ctx.arg));
    const ret = fn(root, ctx);
    ctx.refresh();
    return ret;
  };
  // Araçta bulunan parametrelerin alanları; hiçbiri yoksa false
  function fields(ctx, el, names, opt = {}) {
    let any = false;
    for (const x of names) { const o = typeof x === 'string' ? { name: x } : x; if (!ctx.hasParam(o.name)) continue; any = true; el.appendChild(Kit.paramField(ctx, o.name, { ...opt, ...o })); }
    return any;
  }
  const fieldCard = (ctx, o, names, opt) => { const c = Kit.card(o); return fields(ctx, c.body, names, opt) ? c : null; };
  const grid = (...els) => { const g = h('<div class="k-grid"></div>'); els.filter(Boolean).forEach((e) => g.appendChild(e)); return g; };
  const missing = () => Kit.note(t('pl.noParams'), { icon: 'alert' });

  return { mount, fields, fieldCard, grid, missing, kind, kindOf, only, rcLive, servoLive, bar, frameSvg, craftSvg, globe, ask, askReboot, rebootBtn, writeAll, wrote, link, calPanel, calText };
})();
