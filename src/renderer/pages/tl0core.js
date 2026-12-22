// Araçlar alanı: ortak form parçaları ve pencere açılınca arka planda başlayan işler (çıkışlar, HTTP, imzalama, eklentiler, kumanda)
const TL = (() => {
  const field = (label, el, cls = '') => { const f = h(`<div class="field ${cls}"><label>${esc(label)}</label></div>`); f.appendChild(typeof el === 'string' ? h(el) : el); return f; };
  const input = (value, { type = 'text', ph = '', min, max, step = 'any', cls = '', online = false } = {}) => h(`<input class="input ${cls}" type="${type}" value="${esc(value ?? '')}" placeholder="${esc(ph)}" spellcheck="false" ${type === 'number' ? `step="${step}"` : ''} ${min !== undefined ? `min="${min}"` : ''} ${max !== undefined ? `max="${max}"` : ''} ${online ? 'data-online' : ''}>`);
  const select = (list, value) => { const s = h(`<select class="input">${list.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`); s.value = String(value ?? list[0]?.[0] ?? ''); return s; };
  const sw = (label, on, fn, { online = false } = {}) => { const l = h(`<label class="k-switch"><input type="checkbox" ${on ? 'checked' : ''} ${online ? 'data-online' : ''}><i></i><span>${esc(label)}</span></label>`); l.input = l.querySelector('input'); if (fn) l.input.onchange = () => fn(l.input.checked); return l; };
  const seg = (list, value, fn) => { const s = h(`<div class="seg">${list.map(([v, l]) => `<button type="button" data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div>`); s.set = (v) => { s.value = v; s.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(v))); }; s.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; s.set(b.dataset.v); if (fn) fn(b.dataset.v); }; s.set(value); return s; };
  const row = (...els) => { const r = h('<div class="k-row"></div>'); r.append(...els.filter(Boolean)); return r; };
  const grid = (...els) => { const r = h('<div class="tl-form"></div>'); r.append(...els.filter(Boolean)); return r; };
  const BAUDS = [1200, 4800, 9600, 19200, 38400, 57600, 111100, 115200, 230400, 460800, 500000, 921600, 1500000];
  const baud = (v) => select([...new Set([...BAUDS, Number(v) || 57600])].sort((a, b) => a - b).map((b) => [b, b]), v || 57600);
  // Seri port seçimi: bağlı portlar listelenir
  function port(value) {
    const w = h('<div class="tl-port"></div>'); const s = select([['', '—']], ''); const b = Kit.btn('', { icon: 'refresh', cls: 'ghost sm', title: t('cf.scan') }, () => scan()); w.append(s, b);
    async function scan() { const cur = s.value || value || ''; let l = []; try { l = await window.api.serialPorts(); } catch { /* yok */ } s.innerHTML = ''; const seen = new Set(); for (const p of l || []) { const path = p.path || p; seen.add(path); s.add(new Option(`${path}${p.friendlyName || p.manufacturer ? ` — ${p.friendlyName || p.manufacturer}` : ''}`, path)); } if (cur && !seen.has(cur)) s.add(new Option(cur, cur)); if (!s.options.length) s.add(new Option(t('cf.noPorts'), '')); s.value = cur || s.options[0].value; }
    scan(); w.get = () => s.value; w.sel = s; return w;
  }
  // Hat seçimi (seri / TCP / UDP …). .get() → { type, host, port, path, baud, lan }
  function transport(types, v = {}) {
    const el = h('<div class="tl-form"></div>'); const type = select(types.map((x) => [x, t(`tl.t.${x}`)]), types.includes(v.type) ? v.type : types[0]);
    const host = input(v.host || '127.0.0.1'); const prt = input(v.port ?? 14550, { type: 'number', min: 0, max: 65535, step: 1 }); const pth = port(v.path); const bd = baud(v.baud); const lan = sw(t('tl.lan'), v.lan);
    const F = { host: field(t('tl.host'), host), port: field(t('cf.port'), prt), path: field(t('cf.serialPort'), pth), baud: field(t('cf.baud'), bd), lan: field(t('tl.access'), lan) };
    const show = () => { const k = type.value; const on = { host: ['tcp', 'udp', 'multicast'].includes(k), port: k !== 'serial', path: k === 'serial', baud: k === 'serial', lan: /server$/.test(k) }; for (const x of Object.keys(F)) F[x].classList.toggle('hidden', !on[x]); };
    el.append(field(t('tl.link'), type), ...Object.values(F)); type.onchange = () => { if (type.value === 'multicast' && host.value === '127.0.0.1') { host.value = '239.2.3.1'; prt.value = 6969; } show(); if (el.onchange2) el.onchange2(type.value); }; show();
    el.get = () => ({ type: type.value, host: host.value.trim(), port: Number(prt.value), path: pth.get(), baud: Number(bd.value), lan: lan.input.checked });
    return el;
  }
  const dot = (cls = '') => h(`<i class="tl-dot ${cls}"></i>`);
  const bytes = (n) => formatSize(n || 0);
  const quiet = (ctx, r) => { if (r && r.ok === false) toast(t('pl.failed'), { type: 'err', sub: ctx.err(r) }); return !!(r && r.ok !== false); };
  // Kırmızıya dönen yer: hata kodu → açıklama
  const why = (ctx, code) => ctx.err({ ok: false, error: code });
  // Sayfa tercihleri (yalnız bu bilgisayarda, eşzamanlı okunur)
  const load = (k, def) => { try { const v = JSON.parse(localStorage.getItem(k)); return v === null ? def : v; } catch { return def; } }; const store = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  return { load, store, field, input, select, sw, seg, row, grid, baud, port, transport, dot, bytes, quiet, why };
})();

// Oyun kumandası: tarayıcı Gamepad API'si yalnız pencerede çalışır; ham değerler hizmete yollanır (hesap, gönderim ve güvenlik orada)
const TLPad = (() => {
  const subs = new Set(); let sel = null; let ctx = null; let cur = null; let on = false; let sending = false; let state = {}; const seen = new Set();
  const list = () => [...(navigator.getGamepads ? navigator.getGamepads() : [])].filter((g) => g && g.connected);
  const active = () => list().find((g) => g.id === sel) || null;
  const emit = (e, d) => { for (const f of [...subs]) { try { f(e, d); } catch (x) { console.error(x); } } };
  async function choose(id) { sel = id; TL.store('tl-pad', id || ''); cur = id ? await ctx.svc('tlstick').get(id) : null; emit('config', cur); return cur; }
  function sample(g) { const b = g.buttons.map((x) => x.pressed || x.value > 0.5); const std = g.mapping === 'standard'; const hat = std ? [(b[15] ? 1 : 0) - (b[14] ? 1 : 0), (b[12] ? 1 : 0) - (b[13] ? 1 : 0)] : [0, 0]; return { id: g.id, axes: [...g.axes], values: g.buttons.map((x) => x.value), buttons: b, hat }; }
  async function tick() {
    if (!ctx) return; const g = active();
    if (!g) { const l = list(); if (!sel && l.length) choose(TL.load('tl-pad', '') && l.some((x) => x.id === TL.load('tl-pad', '')) ? TL.load('tl-pad', '') : l[0].id); if (state.had) { state.had = false; ctx.svc('tlstick').lost(); emit('gone'); } return; }
    state.had = true; const s = sample(g); emit('raw', s); if (!cur || sending || (!on && !subs.size)) return; sending = true; try { await ctx.svc('tlstick').input(s); } finally { sending = false; }
  }
  function init(c) {
    ctx = c; setInterval(() => { tick().catch((e) => console.error(e)); }, 50);
    c.onSvc('tlstick', 'state', (s) => { const was = on; on = s.on; emit('state', s); badge(); if (was && !on && s.reason !== 'user') toast(t('tl.stick.released'), { type: 'warn', sub: t(s.reason === 'offline' ? 'tl.stick.lostLink' : 'tl.stick.lostPad'), timeout: 10000 }); });
    c.onSvc('tlstick', 'fn', (r) => { const n = t(`tl.fn.${r.fn}`); if (r.ok) toast(r.mode && r.fn === 'mode' ? `${n}: ${r.mode}` : n, { type: 'ok' }); else toast(n, { type: 'err', sub: c.err(r) }); });
    c.onSvc('tlstick', 'out', (o) => emit('out', o));
  }
  // Devralma sürerken her sayfada görünen işaret
  let mark = null; function badge() { if (on && !mark) { mark = h(`<button type="button" class="tl-live">${icon('swap')}<span>${esc(t('tl.stick.live'))}</span></button>`); mark.onclick = () => Planner.open('tl-stick'); document.body.appendChild(mark); } else if (!on && mark) { mark.remove(); mark = null; } }
  return { init, list, choose, sub: (f) => { subs.add(f); return () => subs.delete(f); }, get on() { return on; }, get id() { return sel; }, get cfg() { return cur; }, set cfg(v) { cur = v; } };
})();

(() => {
  if (new URLSearchParams(location.search).get('solo')) return; // ayrı pencerede ikinci kez başlatılmaz
  const start = async () => {
    const ctx = Planner.makeCtx([]); TLPad.init(ctx);
    const keys = new Set(); const take = (v) => { keys.clear(); for (const p of (v && v.list) || []) if (p.running) for (const k of p.keys) keys.add(k); };
    ctx.onSvc('tlplugins', 'list', take); ctx.onSvc('tlplugins', 'toast', (m) => toast(m.text, { sub: m.file, type: ['ok', 'warn', 'err'].includes(m.kind) ? m.kind : undefined }));
    window.addEventListener('keydown', (e) => { if (!keys.size || e.repeat || e.target.closest('input,textarea,select,[contenteditable]')) return; const base = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key; const c = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', base.toLowerCase()].filter(Boolean).join('+'); if (keys.has(c)) { e.preventDefault(); e.stopPropagation(); ctx.svc('tlplugins').key(c); } }, true);
    ctx.svc('tlsign').restore();
    const o = await ctx.svc('tlout').autostart(); for (const f of (o && o.failed) || []) toast(t('tl.out.autoFail', { n: t(`tl.k.${f.kind}`) }), { type: 'warn', sub: ctx.err({ error: f.error }) });
    const w = await ctx.svc('tlhttp').autostart(); if (w && w.ok === false) toast(t('tl.http.title'), { type: 'warn', sub: ctx.err(w) });
    take(await ctx.svc('tlplugins').autostart());
  };
  const wait = (n) => { if (window.plannerReady && window.plannerReady.then) window.plannerReady.then(start); else if (window.plannerReady) start(); else if (n) setTimeout(() => wait(n - 1), 50); else start(); };
  wait(200);
})();
