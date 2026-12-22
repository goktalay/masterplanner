'use strict';

// Kart araçları: MAVFTP dosya yöneticisi (MavFTPUI), terminal ve Lua REPL (ConfigTerminal, ConfigREPL), Lua betikleri
(() => {
  const U = CF2UI; const C = CF2; const G = 'cf2.g.board';
  const join = (d, n) => (d === '/' ? `/${n}` : `${d.replace(/\/+$/, '')}/${n}`);
  const up = (p) => { const i = p.replace(/\/+$/, '').lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };
  const validName = (n) => n && !/[/\\\0]/.test(n) && n !== '.' && n !== '..';

  // Aktarım çubuğu
  function transfer(ctx, el) {
    const bar = h(`<div class="cf2-xfer hidden"><span></span><div class="progress"><div></div></div><output></output></div>`);
    bar.appendChild(Kit.btn('', { icon: 'x', cls: 'sm', title: t('common.cancel') }, () => ctx.svc('cf2ftp').cancel()));
    el.appendChild(bar); let active = 0; let t0 = 0; let path = '';
    ctx.onSvc('cf2ftp', 'progress', (p) => { if (p.path !== path) { path = p.path; t0 = Date.now(); } if (!active) return; bar.querySelector('span').textContent = p.path; bar.querySelector('.progress > div').style.width = p.total ? `${Math.min(100, (p.received / p.total) * 100)}%` : '0%'; const s = (Date.now() - t0) / 1000; bar.querySelector('output').textContent = `${formatSize(p.received)}${p.total ? ` / ${formatSize(p.total)}` : ''}${s > 0.5 ? ` · ${formatSize(p.received / s)}/s` : ''}`; });
    return async (fn) => { active++; bar.querySelector('span').textContent = t('cf2.fm.busy'); bar.querySelector('output').textContent = ''; const show = setTimeout(() => bar.classList.remove('hidden'), 250); try { return await fn(); } finally { clearTimeout(show); if (!--active) bar.classList.add('hidden'); } };
  }
  async function editText(ctx, title, text, onSave) {
    return openModal({ title, iconName: 'file', width: 860, body: h(`<textarea class="input cf2-code" spellcheck="false" ${onSave ? '' : 'readonly'}></textarea>`), onMount: (m) => { m.querySelector('textarea').value = text; }, buttons: [{ label: t(onSave ? 'common.cancel' : 'common.close'), value: null }, ...(onSave ? [{ label: t('common.save'), cls: 'primary', icon: 'upload', onClick: async (m) => { const r = await onSave(m.querySelector('textarea').value); return r ? true : false; } }] : [])] });
  }

  Planner.page({
    id: 'cf2files', section: 'config', order: 80, icon: 'folder', group: G, title: 'cf2.p.files',
    mount(el, ctx) {
      const ftp = ctx.svc('cf2ftp'); let dir = (ctx.arg && ctx.arg.path) || '/'; let list = []; const picked = new Set(); let alive = true; let seq = 0;
      const refresh = Kit.needOnline(ctx, el);
      const bar = h('<div class="cf2-bar"></div>'); const crumbs = h('<div class="cf2-crumbs"></div>'); const box = h('<div class="cf2-files"></div>'); el.append(bar, box);
      const run = transfer(ctx, el);
      const roots = ['/', '/APM/LOGS', '/APM/scripts', '@SYS', '@ROMFS', '@PARAM'];
      bar.append(crumbs, h('<span class="spacer"></span>'),
        Kit.btn(t('cf2.fm.download'), { icon: 'download', online: true }, () => download([...picked])), Kit.btn(t('cf2.fm.upload'), { icon: 'upload', cls: 'primary', online: true }, () => upload()),
        Kit.btn('', { icon: 'folderPlus', title: t('common.newFolder'), online: true }, async () => { const n = await prompt(t('common.newFolder'), { label: t('common.folderName'), okText: t('common.create'), iconName: 'folderPlus' }); if (!n) return; if (!validName(n)) { toast(t('cf2.fm.badName'), { type: 'err' }); return; } const r = await ftp.mkdir(join(dir, n)); if (r.ok) go(dir); else Kit.done(r); }),
        Kit.btn('', { icon: 'refresh', title: t('cf2.fm.refresh'), online: true }, () => go(dir)));
      const dl = bar.children[2];
      const mark = () => { dl.classList.toggle('hidden', !picked.size); };
      async function download(paths) { if (!paths.length) return; const r = await run(() => ftp.download(paths.length === 1 ? paths[0] : paths)); if (r.ok) toast(t('common.savedFile'), { type: 'ok', sub: r.path }); else Kit.done(r); }
      async function upload(files) { const r = await run(() => ftp.upload(dir, files)); if (r.ok) toast(t('cf2.fm.uploaded', { n: r.count }), { type: 'ok', sub: r.done.every((x) => x.verified) ? t('cf2.fm.verified') : '' }); else Kit.done(r); if (alive && (r.ok || (r.done && r.done.length))) go(dir); }
      async function del(paths, entry) { const one = paths.length === 1; if (!(await confirmBox(t('common.delete'), one ? `<code>${esc(paths[0])}</code>` : esc(t('cf2.fm.delN', { n: paths.length }))))) return; for (const p of paths) { const e = entry || list.find((x) => join(dir, x.name) === p); const r = await run(() => (e && e.dir ? ftp.rmdir(p, { recursive: true }) : ftp.remove(p))); if (!r.ok) { Kit.done(r); break; } } go(dir); }
      async function view(p) { const r = await run(() => ftp.text(p)); if (!r.ok) { Kit.done(r); return; } if (r.binary) { toast(t('cf2.fm.binary'), { sub: formatSize(r.size) }); return; } const ro = p.startsWith('@'); await editText(ctx, p, r.text, ro ? null : async (text) => { const w = await run(() => ftp.write(p, text)); return Kit.done(w); }); }
      async function go(to) {
        const n = ++seq; dir = to; picked.clear(); mark();
        const parts = dir === '/' ? [] : dir.split('/').filter(Boolean); let acc = dir.startsWith('@') ? '' : '/';
        crumbs.innerHTML = `<button type="button" data-p="/">${icon('hdd')}</button>${parts.map((x) => { acc = acc === '' ? x : acc.startsWith('@') ? `${acc}/${x}` : join(acc, x); return `${icon('chevronRight')}<button type="button" data-p="${esc(acc)}">${esc(x)}</button>`; }).join('')}`;
        side.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.p === dir));
        if (!ctx.online) { list = []; draw(); return; }
        body.classList.add('busy'); const r = await ftp.list(dir); if (!alive || n !== seq) return; body.classList.remove('busy');
        if (!r.ok) { list = []; draw(Planner.err(r)); return; }
        list = r.entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true })); draw();
      }
      crumbs.onclick = (e) => { const b = e.target.closest('button'); if (b) go(b.dataset.p); };
      const side = h(`<nav class="cf2-tree">${roots.map((p) => `<button type="button" data-p="${esc(p)}">${icon(p === '/' ? 'hdd' : 'folder')}<span>${esc(p === '/' ? t('cf2.fm.root') : p)}</span></button>`).join('')}</nav>`); side.onclick = (e) => { const b = e.target.closest('button'); if (b) go(b.dataset.p); };
      const body = h('<div class="cf2-flist" tabindex="0"></div>'); box.append(side, body);
      function draw(err) {
        body.innerHTML = `<table><thead><tr><th style="width:30px"></th><th>${esc(t('cf2.fm.name'))}</th><th class="n">${esc(t('cf2.fm.size'))}</th><th>${esc(t('cf2.fm.date'))}</th></tr></thead><tbody>${dir !== '/' ? `<tr data-up><td></td><td>${icon('up')}<span>..</span></td><td></td><td></td></tr>` : ''}${list.map((x, i) => `<tr data-i="${i}"><td>${x.dir ? '' : '<input type="checkbox">'}</td><td>${icon(x.dir ? 'folder' : 'file')}<span>${esc(x.name)}</span></td><td class="n">${x.dir ? '' : esc(formatSize(x.size))}</td><td>${x.mtime ? esc(formatDate(x.mtime)) : ''}</td></tr>`).join('')}</tbody></table>${!list.length ? `<div class="empty-note">${esc(err || (ctx.online ? t('cf2.fm.empty') : t('pl.offlineBanner')))}</div>` : ''}`;
      }
      const at = (e) => { const r = e.target.closest('tr'); return r && r.dataset.i !== undefined ? list[Number(r.dataset.i)] : null; };
      body.addEventListener('change', (e) => { const x = at(e); if (!x) return; const p = join(dir, x.name); if (e.target.checked) picked.add(p); else picked.delete(p); mark(); });
      body.addEventListener('dblclick', (e) => { const r = e.target.closest('tr'); if (r && 'up' in r.dataset) { go(up(dir)); return; } const x = at(e); if (!x) return; if (x.dir) go(join(dir, x.name)); else download([join(dir, x.name)]); });
      body.addEventListener('click', (e) => { if (e.target.matches('input')) return; const r = e.target.closest('tr'); body.querySelectorAll('tr.on').forEach((y) => y.classList.remove('on')); if (r) r.classList.add('on'); const x = at(e); if (x && x.dir && e.target.matches('span')) go(join(dir, x.name)); });
      body.addEventListener('contextmenu', (e) => {
        const x = at(e); if (!x || !ctx.online) return; e.preventDefault(); const p = join(dir, x.name); const ro = dir.startsWith('@');
        contextMenu(e.clientX, e.clientY, [x.dir ? { label: t('common.open'), icon: 'open', action: () => go(p) } : { label: t('cf2.fm.download'), icon: 'download', action: () => download([p]) },
          !x.dir && { label: t('cf2.fm.view'), icon: 'edit', disabled: x.size > 1048576 && !ro, action: () => view(p) }, !x.dir && { label: 'CRC32', icon: 'check', action: async () => { const r = await run(() => ftp.crc(p)); if (r.ok) { const s = (r.crc >>> 0).toString(16).padStart(8, '0').toUpperCase(); window.api.copyText(s); toast(`CRC32 ${s}`, { type: 'ok', sub: t('cf2.copied'), timeout: 8000 }); } else Kit.done(r); } },
          !ro && '-', !ro && { label: t('common.rename'), icon: 'edit', action: async () => { const n = await prompt(t('common.rename'), { label: t('cf2.fm.name'), value: x.name }); if (!n || n === x.name) return; if (!validName(n)) { toast(t('cf2.fm.badName'), { type: 'err' }); return; } const r = await ftp.rename(p, join(dir, n)); if (r.ok) go(dir); else Kit.done(r); } }, !ro && { label: t('common.delete'), icon: 'trash', danger: true, action: () => del([p], x) }].filter(Boolean));
      });
      body.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && dir !== '/') go(up(dir)); if (e.key === 'Delete' && picked.size && !dir.startsWith('@')) del([...picked]); });
      ctx.listen(box, 'dragover', (e) => { if (ctx.online && !dir.startsWith('@')) { e.preventDefault(); box.classList.add('drop'); } }); ctx.listen(box, 'dragleave', () => box.classList.remove('drop'));
      ctx.listen(box, 'drop', async (e) => { e.preventDefault(); box.classList.remove('drop'); if (!ctx.online || dir.startsWith('@')) return; const files = []; for (const f of e.dataTransfer.files) files.push({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }); if (files.length) upload(files); });
      ctx.on('online', () => go(dir)); refresh(); go(dir);
      return () => { alive = false; };
    },
  });

  // ---- Terminal / Lua REPL ----
  Planner.page({
    id: 'cf2term', section: 'config', order: 85, icon: 'terminal', group: G, title: 'cf2.p.term',
    mount(el, ctx) {
      const svc = ctx.svc('cf2shell'); const refresh = Kit.needOnline(ctx, el); let mode = 'term'; const text = { term: '', repl: '' }; const on = { term: false, repl: false }; const hist = []; let hp = 0;
      const bar = h('<div class="cf2-bar"></div>'); const out = h('<pre class="cf2-out" tabindex="0"></pre>'); const line = h('<form class="cf2-in"><span>›</span><input class="input" spellcheck="false" autocomplete="off"></form>'); el.append(bar, out, line); const inp = line.querySelector('input');
      const dev = h(`<select class="input cf2-dev">${[[10, t('cf2.t.shell')], [100, 'SERIAL0'], ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [100 + n, `SERIAL${n}`])].map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>`);
      const baud = h(`<select class="input cf2-dev"><option value="0">${esc(t('cf2.t.baudKeep'))}</option>${[9600, 38400, 57600, 115200, 230400, 460800, 921600].map((b) => `<option>${b}</option>`).join('')}</select>`);
      const link = Kit.btn('', { icon: 'link', cls: 'primary', online: true }, async () => { const k = mode; const want = !on[k]; const r = on[k] ? await (mode === 'term' ? svc.close() : svc.replStop()) : await (mode === 'term' ? svc.open(Number(dev.value), Number(baud.value)) : svc.replStart()); if (r && r.ok === false) Kit.done(r); else { on[k] = want; paint(); if (on[mode]) inp.focus(); } });
      const seg = U.seg([['term', t('cf2.t.term')], ['repl', 'Lua REPL']], mode, (v) => { mode = v; paint(); });
      bar.append(seg, dev, baud, h('<span class="spacer"></span>'), Kit.btn(t('cf2.t.clear'), { icon: 'trash', cls: 'ghost' }, () => { text[mode] = ''; paint(); }), Kit.btn('', { icon: 'download', title: t('common.save') }, () => Kit.saveText(U.saveAs(ctx, `-${mode}.txt`), text[mode], ['txt'])), link);
      const paint = () => { dev.classList.toggle('hidden', mode !== 'term'); baud.classList.toggle('hidden', mode !== 'term' || dev.value === '10'); dev.disabled = baud.disabled = on.term; link.innerHTML = `${icon(on[mode] ? 'stop' : 'link')}<span>${esc(t(on[mode] ? 'cf2.t.close' : 'cf2.t.open'))}</span>`; link.classList.toggle('primary', !on[mode]); inp.disabled = !on[mode]; inp.placeholder = on[mode] ? '' : t('cf2.t.closed'); out.textContent = text[mode]; out.scrollTop = out.scrollHeight; };
      dev.onchange = paint;
      const push = (k, s) => { text[k] = C.applyOutput(text[k], s); if (k === mode) { const end = out.scrollHeight - out.scrollTop - out.clientHeight < 40; out.textContent = text[k]; if (end) out.scrollTop = out.scrollHeight; } };
      ctx.onSvc('cf2shell', 'data', (d) => push('term', d.text)); ctx.onSvc('cf2shell', 'repl', (d) => push('repl', d.text));
      ctx.onSvc('cf2shell', 'state', (s) => { on.term = s.term; on.repl = s.repl; paint(); }); svc.status().then((s) => { if (s && s.ok) { on.term = s.term; on.repl = s.repl; paint(); } });
      line.onsubmit = async (e) => { e.preventDefault(); if (!on[mode]) return; const s = inp.value; inp.value = ''; if (s.trim() && hist[hist.length - 1] !== s) hist.push(s); hp = hist.length; if (mode === 'repl') { push('repl', `${s}\n`); const r = await svc.replSend(s); if (!r.ok) Kit.done(r); } else { const r = await svc.send(s === '+++' ? s : `${s}\r`); if (!r.ok) Kit.done(r); } };
      inp.onkeydown = (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); hp = Math.max(0, Math.min(hist.length, hp + (e.key === 'ArrowUp' ? -1 : 1))); inp.value = hist[hp] || ''; } if (e.ctrlKey && e.key.toLowerCase() === 'c' && mode === 'term' && inp.selectionStart === inp.selectionEnd) svc.send('\x03'); };
      paint(); refresh();
      return () => { svc.close(); svc.replStop(); };
    },
  });

  // ---- Lua betikleri ----
  Planner.page({
    id: 'cf2lua', section: 'config', order: 90, icon: 'text', group: G, title: 'cf2.p.lua', when: (v, S) => U.ardu(v) && (!S.params.size || S.params.has('SCR_ENABLE')),
    mount(el, ctx) {
      const ftp = ctx.svc('cf2ftp'); let dir = '/APM/scripts'; let list = []; let alive = true;
      const refresh = Kit.needOnline(ctx, el); const run = transfer(ctx, el);
      const card = Kit.card({ title: t('cf2.l.scripts'), icon: 'file', actions: [
        Kit.btn(t('cf2.l.new'), { icon: 'plus', cls: 'sm', online: true }, async () => { let n = await prompt(t('cf2.l.new'), { label: t('cf2.fm.name'), value: 'script.lua', okText: t('common.create'), iconName: 'plus' }); if (!n) return; if (!/\.lua$/i.test(n)) n += '.lua'; if (!validName(n)) { toast(t('cf2.fm.badName'), { type: 'err' }); return; } if (list.some((x) => x.name === n)) { toast(t('cf2.err.ftp_exists'), { type: 'err' }); return; } edit(n, 'function update()\n  gcs:send_text(6, "Lua: hello")\n  return update, 1000\nend\n\nreturn update()\n'); }),
        Kit.btn(t('cf2.fm.upload'), { icon: 'upload', cls: 'sm', online: true }, async () => { if (!(await ensure())) return; const r = await run(() => ftp.upload(dir, null, [{ name: 'Lua', extensions: ['lua'] }])); if (r.ok) toast(t('cf2.fm.uploaded', { n: r.count }), { type: 'ok' }); else Kit.done(r); load(); }),
        Kit.btn(t('cf2.l.restart'), { icon: 'refresh', cls: 'sm', online: true }, async () => Kit.done(await ctx.command('MAV_CMD_SCRIPTING', [3], { int: { frame: 0 } }), t('cf2.l.restarted')))] });
      const box = h('<div class="cf2-scripts"></div>'); card.body.appendChild(box); el.appendChild(card);
      const ensure = async () => { const l = await ftp.list(dir); if (l.ok) return true; if (l.error !== 'ftp_not_found') { Kit.done(l); return false; } const m = await ftp.mkdir(dir); if (!m.ok) Kit.done(m); return m.ok; };
      const save = async (n, text) => (await ensure()) && Kit.done(await run(() => ftp.write(join(dir, n), text)), t('cf2.l.saved'));
      const edit = async (n, text) => { await editText(ctx, n, text, (s) => save(n, s)); load(); };
      async function load() {
        if (!ctx.online) { list = []; draw(t('pl.offlineBanner')); return; }
        let r = await ftp.list(dir); if (!r.ok && r.error === 'ftp_not_found') { const s = await ftp.list('/scripts'); if (s.ok) { dir = '/scripts'; r = s; } } if (!alive) return; // SITL kökte tutar
        list = r.ok ? r.entries.filter((e) => !e.dir && /\.lua(\.off)?$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name)) : []; draw(r.ok || r.error === 'ftp_not_found' ? '' : Planner.err(r));
      }
      function draw(err) {
        box.innerHTML = list.length ? '' : `<div class="empty-note">${esc(err || t('cf2.l.none'))}</div>`;
        for (const x of list) {
          const off = /\.off$/i.test(x.name); const p = join(dir, x.name);
          const r = h(`<div class="row"><label class="k-switch" title="${esc(t('cf2.l.toggle'))}"><input type="checkbox" ${off ? '' : 'checked'} data-online><i></i></label><b>${esc(x.name.replace(/\.off$/i, ''))}</b><small>${esc(formatSize(x.size))}</small></div>`);
          r.querySelector('input').onchange = async () => { const q = await ftp.rename(p, off ? p.replace(/\.off$/i, '') : `${p}.off`); if (!q.ok) Kit.done(q); load(); };
          r.append(Kit.btn('', { icon: 'edit', cls: 'sm ghost', title: t('cf2.fm.view'), online: true }, async () => { const q = await run(() => ftp.text(p)); if (q.ok) edit(x.name, q.text); else Kit.done(q); }), Kit.btn('', { icon: 'download', cls: 'sm ghost', title: t('cf2.fm.download'), online: true }, async () => { const q = await run(() => ftp.download(p)); if (q.ok) toast(t('common.savedFile'), { type: 'ok', sub: q.path }); else Kit.done(q); }), Kit.btn('', { icon: 'trash', cls: 'sm ghost danger', title: t('common.delete'), online: true }, async () => { if (!(await confirmBox(t('common.delete'), `<code>${esc(p)}</code>`))) return; const q = await ftp.remove(p); if (!q.ok) Kit.done(q); load(); }));
          box.appendChild(r);
        }
        refresh();
      }
      const log = Kit.card({ title: t('cf2.at.msgs'), icon: 'text' }); const out = h(`<div class="cf2-log none" data-empty="${esc(t('cf2.l.noMsgs'))}"></div>`); log.body.appendChild(out); el.appendChild(log);
      const add = (m) => { if (!/lua|script/i.test(m.text || '')) return; out.classList.remove('none'); out.prepend(h(`<div><time>${esc(new Date(m.t || Date.now()).toLocaleTimeString(LANG))}</time><span>${esc(m.text)}</span></div>`)); while (out.children.length > 200) out.lastChild.remove(); };
      ctx.texts.slice(-300).forEach(add); ctx.on('text', add);
      const opts = h('<div></div>'); el.appendChild(opts); Kit.paramForm(ctx, opts, () => [{ title: t('cf2.l.settings'), icon: 'gear', params: ['SCR_ENABLE', 'SCR_HEAP_SIZE', 'SCR_VM_I_COUNT', 'SCR_THD_PRIORITY', 'SCR_DEBUG_OPTS', 'SCR_DIR_DISABLE'].map((name) => ({ name, compact: true })) }, { title: t('cf2.l.user'), icon: 'edit', params: [1, 2, 3, 4, 5, 6].map((n) => ({ name: `SCR_USER${n}`, compact: true })) }], { emptyNote: false }); opts.querySelector('.k-note')?.remove();
      ctx.on('online', load); load();
      return () => { alive = false; };
    },
  });
})();
