'use strict';

// DroneCAN (Mission Planner: ConfigDroneCAN, ConfigHWCAN, DroneCANInspector, DroneCANParams, DroneCANFileUI, DroneCANSubscriber)
(() => {
  const { G, done, field, fields, select, input, toggle, row, portPicker, openWith, stats, tabs, progress } = HwUi;
  const HEALTH = ['ok', 'warn', 'err', 'err'];
  const MODE = ['operational', 'initialization', 'maintenance', 'update', '', '', '', 'offline'];
  const time = (s) => { const d = Math.floor(s / 86400); const p = (x) => String(x).padStart(2, '0'); return `${d ? `${d}d ` : ''}${p(Math.floor(s / 3600) % 24)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; };

  Planner.page({
    id: 'hw-can', section: 'setup', order: 204, icon: 'server', title: 'hw.can', desc: 'hw.canD', group: G,
    async mount(el, ctx) {
      const svc = ctx.svc('hwcan'); let st = await svc.state(); let nodes = (await svc.nodes()).nodes; const logs = (st.logs || []).slice();
      const saved = ctx.load('hw.can') || {}; const o = { transport: 'mavlink', bus: 1, allocator: true, reduce: false, nodeId: 127, ...saved };
      const save = (k, v) => { o[k] = v; ctx.save('hw.can', o); };

      // ---- Bağlantı ----
      const c = Kit.card({ title: t('hw.connection'), icon: 'link' }); const pp = portPicker(ctx, { key: 'can', baud: 115200 }); const opt = h('<div class="hw-gap"></div>');
      const kind = select([['mavlink', t('hw.can.mav')], ['slcan', 'SLCAN'], ['mcast', t('hw.can.mcast')]], o.transport, (v) => { save('transport', v); paintOpt(); });
      const go = Kit.btn('', { cls: 'primary' }, async () => {
        if (st.running) { await svc.stop(); return; }
        const p = o.transport === 'slcan' ? (await pp.ready, pp.value()) : {}; const run = () => svc.start({ ...o, ...p, nodeId: Number(o.nodeId) || 127 });
        done(o.transport === 'slcan' ? await openWith(svc, p.path, run) : await run(), null);
      });
      const bridge = Kit.btn(t('hw.can.bridge'), { icon: 'swap', title: t('hw.can.bridgeD') }, async () => {
        if (!(await confirmBox(t('hw.can.bridge'), esc(t('hw.can.bridgeQ')), { okText: t('common.ok'), danger: true }))) return;
        const r = await svc.bridge(o.bus); if (done(r, null) && r.reboot) { if (await confirmBox(t('hw.reboot'), esc(t('hw.rebootQ')), { okText: t('hw.reboot') })) done(await ctx.command(246, [1])); }
      });
      const live = stats([['rx', t('hw.can.rx'), ''], ['tx', t('hw.can.tx'), ''], ['errors', t('hw.can.err'), ''], ['nodes', t('hw.can.nodes'), '']]);
      async function paintOpt() {
        opt.innerHTML = '';
        if (o.transport === 'slcan') opt.append(pp);
        const bus = field(t('hw.can.bus'), select([[1, 'CAN1'], [2, 'CAN2']], o.bus, (v) => save('bus', Number(v))));
        const id = field(t('hw.can.myId'), input(o.nodeId, (v) => save('nodeId', v), 'type="number" min="1" max="127"'));
        const f = fields(o.transport !== 'slcan' ? bus : null, id);
        if (o.transport === 'mcast') { const l = (await svc.interfaces()).list; f.append(field(t('hw.can.iface'), select(l.map((x) => [x.address, `${x.name} · ${x.address}`]), o.iface || '127.0.0.1', (v) => save('iface', v)))); }
        opt.append(f, row(toggle(t('hw.can.alloc'), o.allocator, (v) => save('allocator', v)), o.transport === 'mavlink' ? toggle(t('hw.can.reduce'), o.reduce, (v) => save('reduce', v)) : null));
        bridge.classList.toggle('hidden', o.transport !== 'mavlink'); paint();
      }
      const log = Kit.btn('', {}, async () => { const r = st.log ? await svc.logStop() : await svc.logStart(); if (done(r, null) && st.log) toast(t('hw.saved'), { type: 'ok', sub: r.path }); });
      c.body.append(field(t('hw.connection'), kind), opt, h('<div class="hw-gap"></div>'), row(go, bridge, log), h('<div class="hw-gap"></div>'), live); el.appendChild(c);
      const offNote = Kit.note(t('hw.can.lost'), { type: 'warn', icon: 'alert' }); el.appendChild(offNote);

      // ---- Düğümler ----
      const prog = progress(); const stopFw = Kit.btn(t('common.cancel'), { icon: 'x', cls: 'sm' }, () => svc.cancel()); const progRow = row(prog, stopFw); progRow.classList.add('hidden', 'hw-gap');
      const box = h('<div class="hw-nodes"></div>');
      const busyRun = async (fn, ok) => { progRow.classList.remove('hidden'); const r = await fn(); progRow.classList.add('hidden'); prog.hide(); return done(r, ok ? ok(r) : undefined) && r; };
      ctx.onSvc('hwcan', 'fw', (p) => prog.set(t(`hw.st.${p.stage}`), p.ratio)); ctx.onSvc('hwcan', 'file', (p) => prog.set(t(p.kind === 'get' ? 'hw.st.download' : 'hw.st.send'), p.size ? p.done / p.size : NaN)); ctx.onSvc('hwcan', 'params', (p) => prog.set(`${t('hw.params')}: ${p.count}`, NaN));
      function nodeMenu(n, b) {
        const r = b.getBoundingClientRect(); const tun = (st.tunnels || []).find((x) => x.node === n.id);
        const update = (src) => async () => { if (!(await confirmBox(t('hw.fw'), esc(t('hw.can.fwQ', { name: n.info ? n.info.name : n.id })), { okText: t('hw.can.update'), danger: true }))) return; busyRun(() => svc.update(n.id, src), (x) => (x.skipped ? t('hw.can.fwSame') : t('hw.can.fwDone'))); };
        contextMenu(r.left, r.bottom + 4, [
          { label: t('hw.params'), icon: 'gear', action: () => params(n) }, { label: t('hw.files'), icon: 'folder', action: () => files(n, '/') }, { label: t('hw.can.restart'), icon: 'refresh', action: async () => { if (await confirmBox(t('hw.can.restart'), esc(t('hw.can.restartQ', { name: n.info ? n.info.name : n.id })), { okText: t('hw.can.restart'), danger: true })) done(await svc.restart(n.id)); } }, '-',
          { label: t('hw.fwLatest'), icon: 'download', action: update('online') }, { label: t('hw.fwBeta'), icon: 'flask', action: update('beta') }, { label: t('hw.fwFile'), icon: 'folder', action: update('file') }, '-',
          ...(tun ? [{ label: t('hw.can.tunStop'), icon: 'stop', action: () => svc.tunnelStop(n.id) }] : [{ label: t('hw.can.tunGps'), icon: 'server', action: () => tunnel(n, 'gps') }, { label: t('hw.can.tunRtcm'), icon: 'server', action: () => tunnel(n, 'rtcm') }])]);
      }
      async function tunnel(n, k) {
        const v = await openModal({ title: t(k === 'gps' ? 'hw.can.tunGps' : 'hw.can.tunRtcm'), iconName: 'server', width: 420, body: `<div class="op-form"><div class="field"><label>${esc(t('cf.localPort'))}</label><input class="input" data-p type="number" min="1" max="65535" value="${k === 'gps' ? 5001 : 5002}"></div>${k === 'gps' ? `<div class="field"><label>${esc(t('cf.baud'))}</label><select class="input" data-b>${HwUi.opts([9600, 38400, 57600, 115200, 230400, 460800], 230400)}</select></div>` : ''}<label class="k-switch"><input type="checkbox" data-a><i></i><span>${esc(t('hw.bindAll'))}</span></label></div>`,
          buttons: [{ label: t('common.cancel'), value: null }, { label: t('hw.start'), cls: 'primary', onClick: (m) => ({ port: Number(m.querySelector('[data-p]').value), baud: Number((m.querySelector('[data-b]') || {}).value) || undefined, bindAll: m.querySelector('[data-a]').checked }) }] });
        if (v) { const r = await svc.tunnelStart({ id: n.id, kind: k, ...v }); done(r, r.ok ? `${v.bindAll ? '0.0.0.0' : '127.0.0.1'}:${r.port}` : ''); }
      }
      const stateOf = (n) => { const s = n.online && n.status; return `<span class="hw-status"><i class="${HEALTH[s ? s.health : 3]}"></i>${esc(s ? tOpt(`hw.nm.${MODE[s.mode]}`, String(s.mode)) : t('hw.nm.offline'))}</span>`; };
      const upOf = (n) => (n.status ? time(n.status.uptime_sec) : '—'); const vendorOf = (n) => (n.status ? String(n.status.vendor_specific_status_code) : '');
      let shape = '';
      function paintNodes() {
        live.set('nodes', nodes.filter((n) => n.online).length);
        // Durum iletisi saniyede bir gelir: satırlar aynıysa yalnız değişen hücreler yazılır (düğmeler yerinde kalır)
        const sh = JSON.stringify([st.running, st.tunnels, nodes.map((n) => [n.id, n.info])]);
        if (sh === shape && nodes.length) { const tr = box.querySelectorAll('tbody tr'); nodes.forEach((n, i) => { const c = tr[i].children; c[2].innerHTML = stateOf(n); c[3].textContent = upOf(n); c[6].textContent = vendorOf(n); }); return; }
        shape = sh; box.innerHTML = '';
        if (!nodes.length) { box.appendChild(h(`<div class="empty-note">${esc(t(st.running ? 'hw.can.wait' : 'hw.can.off'))}</div>`)); return; }
        box.appendChild(Kit.table({ cols: [
          { title: 'ID', num: true, get: (n) => String(n.id), width: '44px' }, { title: t('hw.name'), get: (n) => h(`<span><b>${esc(n.info ? n.info.name : '…')}</b>${n.info ? `<br><small class="hw-dim mono">${esc(n.info.uid)}</small>` : ''}</span>`) },
          { title: t('hw.state'), get: (n) => h(stateOf(n)) },
          { title: t('hw.can.uptime'), num: true, get: upOf }, { title: t('hw.can.hw'), get: (n) => (n.info ? n.info.hw : '') }, { title: t('hw.can.sw'), get: (n) => (n.info ? `${n.info.sw}${n.info.commit ? ` · ${n.info.commit}` : ''}` : '') },
          { title: t('hw.can.vendor'), num: true, get: vendorOf }, { title: '', get: (n) => { const b = Kit.btn('', { icon: 'chevronDown', cls: 'sm', title: t('hw.more') }, () => nodeMenu(n, b)); b.dataset.node = n.id; return b; } }], rows: nodes }));
        for (const x of st.tunnels || []) box.appendChild(h(`<div class="hw-dim">${icon('server')} #${x.node} · ${x.kind === 'gps' ? 'GPS' : 'RTCM'} · TCP ${x.port} · ${esc(t('hw.can.clients', { n: x.clients }))}</div>`));
      }

      // ---- Düğüm parametreleri ----
      async function params(n) {
        const r = await busyRun(() => svc.params(n.id), () => null) ; if (!r) return;
        const list = r.params; const edits = new Map(); const wrap = h('<div></div>'); const q = input('', null, `placeholder="${esc(t('hw.search'))}"`); let tb = null;
        const name = n.info ? n.info.name : `#${n.id}`;
        const rows = () => list.filter((p) => !q.value || p.name.toLowerCase().includes(q.value.toLowerCase()));
        const cell = (p) => { const cur = edits.has(p.name) ? edits.get(p.name) : p.value; if (p.type === 'bool') { return toggle('', !!Number(cur), (v) => { edits.set(p.name, v ? 1 : 0); count(); }); } const i = input(p.type === 'real' ? Kit.round(cur) : cur, (v) => { if (p.type !== 'string' && !Number.isFinite(Number(v))) { i.value = p.value; return; } if (String(v) === String(p.type === 'real' ? Kit.round(p.value) : p.value)) edits.delete(p.name); else edits.set(p.name, p.type === 'string' ? v : Number(v)); count(); }, 'data-v'); return i; };
        const write = Kit.btn(t('pl.writeN', { n: 0 }), { icon: 'upload', cls: 'primary' }, async () => { for (const [k, v] of [...edits]) { const p = list.find((x) => x.name === k); const x = await svc.setParam(n.id, k, p.type, v); if (!done(x, null)) break; p.value = x.param.value; edits.delete(k); } tb.setRows(rows()); count(); if (!edits.size) toast(t('pl.done'), { type: 'ok' }); });
        const count = () => { write.querySelector('span').textContent = t('pl.writeN', { n: edits.size }); write.disabled = !edits.size; };
        const range = (p) => [p.min, p.max].every((x) => x === undefined || x === null) ? '' : `${p.min ?? ''} … ${p.max ?? ''}`;
        tb = Kit.table({ cols: [{ title: t('hw.name'), get: (p) => h(`<code>${esc(p.name)}</code>`) }, { title: t('hw.value'), get: cell, width: '190px' }, { title: t('hw.default'), num: true, get: (p) => (p.def === undefined || p.def === null ? '' : String(p.type === 'real' ? Kit.round(p.def) : p.def)) }, { title: t('hw.range'), num: true, get: range }], rows: list, empty: t('hw.none') }); tb.classList.add('hw-tall'); q.oninput = () => tb.setRows(rows());
        const op = (label, ic, code, ask) => Kit.btn(label, { icon: ic, cls: ask ? 'danger' : '' }, async () => { if (ask && !(await confirmBox(label, esc(ask), { okText: label, danger: true }))) return; done(await svc.opcode(n.id, code)); });
        const load = Kit.btn(t('hw.can.fromFile'), { icon: 'folder' }, async () => { const f = await Kit.openText(t('hw.can.fromFile'), ['param', 'parm', 'txt']); if (!f) return; const text = f.data; let k = 0; for (const line of String(text).split(/\r?\n/)) { const m = /^([^#,\s]+)[,\s]+(.+)$/.exec(line.trim()); const p = m && list.find((x) => x.name === m[1]); if (!p) continue; const v = p.type === 'string' ? m[2] : Number(m[2]); if (p.type !== 'string' && !Number.isFinite(v)) continue; if (v !== p.value) { edits.set(p.name, v); k++; } } tb.setRows(rows()); count(); toast(t('hw.can.loaded', { n: k })); });
        wrap.append(row(q, write, op(t('hw.can.store'), 'hdd', 'save'), Kit.btn(t('hw.r.export'), { icon: 'download' }, async () => done(await svc.exportParams(n.id, list))), load, op(t('hw.factory'), 'undo', 'erase', t('hw.factoryQ'))), h('<div class="hw-gap"></div>'), tb); count();
        openModal({ title: `${name} — ${t('hw.params')}`, iconName: 'gear', width: 860, body: wrap, buttons: [{ label: t('common.close'), value: null }] });
      }

      // ---- Dosyalar ----
      async function files(n, start) {
        let dir = start; const wrap = h('<div></div>'); const head = h('<div class="k-row"></div>'); const list = h('<div class="hw-tall"></div>'); const pr = progress();
        const sub = window.api && ctx.onSvc('hwcan', 'file', (p) => { if (wrap.isConnected) pr.set(t(p.kind === 'get' ? 'hw.st.download' : 'hw.st.send'), p.size ? p.done / p.size : NaN); }); void sub;
        const go2 = async (d) => { const r = await svc.listDir(n.id, d); if (!done(r, null)) return; dir = d; paint2(r.entries); };
        const act = async (fn) => { const r = await fn(); pr.hide(); if (done(r)) go2(dir); };
        const paint2 = (e) => { head.replaceChildren(Kit.btn('', { icon: 'up', title: t('hw.up') }, () => go2(dir.replace(/\/[^/]+\/?$/, '') || '/')), h(`<code>${esc(dir)}</code>`), Kit.btn(t('hw.upload'), { icon: 'upload' }, () => act(() => svc.upload(n.id, dir))), Kit.btn('', { icon: 'refresh', title: t('hw.read') }, () => go2(dir)));
          list.replaceChildren(Kit.table({ cols: [{ title: t('hw.name'), get: (x) => h(`<span class="hw-file">${icon(x.dir ? 'folder' : 'file')} ${esc(x.name)}</span>`) }, { title: '', width: '110px', get: (x) => (x.dir ? '' : row(Kit.btn('', { icon: 'download', cls: 'sm', title: t('hw.download') }, () => act(() => svc.download(n.id, x.path))), Kit.btn('', { icon: 'trash', cls: 'sm danger', title: t('common.delete') }, async () => { if (await confirmBox(t('common.delete'), esc(x.path), { okText: t('common.delete'), danger: true })) act(() => svc.remove(n.id, x.path)); }))) }], rows: e, empty: t('hw.none'), onRow: (x) => { if (x.dir) go2(x.path); } })); };
        wrap.append(head, pr, h('<div class="hw-gap"></div>'), list); await go2(dir); if (!head.children.length) return;
        openModal({ title: `${n.info ? n.info.name : `#${n.id}`} — ${t('hw.files')}`, iconName: 'folder', width: 640, body: wrap, buttons: [{ label: t('common.close'), value: null }] });
      }

      // ---- İnceleyici ----
      let ins = null; let selKey = null; let filt = '';
      const mountIns = (b) => {
        const f = input('', (v) => { filt = v.toLowerCase(); }, `placeholder="${esc(t('hw.search'))}"`); f.oninput = () => { filt = f.value.toLowerCase(); if (ins) ins.paint(); };
        const left = h('<div></div>'); const right = h('<div class="hw-tree"></div>'); const w = h('<div class="hw-split"></div>'); w.append(left, right); b.append(row(f, Kit.btn(t('hw.clear'), { icon: 'broom' }, () => svc.clearStats())), h('<div class="hw-gap"></div>'), w);
        let rows = []; const tb = Kit.table({ cols: [{ title: t('hw.node'), num: true, get: (r) => String(r.source), width: '44px' }, { title: t('hw.can.msg'), get: (r) => h(`<span>${esc(r.name.replace(/^(uavcan|dronecan|ardupilot)\./, (m) => m))}${r.part !== 'msg' ? ` <small class="hw-dim">${esc(r.part)}</small>` : ''}</span>`) }, { title: 'Hz', num: true, get: (r) => r.rate.toFixed(1) }, { title: t('hw.can.count'), num: true, get: (r) => String(r.count) }, { title: 'B', num: true, get: (r) => String(r.size) }], rows: [], empty: t('hw.none'), onRow: async (r) => { selKey = r.key; const x = await svc.watch(selKey); if (x.ok) ins.set(x); } }); left.appendChild(tb);
        const tree = (v, d = 0) => (v === null || typeof v !== 'object' ? esc(typeof v === 'number' && !Number.isInteger(v) ? Kit.round(v) : v) : Array.isArray(v) && v.every((x) => typeof x !== 'object') ? `<span class="mono">[${esc(v.map((x) => (typeof x === 'number' && !Number.isInteger(x) ? Kit.round(x) : x)).join(', '))}]</span>${v.length && v.every((x) => x >= 32 && x < 127) ? ` <q>${esc(String.fromCharCode(...v))}</q>` : ''}` : `<ul>${Object.entries(v).map(([k, x]) => `<li><b>${esc(k)}</b> ${tree(x, d + 1)}</li>`).join('')}</ul>`);
        let hold = false; left.addEventListener('pointerdown', () => { hold = true; }); ctx.listen(window, 'pointerup', () => { setTimeout(() => { hold = false; }, 0); });
        ins = { set(s) { rows = s.rows; if (!hold) ins.paint(); right.innerHTML = s.selected ? `<h3>${esc((rows.find((r) => r.key === selKey) || {}).name || '')}</h3>${s.selected.value === null ? `<code>${esc(s.selected.raw)}</code>` : tree(s.selected.value)}` : `<div class="empty-note">${esc(t('hw.can.pick'))}</div>`; },
          paint() { const l = rows.filter((r) => !filt || `${r.source} ${r.name}`.toLowerCase().includes(filt)).sort((a, x) => a.source - x.source || a.name.localeCompare(x.name)); tb.setRows(l); [...tb.querySelectorAll('tbody tr')].forEach((tr, i) => tr.classList.toggle('sel', l[i] && l[i].key === selKey)); } };
        ins.set({ rows: [], selected: null });
      };
      ctx.onSvc('hwcan', 'stats', (s) => { if (ins) ins.set(s); });

      // ---- Günlük ----
      let logBox = null; const LV = ['debug', 'info', 'warning', 'error'];
      const paintLog = () => { if (logBox) { logBox.innerHTML = logs.slice(-200).map((l) => `<div class="${LV[l.level] || ''}"><time>${new Date(l.t).toLocaleTimeString(LANG)}</time> <b>#${l.node}</b> ${esc(l.source)}: ${esc(l.text)}</div>`).join('') || `<div class="empty-note">${esc(t('hw.none'))}</div>`; logBox.scrollTop = logBox.scrollHeight; } };
      ctx.onSvc('hwcan', 'log', (l) => { logs.push(l); if (logs.length > 200) logs.shift(); paintLog(); });

      // ---- Araç CAN ayarları ----
      const mountCfg = (b) => {
        const g = Kit.card({ title: t('hw.can.tools'), icon: 'gear' });
        g.body.append(Kit.note(t('hw.can.enumD'), { icon: 'info' }), row(Kit.btn(t('hw.can.enumOn'), { icon: 'play', online: true }, async () => done(await ctx.command(243, [1]))), Kit.btn(t('hw.can.enumOff'), { icon: 'stop', online: true }, async () => done(await ctx.command(243, [0]))), Kit.btn(t('hw.can.saveAll'), { icon: 'hdd', online: true }, async () => done(await ctx.command(245, [1]))),
          Kit.btn(t('hw.factory'), { icon: 'undo', cls: 'danger', online: true }, async () => { if (await confirmBox(t('hw.factory'), esc(t('hw.can.facQ')), { okText: t('hw.factory'), danger: true })) done(await ctx.command(245, [2])); })));
        const p = h('<div></div>'); b.append(g, h('<div class="hw-gap"></div>'), p);
        const re = (r) => ctx.paramNames().filter((n) => r.test(n)).sort().map((name) => ({ name, compact: true }));
        Kit.paramForm(ctx, p, () => [{ title: t('hw.general'), icon: 'gear', params: re(/^(BRD_CAN_ENABLE|CAN_LOGLEVEL|CAN_SLCAN_.*)$/) }, ...[1, 2, 3].map((i) => ({ title: `CAN${i}`, icon: 'link', params: re(new RegExp(`^CAN_P${i}_`)) })), ...[1, 2, 3].map((i) => ({ title: t('hw.can.driver', { n: i }), icon: 'gear', params: re(new RegExp(`^CAN_D${i}_`)) }))]);
        Kit.needOnline(ctx, g, { banner: false });
      };
      const tb = tabs([{ id: 'nodes', label: t('hw.can.nodes'), mount: (b) => { b.append(progRow, box); }, show: () => svc.watch(false) }, { id: 'ins', label: t('hw.can.inspector'), mount: mountIns, show: () => svc.watch(selKey) }, { id: 'log', label: t('hw.can.log'), mount: (b) => { logBox = h('<div class="hw-term hw-canlog"></div>'); b.appendChild(logBox); paintLog(); }, show: () => svc.watch(false) }, { id: 'cfg', label: t('hw.settings'), mount: mountCfg, show: () => svc.watch(false) }], { key: 'hw.can.tab' });
      el.appendChild(tb);

      function paint() {
        go.innerHTML = `${icon(st.running ? 'x' : 'link')}<span>${esc(t(st.running ? 'hw.disconnect' : 'hw.connect'))}</span>`; if (!go.classList.contains('busy')) go.disabled = !st.running && o.transport === 'mavlink' && !ctx.online;
        kind.disabled = st.running; opt.querySelectorAll('input,select,button').forEach((x) => { x.disabled = st.running; }); bridge.disabled = st.running || !ctx.online;
        log.innerHTML = `${icon(st.log ? 'stop' : 'record')}<span>${esc(t(st.log ? 'hw.stopRec' : 'hw.rec'))}</span>`; log.disabled = !st.running; log.title = st.log || '';
        const n = st.counters || {}; for (const k of ['rx', 'tx', 'errors']) live.set(k, n[k] || 0); offNote.classList.toggle('hidden', !st.lost);
      }
      ctx.onSvc('hwcan', 'state', (s) => { const was = st.running; const tn = JSON.stringify(st.tunnels); st = s; paint(); if (was !== s.running) { if (s.running) { logs.length = 0; paintLog(); if (ins && localStorage.getItem('hw.can.tab') === 'ins') svc.watch(selKey); } paintNodes(); } else if (tn !== JSON.stringify(s.tunnels)) paintNodes(); });
      ctx.onSvc('hwcan', 'nodes', (n) => { nodes = n; if (!document.querySelector('.ctx')) paintNodes(); });
      ctx.onSvc('hwcan', 'allocated', (a) => toast(t('hw.can.given', { n: a.id })));
      ctx.on('online', paint);
      await paintOpt(); paintNodes(); tb.start();
      return () => { svc.watch(false); };
    },
  });
})();
