'use strict';

// SiK telsiz (Mission Planner: SikRadio / Radio): yerel + uzak ayarlar, RSSI, terminal, yazılım
(() => {
  const { G, done, field, row, portPicker, openWith, progress, tabs } = HwUi;
  const REQUIRED = new Set(['AIR_SPEED', 'NETID', 'ECC', 'MAVLINK', 'MIN_FREQ', 'MAX_FREQ', 'NUM_CHANNELS', 'MAX_WINDOW', 'ENCRYPTION_LEVEL']);
  const PRESETS = { mavlink: { MAVLINK: 1, MAX_WINDOW: 131 }, lowlatency: { MAVLINK: 2, MAX_WINDOW: 33 } };
  Planner.page({
    id: 'hw-radio', section: 'setup', order: 200, icon: 'signal', title: 'hw.radio', desc: 'hw.radioD', group: G,
    mount(el, ctx) {
      const svc = ctx.svc('hwradio'); let st = { open: false, mode: 'closed' }; let data = null; const edit = { local: {}, remote: {}, localKey: null, remoteKey: null };
      const prog = progress(); const pp = portPicker(ctx, { key: 'sik', baud: 57600 });
      const conn = Kit.btn(t('hw.connect'), { icon: 'link', cls: 'primary' }, async () => { if (st.open) { await svc.close(); return; } const v = pp.value(); done(await openWith(svc, v.path, () => svc.open(v)), null); });
      const top = Kit.card({}); top.body.appendChild(pp); pp.appendChild(field('\u00a0', conn)); el.append(top, prog);

      // ---- Ayarlar ----
      const values = (side) => Object.fromEntries((data && data[side] ? data[side].settings : []).map((s) => [s.name, edit[side][s.name] ?? s.value]));
      const changes = (side) => (data && data[side] ? data[side].settings : []).filter((s) => edit[side][s.name] !== undefined && edit[side][s.name] !== s.value).map((s) => ({ name: s.name, reg: s.reg, value: edit[side][s.name] }));
      const setEdit = (side, name, v) => { const s = data[side] && data[side].settings.find((x) => x.name === name); if (!s || s.readonly || !Number.isFinite(v)) return; edit[side][name] = v; };
      function ctl(side, s) {
        const cur = edit[side][s.name] ?? s.value; const set = (v) => { setEdit(side, s.name, Number(v)); mark(); };
        if (s.readonly) return h(`<output>${esc(s.value)}</output>`);
        if (s.mavlink) return HwUi.select([[0, t('hw.r.raw')], [1, 'MAVLink'], [2, t('hw.r.lowlat')]], cur, set);
        if (s.options) return HwUi.select(s.options.map((o) => [o.value, o.label]), cur, set);
        if (s.flag) { const x = HwUi.toggle('', cur === 1, (on) => set(on ? 1 : 0)); return x; }
        return HwUi.input(cur, set, `type="number" ${s.min !== undefined ? `min="${s.min}" max="${s.max}"` : ''} step="${s.step || 1}"`);
      }
      const setBox = h('<div></div>'); let saveBtn = null;
      const mark = () => {
        const n = changes('local').length + changes('remote').length + (edit.localKey ? 1 : 0) + (edit.remoteKey ? 1 : 0);
        if (saveBtn) { saveBtn.querySelector('span').textContent = t('pl.writeN', { n }); saveBtn.disabled = !n; }
        setBox.querySelectorAll('tr[data-n]').forEach((tr) => { const nme = tr.dataset.n; const a = values('local')[nme]; const b = values('remote')[nme]; tr.classList.toggle('dirty', edit.local[nme] !== undefined && changes('local').some((c) => c.name === nme) || changes('remote').some((c) => c.name === nme)); tr.classList.toggle('odd', REQUIRED.has(nme) && a !== undefined && b !== undefined && a !== b); });
      };
      function paintSettings() {
        setBox.innerHTML = ''; saveBtn = null;
        const read = Kit.btn(t('hw.r.load'), { icon: 'download', cls: data ? '' : 'primary' }, load); read.disabled = !st.open;
        const imp = Kit.btn(t('hw.r.import'), { icon: 'folder' }, async () => { const r = await svc.importFile(); if (!done(r, null)) return; for (const side of ['local', 'remote']) for (const [n, v] of Object.entries(r.values)) if (n === 'AESKEY') { if (data[side] && data[side].key !== null) edit[`${side}Key`] = v; } else if (n !== 'FORMAT') setEdit(side, n, v); paintSettings(); });
        if (!data) { setBox.append(row(read)); return; }
        saveBtn = Kit.btn(t('pl.writeN', { n: 0 }), { icon: 'upload', cls: 'primary' }, save);
        const copy = Kit.btn(t('hw.r.copy'), { icon: 'copy', title: t('hw.r.copyD') }, () => { const a = values('local'); for (const n of REQUIRED) if (a[n] !== undefined) setEdit('remote', n, a[n]); const k = edit.localKey || (data.local && data.local.key); if (k && data.remote && data.remote.key !== null && k !== data.remote.key) edit.remoteKey = k; paintSettings(); });
        const preset = (id, label) => Kit.btn(label, { icon: 'check' }, () => { for (const side of ['local', 'remote']) if (data[side]) for (const [n, v] of Object.entries(PRESETS[id])) setEdit(side, n, v); paintSettings(); });
        const more = Kit.btn(t('hw.more'), { icon: 'chevronDown' }, (b) => { const r = b.getBoundingClientRect(); contextMenu(r.left, r.bottom + 4, [
          { label: t('hw.r.export'), icon: 'hdd', action: async () => done(await svc.exportFile(Object.entries(values('local')).map(([name, value]) => ({ name, value })), edit.localKey || data.local.key)) },
          { label: t('hw.r.restartL'), icon: 'refresh', action: () => act(() => svc.restart(false)) }, ...(data.remote ? [{ label: t('hw.r.restartR'), icon: 'refresh', action: () => act(() => svc.restart(true)) }] : []),
          { label: t('hw.r.fsL'), icon: 'flag', action: () => act(() => svc.failsafe(false)) }, ...(data.remote ? [{ label: t('hw.r.fsR'), icon: 'flag', action: () => act(() => svc.failsafe(true)) }] : []),
          { label: t('hw.factory'), icon: 'undo', danger: true, action: async () => { if (await confirmBox(t('hw.factory'), esc(t(data.remote ? 'hw.r.resetBoth' : 'hw.factoryQ')), { okText: t('hw.factory'), danger: true })) { if (await act(() => svc.reset(!!data.remote))) { data = null; paintSettings(); } } } }]); });
        const undo = Kit.btn(t('pl.revert'), { icon: 'undo' }, () => { Object.assign(edit, { local: {}, remote: {}, localKey: null, remoteKey: null }); paintSettings(); });
        const names = [...new Set(['local', 'remote'].flatMap((s) => (data[s] ? data[s].settings.map((x) => x.name) : [])))];
        const head = (side) => { const d = data[side]; return d ? `<b>${esc(t(side === 'local' ? 'hw.r.local' : 'hw.r.remote'))}</b><small>${esc(d.version)}${d.boardName ? ` · ${esc(d.boardName)}` : ''}${d.freq ? ` · ${d.freq} MHz` : ''}</small>` : `<b>${esc(t('hw.r.remote'))}</b><small>${esc(t('hw.r.noRemote'))}</small>`; };
        const tb = h(`<div class="k-table hw-regs"><table><thead><tr><th></th><th>${head('local')}</th><th>${head('remote')}</th></tr></thead><tbody></tbody></table></div>`); const body = tb.querySelector('tbody');
        for (const n of names) {
          const s = ['local', 'remote'].map((x) => data[x] && data[x].settings.find((y) => y.name === n)); const reg = (s[0] || s[1]).reg;
          const tr = h(`<table><tbody><tr data-n="${esc(n)}"><td><b>${esc(tOpt(`hw.s.${n}`, n))}</b> <code>${esc(reg)} ${esc(n)}</code><p>${esc(tOpt(`hw.sh.${n}`, ''))}</p></td><td></td><td></td></tr></tbody></table>`).querySelector('tr');
          ['local', 'remote'].forEach((side, i) => { if (s[i]) tr.children[i + 1].appendChild(ctl(side, s[i])); }); body.appendChild(tr);
        }
        if ((data.local && data.local.key !== null) || (data.remote && data.remote.key !== null)) {
          const tr = h(`<table><tbody><tr><td><b>${esc(t('hw.s.AESKEY'))}</b><p>${esc(t('hw.sh.AESKEY'))}</p></td><td></td><td></td></tr></tbody></table>`).querySelector('tr');
          ['local', 'remote'].forEach((side, i) => { if (!data[side] || data[side].key === null) return; const inp = HwUi.input(edit[`${side}Key`] ?? data[side].key, (v) => { const k = v.trim().toUpperCase(); if (!/^[0-9A-F]*$/.test(k)) { inp.classList.add('invalid'); return; } inp.classList.remove('invalid'); const lv = values(side).ENCRYPTION_LEVEL; const s = data[side].settings.find((x) => x.name === 'ENCRYPTION_LEVEL'); const o = s && s.options && s.options.find((x) => x.value === lv); const m = o && /(\d+)b/.exec(o.label); const len = m ? Number(m[1]) / 4 : 32; edit[`${side}Key`] = k ? k.padEnd(len, '0').slice(0, len) : null; inp.value = edit[`${side}Key`] ?? data[side].key; mark(); }); inp.className = 'input mono';
            const gen = Kit.btn('', { icon: 'key', title: t('hw.r.genKey') }, () => { inp.value = [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join(''); inp.onchange(); }); tr.children[i + 1].appendChild(row(inp, gen)); });
          body.appendChild(tr);
        }
        setBox.append(h('<div class="hw-bar"></div>')); setBox.firstChild.append(saveBtn, undo, copy, preset('mavlink', t('hw.r.std')), preset('lowlatency', t('hw.r.low')), imp, read, more); if (!data.remote) copy.disabled = true;
        setBox.append(tb); mark();
      }
      const act = async (fn) => { const r = await fn(); prog.hide(); return done(r); };
      async function load() { prog.set(t('hw.reading')); const r = await svc.load(); prog.hide(); if (!done(r, null)) return; data = r; Object.assign(edit, { local: {}, remote: {}, localKey: null, remoteKey: null }); if (!data.remote) toast(t('hw.r.noRemote'), { type: 'warn' }); paintSettings(); }
      async function save() { const v = values('local'); const w = values('remote'); if (v.MIN_FREQ > v.MAX_FREQ || w.MIN_FREQ > w.MAX_FREQ) { done({ ok: false, error: 'hw_freq' }); return; }
        prog.set(t('hw.writing')); const r = await svc.save({ local: changes('local'), remote: changes('remote'), localKey: edit.localKey, remoteKey: edit.remoteKey }); prog.hide(); if (done(r)) { await new Promise((x) => setTimeout(x, 1500)); await load(); } }

      // ---- Sinyal ----
      let chart = null; let live = null; let rssiBtn = null;
      const mountRssi = (b) => {
        live = HwUi.stats([['rssi', t('hw.r.rssiL'), ''], ['rem', t('hw.r.rssiR'), ''], ['noise', t('hw.r.noiseL'), ''], ['remn', t('hw.r.noiseR'), ''], ['ecc', 'ECC', ''], ['temp', t('hw.temp'), '°C']]); const box = h('<div></div>'); const c = Kit.card({ title: t('hw.r.rssi'), icon: 'chart' }); const info = h('<small class="hw-dim"></small>');
        rssiBtn = Kit.btn(t('hw.start'), { icon: 'play', cls: 'primary' }, async () => { if (st.mode === 'rssi') { await svc.stopStream(); return; } const r = await svc.rssiStart(); if (done(r, null)) { chart.clear(); info.textContent = r.file; } });
        c.body.append(row(rssiBtn, info), h('<div class="hw-gap"></div>'), live, box); b.appendChild(c);
        chart = new Kit.Chart(box, { window: 60, height: 300, yMin: 0 }); [['rssi', 'hw.r.rssiL'], ['rem', 'hw.r.rssiR'], ['noise', 'hw.r.noiseL'], ['remn', 'hw.r.noiseR']].forEach(([key, k]) => chart.addSeries({ key, name: t(k) }));
        paint();
      };
      ctx.onSvc('hwradio', 'rssi', (r) => { if (!chart) return; const x = { rssi: r.rssi, rem: r.remRssi, noise: r.noise, remn: r.remNoise }; for (const [k, v] of Object.entries(x)) { live.set(k, v); chart.push(k, r.t, v); } live.set('ecc', r.ecc ?? '—'); live.set('temp', r.temp ?? '—'); });
      // Bağlı planner'ın telsiz bildirimi (RADIO_STATUS): port açmadan canlı görünür
      (() => { let s = null; ctx.onMessage(['RADIO_STATUS', 'RADIO'], ({ fields: f }) => { if (!s) { s = HwUi.stats([['rssi', t('hw.r.rssiL'), ''], ['remrssi', t('hw.r.rssiR'), ''], ['noise', t('hw.r.noiseL'), ''], ['remnoise', t('hw.r.noiseR'), ''], ['txbuf', t('hw.r.txbuf'), '%'], ['rxerrors', t('hw.r.rxerr'), '']]); const c = Kit.card({ title: t('hw.r.link'), icon: 'signal' }); c.body.appendChild(s); el.insertBefore(c, tb); } for (const k of Object.keys(s.items)) s.set(k, f[k]); }); })();

      // ---- Terminal ----
      let out = null; let termBtn = null; let line = null; const hist = []; let hi = 0;
      const mountTerm = (b) => {
        const c = Kit.card({ title: t('hw.r.term'), icon: 'terminal' }); out = h('<pre class="hw-term"></pre>'); line = h('<input class="input mono" spellcheck="false" placeholder="ATI5">');
        termBtn = Kit.btn(t('hw.start'), { icon: 'play', cls: 'primary' }, async () => { if (st.mode === 'terminal') await svc.stopStream(); else done(await svc.termStart(), null); });
        line.onkeydown = async (e) => { if (e.key === 'ArrowUp' && hi > 0) line.value = hist[--hi]; else if (e.key === 'ArrowDown' && hi < hist.length) line.value = hist[++hi] || ''; else if (e.key === 'Enter' && line.value) { const v = line.value; hist.push(v); hi = hist.length; line.value = ''; done(await svc.termSend(v), null); } };
        c.body.append(row(termBtn, ...['ATI', 'ATI5', 'ATI7', 'RTI', 'RTI5'].map((x) => { const q = Kit.btn(x, { cls: 'sm' }, () => (st.mode === 'terminal' ? svc.termSend(x) : null)); q.dataset.term = '1'; return q; })), out, line); b.appendChild(c); paint();
      };
      ctx.onSvc('hwradio', 'term', (s) => { if (!out) return; out.textContent = (out.textContent + s.replace(/\r/g, '')).slice(-60000); out.scrollTop = out.scrollHeight; });

      // ---- Yazılım ----
      const mountFw = (b) => {
        const c = Kit.card({ title: t('hw.fw'), icon: 'download', note: t('hw.r.fwD') });
        const go = (src, label, ic, cls = '') => { const x = Kit.btn(label, { icon: ic, cls }, async () => { if (!(await confirmBox(t('hw.fw'), esc(t('hw.r.fwQ')), { okText: label }))) return; const r = await svc.flash({ source: src }); prog.hide(); if (done(r, r && r.ok ? t('hw.fwDone', { name: `${r.name} → ${r.board}` }) : '')) { data = null; paintSettings(); } }); x.dataset.open = '1'; return x; };
        const stop = Kit.btn(t('common.cancel'), { icon: 'x' }, () => svc.cancel());
        c.body.append(row(go('stable', t('hw.fwLatest'), 'download', 'primary'), go('beta', t('hw.fwBeta'), 'flask'), go('file', t('hw.fwFile'), 'folder'), stop), h(`<ul class="hw-list"><li>${esc(t('hw.r.led1'))}</li><li>${esc(t('hw.r.led2'))}</li><li>${esc(t('hw.r.led3'))}</li><li>${esc(t('hw.r.led4'))}</li></ul>`)); b.appendChild(c); paint();
      };
      ctx.onSvc('hwradio', 'progress', (p) => { if (p.stage === 'done') prog.hide(); else prog.set(t(`hw.st.${p.stage}`), p.ratio); });

      const tb = tabs([{ id: 'set', label: t('hw.settings'), mount: (b) => { b.appendChild(setBox); paintSettings(); } }, { id: 'rssi', label: t('hw.r.rssi'), mount: mountRssi }, { id: 'term', label: t('hw.r.term'), mount: mountTerm }, { id: 'fw', label: t('hw.fw'), mount: mountFw }], { key: 'hw.radio.tab' });
      el.appendChild(tb);
      function paint() {
        conn.innerHTML = `${icon(st.open ? 'x' : 'link')}<span>${esc(t(st.open ? 'hw.disconnect' : 'hw.connect'))}</span>`; pp.lock(!!st.open); conn.disabled = false;
        const b = (x, run) => { if (!x) return; x.innerHTML = `${icon(run ? 'stop' : 'play')}<span>${esc(t(run ? 'hw.stop' : 'hw.start'))}</span>`; if (!x.classList.contains('busy')) x.disabled = !st.open; };
        b(rssiBtn, st.mode === 'rssi'); b(termBtn, st.mode === 'terminal'); if (line) line.disabled = st.mode !== 'terminal'; el.querySelectorAll('[data-term]').forEach((x) => { x.disabled = st.mode !== 'terminal'; }); el.querySelectorAll('[data-open]').forEach((x) => { if (!x.classList.contains('busy')) x.disabled = !st.open; });
      }
      ctx.onSvc('hwradio', 'state', (s) => { const was = st.open; st = s; paint(); if (was !== s.open) { if (!s.open) data = null; paintSettings(); if (s.open && !s.busy) load(); } });
      svc.status().then((s) => { st = s; paint(); paintSettings(); }); tb.start();
      return () => { if (chart) chart.destroy(); if (['rssi', 'terminal'].includes(st.mode)) svc.stopStream(); };
    },
  });
})();
