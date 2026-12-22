'use strict';

// Kablosuz köprüler ve CubeID: ESP8266, Bluetooth, CubeID yazılımı (Mission Planner: ConfigHWESP8266, ConfigHWBT, ConfigCubeID)
(() => {
  const { G, done, field, fields, select, input, row, portPicker, openWith, progress } = HwUi;
  const COMP = 240; const U32 = 5;

  Planner.page({
    id: 'hw-esp', section: 'setup', order: 240, icon: 'signal', title: 'hw.esp', desc: 'hw.espD', group: G,
    mount(el, ctx) {
      const P = new Map(); let want = 0; const host = h('<div></div>'); let quiet = null; let form = null;
      const target = () => ({ target_system: (ctx.vehicle && ctx.vehicle.sysid) || 1, target_component: COMP });
      const text = (n) => HwCore.wordsToText([1, 2, 3, 4].map((i) => P.get(n + i) || 0));
      const wait = { name: null, ok: null };
      ctx.onMessage('PARAM_VALUE', (m) => {
        if (m.compid !== COMP) return; const n = String(m.fields.param_id).replace(/\0.*$/s, ''); const v = HwCore.toU32(m.fields.param_value); P.set(n, v); want = m.fields.param_count;
        if (wait.name === n && wait.ok) wait.ok(v);
        if (!wait.name) { clearTimeout(quiet); quiet = setTimeout(() => { build(); prog.hide(); }, P.size >= want ? 50 : 1200); prog.set(t('hw.reading'), P.size / Math.max(1, want)); }
      }, { every: true });
      const prog = progress();
      const read = async () => { P.clear(); host.innerHTML = ''; prog.set(t('hw.reading'), 0); await ctx.send('PARAM_REQUEST_LIST', target()); await new Promise((r) => setTimeout(r, 3500)); if (!P.size) { prog.hide(); host.replaceChildren(Kit.note(t('hw.esp.none'), { type: 'warn', icon: 'alert' })); } };
      async function set(n, v) {
        if (P.get(n) === v || !P.has(n)) return true;
        for (let i = 0; i < 3; i++) { const got = await new Promise((r) => { wait.name = n; wait.ok = r; ctx.send('PARAM_SET', { ...target(), param_id: n, param_value: HwCore.toFloat(v), param_type: U32 }); setTimeout(() => r(null), 1500); }); if (got === v) { wait.name = null; return true; } }
        wait.name = null; return false;
      }
      const store = (p) => ctx.send('COMMAND_LONG', { ...target(), command: 245, confirmation: 0, param1: p, param2: 0, param3: 0, param4: 0, param5: 0, param6: 0, param7: 0 });
      const reboot = () => ctx.send('COMMAND_LONG', { ...target(), command: 246, confirmation: 0, param1: 0, param2: 1, param3: 0, param4: 0, param5: 0, param6: 0, param7: 0 });
      function build() {
        const f = form = {}; host.innerHTML = '';
        const T = (k, n, label, attrs = '') => { f[k] = input(text(n), null, `maxlength="16" ${attrs}`); return field(label, f[k]); };
        const N = (k, n, label, attrs = '') => { f[k] = input(P.get(n), null, `type="number" ${attrs}`); return field(label, f[k]); };
        const IP = (k, n, label) => { f[k] = input(HwCore.u32ToIp(P.get(n) || 0), null, ''); return field(label, f[k]); };
        const ap = Kit.card({ title: t('hw.esp.ap'), icon: 'signal' }); ap.body.append(fields(T('ssid', 'WIFI_SSID', 'SSID'), T('pwd', 'WIFI_PASSWORD', t('hw.password'), 'type="password"'), N('ch', 'WIFI_CHANNEL', t('hw.channel'), 'min="1" max="13"'), IP('ip', 'WIFI_IPADDRESS', 'IP')));
        const sta = Kit.card({ title: t('hw.esp.sta'), icon: 'link' }); sta.body.append(fields(T('sssid', 'WIFI_SSIDSTA', 'SSID'), T('spwd', 'WIFI_PWDSTA', t('hw.password'), 'type="password"'), IP('sip', 'WIFI_IPSTA', t('hw.esp.ip')), IP('sgw', 'WIFI_GATEWAYSTA', t('hw.esp.gw')), IP('smask', 'WIFI_SUBNET_STA', t('hw.esp.mask'))));
        const gen = Kit.card({ title: t('hw.general'), icon: 'gear', note: P.has('SW_VER') ? `${t('hw.version')} ${[24, 16, 8].map((s) => (P.get('SW_VER') >>> s) & 255).join('.')}` : '' });
        f.mode = select([[0, t('hw.esp.ap')], [1, t('hw.esp.sta')]], P.get('WIFI_MODE')); f.baud = select([57600, 115200, 230400, 460800, 921600], P.get('UART_BAUDRATE'));
        gen.body.append(fields(field(t('hw.mode'), f.mode), field(t('cf.baud'), f.baud), N('hp', 'WIFI_UDP_HPORT', t('hw.esp.hport'), 'min="1" max="65535"'), N('cp', 'WIFI_UDP_CPORT', t('hw.esp.cport'), 'min="1" max="65535"')));
        const save = Kit.btn(t('hw.writeReboot'), { icon: 'upload', cls: 'primary', online: true }, write);
        const def = Kit.btn(t('hw.factory'), { icon: 'undo', cls: 'danger', online: true }, async () => { if (!(await confirmBox(t('hw.factory'), esc(t('hw.factoryQ')), { okText: t('hw.factory'), danger: true }))) return; await store(2); await store(1); await reboot(); toast(t('pl.done'), { type: 'ok' }); setTimeout(read, 1500); });
        host.append(HwUi.grid(ap, sta, gen), h('<div class="hw-gap"></div>'), row(save, def));
      }
      async function write() {
        const f = form; const bad = (x) => { x.classList.add('invalid'); x.focus(); toast(t('hw.badInput'), { type: 'err' }); };
        for (const x of Object.values(f)) x.classList.remove('invalid');
        if (f.pwd.value.length < 8) { bad(f.pwd); return; } if (!f.ssid.value) { bad(f.ssid); return; }
        const ips = {}; for (const [k, n] of [['ip', 'WIFI_IPADDRESS'], ['sip', 'WIFI_IPSTA'], ['sgw', 'WIFI_GATEWAYSTA'], ['smask', 'WIFI_SUBNET_STA']]) { const v = HwCore.ipToU32(f[k].value); if (v === null || Number.isNaN(HwCore.toFloat(v))) { bad(f[k]); return; } ips[n] = v; }
        const todo = { ...ips }; for (const [k, n] of [['ssid', 'WIFI_SSID'], ['pwd', 'WIFI_PASSWORD'], ['sssid', 'WIFI_SSIDSTA'], ['spwd', 'WIFI_PWDSTA']]) HwCore.textToWords(f[k].value).forEach((w, i) => { todo[`${n}${i + 1}`] = w; });
        for (const [k, n, lo, hi] of [['ch', 'WIFI_CHANNEL', 1, 13], ['hp', 'WIFI_UDP_HPORT', 1, 65535], ['cp', 'WIFI_UDP_CPORT', 1, 65535]]) { const v = Number(f[k].value); if (!Number.isInteger(v) || v < lo || v > hi) { bad(f[k]); return; } todo[n] = v; }
        todo.WIFI_MODE = Number(f.mode.value); todo.UART_BAUDRATE = Number(f.baud.value);
        const list = Object.entries(todo); let i = 0; for (const [n, v] of list) { prog.set(t('hw.writing'), ++i / list.length); if (!(await set(n, v))) { prog.hide(); toast(t('pl.writeFailed', { name: n }), { type: 'err' }); return; } }
        prog.hide(); await store(1); await reboot(); toast(t('hw.rebooting'), { type: 'ok' });
      }
      const b = Kit.btn(t('hw.read'), { icon: 'refresh', online: true }, read);
      el.append(row(b), h('<div class="hw-gap"></div>'), prog, host); Kit.needOnline(ctx, el); new MutationObserver(() => host.querySelectorAll('[data-online]').forEach((x) => { x.disabled = !ctx.online; })).observe(host, { childList: true });
      if (ctx.online) read();
      return () => clearTimeout(quiet);
    },
  });

  Planner.page({
    id: 'hw-bt', section: 'setup', order: 242, icon: 'link', title: 'hw.bt', desc: 'hw.btD', group: G,
    mount(el, ctx) {
      const svc = ctx.svc('hwbt'); const pp = portPicker(ctx, { key: 'bt', noBaud: true });
      const name = input('ArduPilot', null, 'maxlength="20"'); const pin = input('1234', null, 'maxlength="4" inputmode="numeric"'); const baud = select([1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200], 57600);
      const prog = progress(); const log = h('<div class="hw-log"></div>');
      ctx.onSvc('hwbt', 'step', (s) => { if (s.stage === 'scan') prog.set(t('hw.bt.scan', { n: s.baud })); else { prog.set(t('hw.writing'), s.index / s.total); log.append(`${s.sent} → ${s.reply || '—'}\n`); } });
      const go = Kit.btn(t('hw.write'), { icon: 'upload', cls: 'primary' }, async () => { log.textContent = ''; const { path } = pp.value(); const r = await openWith(svc, path, () => svc.apply({ path, name: name.value, pin: pin.value, baud: Number(baud.value) })); prog.hide(); done(r, r && r.ok ? t('hw.bt.done', { n: r.baud }) : ''); });
      const c = Kit.card({ title: t('hw.bt'), icon: 'link' }); c.body.append(Kit.note(t('hw.bt.how'), { icon: 'info' }), pp, fields(field(t('hw.name'), name), field('PIN', pin), field(t('hw.bt.baud'), baud)), row(go), prog, log); el.appendChild(c);
    },
  });

  Planner.page({
    id: 'hw-cubeid', section: 'setup', order: 244, icon: 'user', title: 'hw.cubeid', desc: 'hw.cubeidD', group: G,
    mount(el, ctx) {
      const svc = ctx.svc('hwcubeid'); const prog = progress(); const c = Kit.card({ title: t('hw.fw'), icon: 'download', note: t('hw.cubeid.how') });
      const cancel = Kit.btn(t('common.cancel'), { icon: 'x' }, () => svc.cancel()); cancel.classList.add('hidden');
      const go = (label, ic, src, cls) => Kit.btn(label, { icon: ic, cls, online: true }, async () => { if (ctx.vehicle && ctx.vehicle.armed) { toast(t('hw.disarmFirst'), { type: 'err' }); return; } cancel.classList.remove('hidden'); const r = await svc.flash(src); cancel.classList.add('hidden'); prog.hide(); done(r, r && r.ok ? t('hw.fwDone', { name: r.name }) : ''); });
      ctx.onSvc('hwcubeid', 'progress', (p) => prog.set(t(`hw.st.${p.stage}`), p.stage === 'wait' ? NaN : p.ratio));
      c.body.append(row(go(t('hw.fwLatest'), 'download', 'online', 'primary'), go(t('hw.fwFile'), 'folder', 'file', ''), cancel), prog); el.appendChild(c);
      const p = h('<div></div>'); el.appendChild(p);
      Kit.paramForm(ctx, p, [{ title: t('hw.passthru'), icon: 'swap', note: t('hw.passthruD'), params: ['SERIAL_PASS1', 'SERIAL_PASS2', 'SERIAL_PASSTIMO'] }], { emptyNote: false });
      Kit.needOnline(ctx, el, { banner: false });
      return () => svc.cancel();
    },
  });
})();
