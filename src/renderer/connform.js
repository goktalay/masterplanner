'use strict';

// Bağlantı formu: tür (Seri / TCP / UDP / UDPCI) ve o türün bilgileri. → { id, open } ya da null
async function editConnection(conn, { folderId = null } = {}) {
  const c = conn ? { ...conn } : { ...SCHEMA.normalize({ port: undefined, localPort: undefined }), host: '127.0.0.1', folderId };
  if (!conn) { try { const last = JSON.parse(localStorage.getItem('lastType') || '""'); if (SCHEMA.TYPES[last]) c.type = last; } catch { /* yok */ } }
  const COLORS = ['', '#22d3ee', '#34d399', '#fbbf24', '#f87171', '#a78bfa', '#6366f1', '#f472b6'];
  const val = (v) => esc(v === null || v === undefined ? '' : v);
  const body = h(`<div class="cf">
    <div class="field"><label>${esc(t('cf.name'))}</label><input class="input" data-k="name" maxlength="120" value="${val(c.name)}" placeholder="${esc(t('cf.namePh'))}"></div>
    <div class="field"><label>${esc(t('cf.type'))}</label>
      <div class="cf-types" id="types">${SCHEMA.TYPE_IDS.map((k) => `<button type="button" data-t="${k}" style="--c:${SCHEMA.TYPES[k].color}">${icon(SCHEMA.TYPES[k].icon)}<b>${esc(t(`cf.t.${k}`))}</b></button>`).join('')}</div>
      <small class="set-hint" id="typeHint"></small></div>
    <div class="row c-3-1" data-for="serial">
      <div class="field"><label>${esc(t('cf.serialPort'))}</label>
        <div class="src-pick"><input class="input" data-k="serialPort" list="ports" spellcheck="false" value="${val(c.serialPort)}" placeholder="${esc(t('cf.serialPh'))}"><datalist id="ports"></datalist>
          <button class="btn" type="button" id="scan">${icon('refresh')}${esc(t('cf.scan'))}</button></div>
        <div class="cf-ports" id="portList"></div></div>
      <div class="field"><label>${esc(t('cf.baud'))}</label><input class="input" data-k="baud" list="bauds" inputmode="numeric" value="${val(c.baud)}"><datalist id="bauds">${SCHEMA.BAUDS.map((b) => `<option value="${b}">`).join('')}</datalist></div>
    </div>
    <div class="row c-3-1" data-for="tcp udpci">
      <div class="field"><label>${esc(t('cf.host'))}</label><input class="input" data-k="host" spellcheck="false" value="${val(c.host)}" placeholder="127.0.0.1"></div>
      <div class="field"><label>${esc(t('cf.port'))}</label><input class="input" data-k="port" inputmode="numeric" value="${val(c.port)}"></div>
    </div>
    <div class="field" data-for="udp"><label>${esc(t('cf.localPort'))}</label><input class="input" data-k="localPort" inputmode="numeric" value="${val(c.localPort)}"></div>
    <div class="row c-1-1">
      <div class="field"><label>${esc(t('cf.vehicle'))}</label><select class="input" data-k="vehicle">${SCHEMA.VEHICLES.map((v) => `<option value="${v}" ${v === c.vehicle ? 'selected' : ''}>${esc(t(`cf.v.${v}`))}</option>`).join('')}</select></div>
      <div class="field"><label>${esc(t('cf.color'))}</label><div class="cf-colors" id="colors">${COLORS.map((x) => `<button type="button" data-c="${x}" style="--c:${x || 'var(--border-strong)'}" class="${x === (c.color || '') ? 'on' : ''}">${x ? '' : icon('x')}</button>`).join('')}</div></div>
    </div>
    <details class="cf-adv"><summary>${icon('chevronRight')}${esc(t('cf.advanced'))}</summary>
      <div class="cf-adv-in">
        <label class="check"><input type="checkbox" data-k="autoReconnect" ${c.autoReconnect ? 'checked' : ''}><span>${esc(t('cf.autoReconnect'))}</span></label>
        <label class="check"><input type="checkbox" data-k="loadParams" ${c.loadParams ? 'checked' : ''}><span>${esc(t('cf.loadParams'))}</span></label>
        <label class="check"><input type="checkbox" data-k="recordTlog" ${c.recordTlog ? 'checked' : ''}><span>${esc(t('cf.recordTlog'))}</span></label>
        <div class="row c-1-1">
          <div class="field"><label>${esc(t('cf.streamRate'))}</label><select class="input" data-k="streamRate">${[1, 2, 4, 5, 10, 20, 50].map((n) => `<option value="${n}" ${n === c.streamRate ? 'selected' : ''}>${n} Hz</option>`).join('')}</select></div>
          <div class="field"><label>${esc(t('cf.gcsSysid'))}</label><input class="input" type="number" min="1" max="255" data-k="gcsSysid" value="${val(c.gcsSysid)}"></div>
        </div>
        <div class="field"><label>${esc(t('cf.notes'))}</label><textarea class="input" data-k="notes" rows="2">${val(c.notes)}</textarea></div>
      </div></details>
  </div>`);
  const q = (s) => body.querySelector(s);
  const field = (k) => q(`[data-k="${k}"]`);
  let type = c.type;
  let color = c.color || '';
  const portTouched = { v: !!conn };
  field('port').addEventListener('input', () => { portTouched.v = true; });
  const setType = (k) => {
    type = k;
    body.querySelectorAll('#types button').forEach((b) => b.classList.toggle('on', b.dataset.t === k));
    body.querySelectorAll('[data-for]').forEach((el) => el.classList.toggle('hidden', !el.dataset.for.split(' ').includes(k)));
    q('#typeHint').textContent = t(`cf.h.${k}`);
    if (!portTouched.v) field('port').value = k === 'udpci' ? 14550 : 5760;
    if (k === 'serial') scan(true);
  };
  body.querySelectorAll('#types button').forEach((b) => (b.onclick = () => setType(b.dataset.t)));
  q('#colors').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; color = b.dataset.c; body.querySelectorAll('#colors button').forEach((x) => x.classList.toggle('on', x === b)); };
  async function scan(quiet) {
    const list = await window.api.serialPorts();
    q('#ports').innerHTML = list.map((p) => `<option value="${esc(p.path)}">${esc(p.manufacturer || '')}</option>`).join('');
    q('#portList').innerHTML = list.map((p) => `<button type="button" class="chip" data-p="${esc(p.path)}" title="${esc([p.manufacturer, p.friendlyName, p.serialNumber].filter(Boolean).join(' · '))}">${esc(p.path)}${p.friendlyName || p.manufacturer ? `<small>${esc((p.friendlyName || p.manufacturer).replace(/\s*\(COM\d+\)$/i, ''))}</small>` : ''}</button>`).join('');
    if (list.length && !field('serialPort').value) field('serialPort').value = list[0].path;
    if (!quiet) toast(list.length ? t('cf.portsFound', { n: list.length }) : t('cf.noPorts'), { type: list.length ? 'ok' : 'err' });
  }
  q('#scan').onclick = () => scan(false);
  q('#portList').onclick = (e) => { const b = e.target.closest('[data-p]'); if (b) field('serialPort').value = b.dataset.p; };
  setType(type);

  const submit = async (open) => {
    const form = { ...c, type, color };
    body.querySelectorAll('[data-k]').forEach((el) => { form[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.value; el.classList.remove('invalid'); });
    const r = await window.api.saveConnection(form);
    if (!r.ok) { for (const k of r.invalid || []) field(k).classList.add('invalid'); toast(t('cf.invalid'), { type: 'err' }); return false; }
    localStorage.setItem('lastType', JSON.stringify(type));
    return { id: r.id, open };
  };
  return openModal({
    title: conn ? t('cf.editTitle') : t('cf.newTitle'), iconName: conn ? 'gear' : 'plus', width: 600, body,
    buttons: [
      { label: t('common.cancel'), value: null },
      { label: t('common.save'), onClick: () => submit(false) },
      { label: t('cf.saveOpen'), icon: 'open', cls: 'primary', onClick: () => submit(true) },
    ],
  });
}
