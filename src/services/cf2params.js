'use strict';

// Parametre ekleri (Mission Planner ConfigRawParams / ParamFile karşılığı)
//   fast()        @PARAM/param.pck dosyasını MAVFTP ile okur: bütün parametreler tek dosyada, birkaç saniyede. Değerler araca (vehicle.params)
//                 işlenir ve varsayılanlar saklanır. ArduPilot 4.1+ (varsayılanlar 4.4+)
//   defaults()    → { ok, live, list: [[ad, varsayılan]] } (son okunan; bağlantı başına saklanır, çevrimdışı da gelir)
//   frames(q)     ArduPilot deposundaki hazır araç parametre dosyaları; frame(yol) → dosya metni
//   reset()       fabrika ayarları: FORMAT_VERSION (eski: SYSID_SW_MREV) = 0, ardından yeniden başlatma
//   standard()    Mission Planner'ın "standart" saydığı parametre adları (rakamlar # ile)

const pck = require('../cf2/parampck');

const REPO = 'https://api.github.com/repos/ardupilot/ardupilot/contents/Tools/Frame_params';
const RAW = 'https://raw.githubusercontent.com/ardupilot/ardupilot/master/Tools/Frame_params/';
let standard = null;

exports.create = (ctx) => {
  const key = `cf2-defaults-${ctx.connId}`;
  let live = false;
  ctx.onVehicle(() => { live = false; });

  async function get(url, type) {
    let r;
    try { r = await ctx.fetch(url, { headers: { Accept: type, 'User-Agent': 'MasterPlanner' } }); } catch { return { ok: false, error: 'network', detail: ctx.t('cf2.err.network') }; }
    if (r.status === 403 || r.status === 429) return { ok: false, error: 'rate_limited', detail: ctx.t('cf2.err.rate') };
    if (!r.ok) return { ok: false, error: 'http', detail: `HTTP ${r.status}` };
    return { ok: true, text: await r.text() };
  }

  const methods = {
    async fast() {
      const v = ctx.vehicle();
      if (!v || !v.ready) return { ok: false, error: 'not_connected' };
      if (v.firmware === 'px4') return { ok: false, error: 'unsupported' };
      if (v.paramLoading) return { ok: false, error: 'busy', detail: ctx.t('cf2.err.busy') };
      const ftp = ctx.service('cf2ftp');
      let data = null; let last = null;
      for (const file of ['@PARAM/param.pck?withdefaults=1', '@PARAM/param.pck']) {
        last = await ftp.read(file, { chunk: 110 });
        if (last.ok) { data = pck.unpack(last.data); if (data) break; last = { ok: false, error: 'ftp_verify', detail: ctx.t('cf2.err.ftp_verify') }; } else if (['timeout', 'cancelled', 'not_connected'].includes(last.error)) break;
      }
      if (!data) return last;
      if (ctx.vehicle() !== v || !v.ready || v.paramLoading) return { ok: false, error: 'not_connected' };
      v.params.clear(); v.paramIdx.clear();
      v.paramLoading = true;
      try { data.params.forEach((p, i) => v._onParamValue({ param_id: p.name, param_value: p.value, param_type: p.type, param_index: i, param_count: data.params.length })); } finally { v.paramLoading = false; }
      v._deriveFrame();
      v._emit('params', v._paramProgress(true));
      if (data.withDefaults) { ctx.save(key, data.params.map((p) => [p.name, p.def])); live = true; ctx.emit('defaults', { count: data.params.length }); }
      return { ok: true, count: data.params.length, defaults: data.withDefaults };
    },
    defaults: () => { const list = ctx.load(key, null); return { ok: true, live, list: Array.isArray(list) ? list : [] }; },

    async frames() {
      const out = [];
      for (const dir of ['', '/QuadPlanes']) {
        const r = await get(REPO + dir, 'application/vnd.github+json');
        if (!r.ok) return out.length ? { ok: true, list: out } : r;
        let list; try { list = JSON.parse(r.text); } catch { return { ok: false, error: 'http', detail: ctx.t('cf2.err.network') }; }
        for (const f of Array.isArray(list) ? list : []) if (f.type === 'file' && /\.(param|parm)$/i.test(f.name)) out.push({ name: f.name.replace(/\.(param|parm)$/i, ''), path: `${dir ? 'QuadPlanes/' : ''}${f.name}`, size: f.size, quad: !!dir });
      }
      return { ok: true, list: out };
    },
    async frame(p) {
      if (!/^(QuadPlanes\/)?[^/\\]+\.(param|parm)$/i.test(String(p)) || String(p).includes('..')) return { ok: false, error: 'bad_args' };
      return get(RAW + String(p).split('/').map(encodeURIComponent).join('/'), 'text/plain');
    },

    async reset() {
      const v = ctx.vehicle();
      if (!v || !v.ready) return { ok: false, error: 'not_connected' };
      if (v.armed) return { ok: false, error: 'armed', detail: ctx.t('cf2.err.armed') };
      const name = ['FORMAT_VERSION', 'SYSID_SW_MREV'].find((n) => v.params.has(n));
      if (!name) return { ok: false, error: 'unsupported' };
      const r = await v.setParam(name, 0);
      if (!r.ok) return r;
      await new Promise((f) => setTimeout(f, 1000));
      return v.reboot();
    },
    standard: (vehicle) => { if (!standard) standard = require('../data/cf2-standard.json').standard; const k = { heli: 'copter', vtol: 'plane', boat: 'rover' }[vehicle] || vehicle; return { ok: true, list: standard[k] || standard.copter }; },
  };
  return { methods };
};
