'use strict';

// Güvenli önyükleme: anahtar, imzalama, karttaki anahtarlar (Mission Planner: ConfigSecureAP; SECURE_COMMAND)
(() => {
  Planner.page({
    id: 'su-secure', section: 'setup', order: 14, icon: 'lock', title: 'su.secure', desc: 'su.secureD', group: 'su.gMandatory',
    when: SuUi.only(null),
    mount: SuUi.mount('su-secure', (el, ctx) => {
      const svc = ctx.svc('su');
      const done = (r, text) => { if (r && r.ok === false && r.error === 'cancelled') return false; return Kit.done(r, text); };
      const kc = Kit.card({ title: t('su.sec.key'), icon: 'key', note: t('su.sec.keyD'), actions: [SuUi.link('https://github.com/ArduPilot/ardupilot/tree/master/Tools/scripts/signing')] });
      const st = h('<div class="su-key"></div>'); const row = h('<div class="k-row"></div>'); kc.body.append(st, row);
      let have = false;
      const needKey = [];
      function key(i) { have = !!i.loaded; st.innerHTML = have ? `<b>${esc(i.name)}</b><code>${esc(i.pub)}</code>` : `<span class="hint">${esc(t('su.sec.noKey'))}</span>`; forget.classList.toggle('hidden', !have); needKey.forEach((b) => { b.inert = !have; }); }
      const forget = Kit.btn(t('su.sec.forget'), { icon: 'x', cls: 'ghost' }, async () => key(await svc.keyForget()));
      row.append(Kit.btn(t('su.sec.gen'), { icon: 'plus' }, async () => { const r = await svc.keyGenerate(); if (r.ok) { key(r); toast(t('su.sec.genOk'), { type: 'ok', sub: r.pubFile, timeout: 9000 }); } else done(r); }), Kit.btn(t('su.sec.load'), { icon: 'folder' }, async () => { const r = await svc.keyLoad(); if (r.ok) key(r); else done(r); }), forget);
      const sc = Kit.card({ title: t('su.sec.files'), icon: 'file', note: t('su.sec.filesD') });
      const ap = h(`<label class="check"><input type="checkbox" checked><span>${esc(t('su.sec.keepAp'))}<small>${esc(t('su.sec.keepApD'))}</small></span></label>`);
      const fwB = Kit.btn(t('su.sec.signFw'), { icon: 'checkSquare' }, async () => { const r = await svc.signApj(); done(r, r.file); });
      const blB = Kit.btn(t('su.sec.signBl'), { icon: 'layers' }, async () => { const r = await svc.signBootloader(ap.querySelector('input').checked); done(r, r.file); });
      const sr = h('<div class="k-row su-mt"></div>'); sr.append(fwB, blB); sc.body.append(ap, sr); needKey.push(fwB, blB);
      el.appendChild(SuUi.grid(kc, sc));

      const bc = Kit.card({ title: t('su.sec.board'), icon: 'lock', note: t('su.sec.boardD'), cls: 'su-mt' });
      const tb = h('<div></div>'); const br = h('<div class="k-row"></div>');
      const own = { own: t('su.sec.own'), ardupilot: 'ArduPilot', '': t('su.sec.other') };
      function show(r) {
        if (!r.ok) { done(r); return; }
        tb.innerHTML = '';
        if (!r.keys.length) tb.appendChild(Kit.note(t('su.sec.open'), { icon: 'info' }));
        else tb.appendChild(Kit.table({ cols: [{ title: '#', get: (k) => k.index + 1, width: '40px' }, { title: t('su.sec.owner'), get: (k) => own[k.owner] }, { title: t('su.sec.pub'), html: true, get: (k) => `<code>${esc(k.key)}</code>` }, { title: '', get: (k) => Kit.btn(t('common.delete'), { icon: 'trash', cls: 'sm danger', online: true }, async () => { if (await SuUi.ask(t('su.sec.board'), esc(t(k.owner === 'own' ? 'su.sec.delOwn' : 'su.sec.del')), { okText: t('common.delete'), danger: true })) show(await svc.boardRemove(k.index)); }) }], rows: r.keys }));
        ctx.refresh();
      }
      const add = Kit.btn(t('su.sec.addOwn'), { icon: 'plus', online: true }, async () => { if (await SuUi.ask(t('su.sec.addOwn'), esc(t('su.sec.addQ')), { okText: t('su.sec.addOwn'), danger: true })) show(await svc.boardAdd('own')); });
      needKey.push(add);
      br.append(Kit.btn(t('su.sec.read'), { icon: 'refresh', cls: 'primary', online: true }, async () => show(await svc.boardKeys())), add, Kit.btn(t('su.sec.addAp'), { icon: 'plus', online: true }, async () => show(await svc.boardAdd('ardupilot'))));
      bc.body.append(tb, br); el.appendChild(bc);
      key({ loaded: false }); svc.keyInfo().then(key);
    }),
  });
})();
