'use strict';
// Uzaktan kimlik yayını (MP: OpenDroneID eklentisi): kimlik formu, operatör konumu (NMEA GPS ya da sabit), durum izleme.
const { messages, systemUpdate, validSerial, fromGga } = require('../hw/odid');
const { NmeaReader } = require('../hw/gnss');
const { openPort, portMethods } = require('../hw/ports');

const KEY = 'hwodid';
const GPS_TIMEOUT = 5000;
const STALE = 10000;

function create(ctx) {
  let cfg = { rate: 1, idType: 1, uaType: 2, locationType: 1, classification: 0, categoryEu: 0, classEu: 0, descriptionType: 0, ...(ctx.load(KEY, {}) || {}) };
  let timer = null; let step = 0; let port = null; let gps = null; let status = null; let updateAt = 0; let sent = 0; let sender = 0;
  const operator = () => {
    if (cfg.position === 'fixed') return Number.isFinite(cfg.lat) && Number.isFinite(cfg.lng) ? { lat: cfg.lat, lng: cfg.lng, alt: cfg.alt || 0 } : null;
    return gps && Date.now() - gps.t < GPS_TIMEOUT ? gps : null;
  };
  const state = () => ({ ok: true, running: !!timer, gpsOpen: !!port, gps: gps && { ...gps, age: Date.now() - gps.t }, operator: operator(), sent,
    arm: status && { ...status, age: Date.now() - status.t, stale: Date.now() - status.t > STALE }, serialOk: Number(cfg.idType) !== 1 || validSerial(cfg.uasId) });
  const push = () => ctx.emit('state', state());

  const onMsg = (m) => { if (m.name !== 'OPEN_DRONE_ID_ARM_STATUS') return; sender = m.compid; status = { status: m.fields.status, error: String(m.fields.error || '').replace(/\0.*$/s, ''), compid: m.compid, t: Date.now() }; push(); };
  ctx.session.on('message', onMsg);

  function tick() {
    const v = ctx.vehicle(); if (!v) return;
    const target = { target_system: v.sysid, target_component: sender || 0 };
    const op = operator(); const now = Date.now();
    if (op && cfg.position !== 'fixed' && now - updateAt >= 1000) { updateAt = now; const [n, f] = systemUpdate(op, now); v.send(n, { ...target, ...f }); sent++; }
    const [n, f] = messages(cfg, op, now)[step++ % 4]; v.send(n, { ...target, ...f }); sent++;
    if (step % 4 === 0) push();
  }
  function run() { clearInterval(timer); timer = setInterval(tick, 1000 / (4 * Math.min(5, Math.max(0.2, Number(cfg.rate) || 1)))); }
  const closeGps = async () => { const p = port; port = null; if (p) { p.removeAllListeners('close'); await p.close(); } };

  return {
    methods: {
      ...portMethods(ctx),
      config: () => ({ ok: true, config: cfg, state: state() }),
      save(o) { cfg = { ...cfg, ...o }; ctx.save(KEY, cfg); if (timer) run(); push(); return { ok: true, config: cfg, state: state() }; },
      start() { if (!ctx.vehicle()) return { ok: false, error: 'not_connected' }; if (!String(cfg.uasId || '').trim()) return { ok: false, error: 'hw_id_empty' }; sent = 0; step = 0; run(); push(); return state(); },
      stop() { clearInterval(timer); timer = null; push(); return state(); },
      /** Acil durum bildirimi (Self-ID türü 1). */
      emergency(on, text) { cfg = { ...cfg, descriptionType: on ? 1 : 0, description: on ? String(text || '').slice(0, 23) : '' }; ctx.save(KEY, cfg); push(); return { ok: true, config: cfg }; },
      async gpsOpen({ path, baud }) {
        await closeGps();
        port = await openPort(ctx, { path, baud: baud || 9600 }); port.stream(true);
        const r = new NmeaReader();
        port.on('data', (d) => { for (const b of d) { const m = r.push(b); const g = m && fromGga(m.fields); if (g) { gps = { ...g, t: Date.now() }; push(); } } });
        port.on('close', () => { port = null; push(); });
        push(); return state();
      },
      async gpsClose() { await closeGps(); gps = null; push(); return state(); },
    },
    dispose() { clearInterval(timer); ctx.session.off('message', onMsg); closeGps(); },
  };
}
module.exports = { name: 'hwodid', create };
