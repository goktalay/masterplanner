'use strict';

// Hızlı yazma: yalnız değişen görev öğelerini gönderir (MISSION_WRITE_PARTIAL_LIST; MAVLinkInterface.setWPPartialUpdate). Saf + araç nesnesi.
const M = require('../mav/mission');

const same = (a, b) => ['frame', 'command', 'autocontinue', 'x', 'y'].every((k) => a[k] === b[k]) && ['param1', 'param2', 'param3', 'param4', 'z'].every((k) => (Number.isFinite(a[k]) ? a[k] : 0) === (Number.isFinite(b[k]) ? b[k] : 0));
const eq = (a, b) => a.length === b.length && a.every((it, i) => same(it, b[i]));

// Eski ve yeni belge → { full: true } (sayı ya da çit/toplanma değişti) | { none: true } | { start, end, items }
function plan(before, after, firmware = 'ardupilot') {
  if (!before || firmware === 'px4') return { full: true };
  const a = M.toMav(M.normalize(before), { firmware }); const b = M.toMav(M.normalize(after), { firmware });
  if (a.mission.length !== b.mission.length || !eq(a.fence, b.fence) || !eq(a.rally, b.rally)) return { full: true };
  let start = -1; let end = -1; b.mission.forEach((it, i) => { if (!same(it, a.mission[i])) { if (start < 0) start = i; end = i; } });
  return start < 0 ? { none: true } : { start, end, items: b.mission };
}

// v: Vehicle. → { ok, count, partial } | { ok: false, error }
async function write(v, doc) {
  const p = plan(v.mission, doc, v.firmware);
  if (p.none) return { ok: true, count: 0, partial: true };
  if (p.full) return v.uploadMission(doc);
  const total = p.end - p.start + 1;
  const r = await v._missionOp(async () => {
    const res = await v._missionStep((x) => {
      let tries = 0; let got = false; const sent = new Set();
      const begin = () => { if (!v._send('MISSION_WRITE_PARTIAL_LIST', { ...v._missionTarget(0), start_index: p.start, end_index: p.end })) { x.finish({ ok: false, error: 'not_connected' }); return; } x.arm(() => (tries++ >= 2 ? x.finish({ ok: false, error: 'timeout' }) : begin()), v.missionRetryMs); };
      x.on = (name, f) => {
        if ((f.mission_type || 0) !== 0) return;
        if (name === 'MISSION_REQUEST_INT' || name === 'MISSION_REQUEST') {
          const it = p.items[f.seq]; if (!it || f.seq < p.start || f.seq > p.end) return; got = true; sent.add(f.seq);
          v._send('MISSION_ITEM_INT', { ...it, ...v._missionTarget(0) }); v._missionProgress('upload', 'mission', sent.size, total);
          x.arm(() => x.finish({ ok: false, error: 'timeout' }), v.missionItemTimeoutMs);
        } else if (name === 'MISSION_ACK') { if (f.type !== 0) x.finish({ ok: false, error: `result_${f.type}` }); else if (got && sent.size >= total) x.finish({ ok: true }); }
      };
      v._missionProgress('upload', 'mission', 0, total); begin();
    });
    if (res.ok) { v._setMission(M.normalize(doc)); v._touch(true); }
    return res;
  });
  if (r.ok) return { ok: true, count: total, partial: true };
  return ['busy', 'not_connected', 'disconnected'].includes(r.error) ? r : v.uploadMission(doc); // araç kısmi yazmayı bilmiyor: tamamı yazılır
}

module.exports = { plan, write };
