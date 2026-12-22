'use strict';

// Planner oturumları (ana süreç): her açık planner penceresi için bir araç bağlantısı.
// Bağlantı çalışmazsa oturum "çevrimdışı" kalır; istenirse arka planda yeniden denenir. Olaylar o pencereye gider:
//   'planner:state'  { status, error, retrying, vehicle: snapshot }      en çok ~5 Hz
//   'planner:msgs'   [{ name, sysid, compid, fields, t }]                 10 Hz; her tür için SON ileti (abone olunanların hepsi)
//   'planner:text' / 'planner:params' / 'planner:param' / 'planner:calibration' / 'planner:mission' / 'planner:peers' / 'planner:replay'
// status: 'connecting' (ilk deneme) | 'online' (araçtan kalp atışı geliyor) | 'offline'

const { EventEmitter } = require('events');
const path = require('path');
const { MavVehicle } = require('./mav/vehicle');
const { TlogWriter, ReplayLink } = require('./mav/tlog');
const SCHEMA = require('./schema');

const RETRY_MS = 5000;
const NO_HEARTBEAT_MS = 6000;

// Pencerelerin çağırabildiği araç işlevleri
const METHODS = new Set(['arm', 'setMode', 'motorTest', 'motorStop', 'calibrate', 'reboot', 'saveRcLimits', 'fetchParams', 'setParam', 'command', 'takeoff', 'land', 'rtl', 'hold', 'goto', 'setAltitude',
  'uploadMission', 'downloadMission', 'clearMission', 'startMission', 'pauseMission', 'resumeMission', 'setMissionCurrent', 'send', 'selectVehicle']);

const TYPE_HINT = { copter: 'copter', plane: 'plane', vtol: 'vtol', heli: 'heli', rover: 'rover', boat: 'rover', sub: 'sub' };

// Aynı ada sahip ama birden çok kaynağı olan iletiler (batarya 1/2, pusula 1/2…) ayrı tutulur
const INSTANCE_FIELDS = ['id', 'compass_id', 'sensor_id', 'port', 'gps_id', 'ICAO_address', 'name', 'index', 'instance'];
function latestKey(m) {
  let k = `${m.name}:${m.sysid}:${m.compid}`;
  if (m.name !== 'PARAM_VALUE' && m.fields) for (const f of INSTANCE_FIELDS) if (m.fields[f] !== undefined && typeof m.fields[f] !== 'object') { k += `:${m.fields[f]}`; break; }
  return k;
}

// deps: { emit(channel, payload), logDir() → klasör, offlineParams: { get(), set(list) } }
class PlannerSession extends EventEmitter {
  constructor(conn, deps) {
    super();
    this.on('error', () => {});
    this.setMaxListeners(100);
    this.conn = conn;
    this.deps = deps;
    this.vehicle = null;
    this.status = 'offline';
    this.error = null;
    this.wanted = false;
    this.retryTimer = null;
    this.hbTimer = null;
    this.tlog = null;
    this.texts = [];
    this.latest = new Map();
    this.queue = [];
    this.subs = new Set();
    this.replay = null;
    this.signingKey = null;
    this.paramsLoaded = false;
    this.pump = setInterval(() => this._pump(), 100);
  }

  snapshot() {
    return { status: this.status, error: this.error, retrying: this.wanted && this.status !== 'online' && this.conn.autoReconnect, replay: !!this.replay, vehicle: this.vehicle ? this.vehicle.snapshot() : null, tlog: this.tlog && this.tlog.file ? this.tlog.file : null };
  }

  _state() { const s = this.snapshot(); this.deps.emit('planner:state', s); this.emit('state', s); }

  _set(status, error = null) {
    const changed = status !== this.status || error !== this.error;
    this.status = status;
    this.error = error;
    if (changed) this._state();
  }

  // Bağlantıyı aç. İlk deneme başarısızsa "çevrimdışı" kalır ve (ayar açıksa) 5 sn'de bir yeniden denenir.
  async connect() {
    this.wanted = true;
    clearTimeout(this.retryTimer);
    if (this.replay) await this.stopReplay(false);
    return this._open(SCHEMA.linkConfig(this.conn));
  }

  async _open(cfg, extra = {}) {
    this._drop();
    const v = new MavVehicle(cfg, { gcsSysid: this.conn.gcsSysid, streamRate: this.conn.streamRate, vehicleHint: TYPE_HINT[this.conn.vehicle], ...extra });
    if (this.signingKey) v.setSigning(this.signingKey);
    this.vehicle = v;
    this.paramsLoaded = false;
    this._bind(v);
    this._set('connecting', null);
    this.emit('vehicle', v);
    const r = await v.connect();
    if (this.vehicle !== v) return { ok: false, error: 'superseded' };
    if (!r.ok) { this._set('offline', r.error || 'io'); this._retry(); return r; }
    clearTimeout(this.hbTimer);
    this.hbTimer = setTimeout(() => { if (this.vehicle === v && !v.linked) this._set('offline', v.error || 'no_heartbeat'); }, NO_HEARTBEAT_MS);
    this._state();
    return { ok: true };
  }

  _bind(v) {
    const live = (fn) => (...a) => { if (this.vehicle === v) { try { fn(...a); } catch { /* pencere kapanmış olabilir */ } } };
    v.on('state', live((s) => {
      if (s.linked) {
        clearTimeout(this.hbTimer);
        if (this.status !== 'online') {
          this.status = 'online'; this.error = null;
          this.emit('online', v);
          if (this.conn.loadParams && !this.paramsLoaded && !this.replay) { this.paramsLoaded = true; setTimeout(() => { if (this.vehicle === v && v.linked) v.fetchParams().catch(() => {}); }, 800); }
        }
      } else if (this.status === 'online') {
        this.status = 'offline'; this.error = s.error || 'no_heartbeat';
        this.emit('offline', v);
      }
      // Hat kapandıysa (seri kablo çekildi) baştan dene; TCP kendi içinde yeniden bağlanır
      if (!s.connected && this.wanted && !this.replay && this.status !== 'connecting') { this.status = 'offline'; this.error = s.error || this.error || 'link_closed'; this._retry(); }
      this._state();
    }));
    v.on('message', live((m) => {
      if (this.conn.recordTlog && !this.replay) { if (!this.tlog) this.tlog = new TlogWriter(this.deps.logDir()); this.tlog.write(m.raw); }
      if (!m.fields) return;
      const e = { name: m.name, sysid: m.sysid, compid: m.compid, fields: m.fields, t: Date.now() };
      if (this.subs.has(m.name) || this.subs.has('*')) { if (this.queue.length < 5000) this.queue.push(e); } else this.latest.set(latestKey(m), e);
      this.emit('message', m);
    }));
    v.on('tx', live((buf) => { if (this.tlog && !this.replay) this.tlog.write(buf); }));
    v.on('statustext', live((m) => { this.texts.push(m); if (this.texts.length > 1000) this.texts.shift(); this.deps.emit('planner:text', m); this.emit('text', m); }));
    v.on('params', live((p) => {
      this.deps.emit('planner:params', p);
      if (p.done) { const list = v.getParams(); this.deps.emit('planner:paramlist', list); if (list.length && p.received >= p.total && !this.replay) this.deps.offlineParams.set(list); }
    }));
    v.on('param', live((p) => { if (!v.paramLoading) this.deps.emit('planner:param', p); }));
    v.on('calibration', live((c) => this.deps.emit('planner:calibration', c)));
    v.on('mission', live((p) => this.deps.emit('planner:mission', p)));
    v.on('peers', live((p) => this.deps.emit('planner:peers', p)));
  }

  _pump() {
    if (!this.latest.size && !this.queue.length) return;
    const out = [...this.queue, ...this.latest.values()];
    this.queue = [];
    this.latest.clear();
    this.deps.emit('planner:msgs', out);
  }

  // Bu iletilerin (ya da '*') yalnız sonuncusu değil hepsi pencereye gönderilsin
  subscribe(names) { this.subs = new Set((names || []).map(String)); }

  _retry() {
    clearTimeout(this.retryTimer);
    if (!this.wanted || !this.conn.autoReconnect || this.replay) return;
    this.retryTimer = setTimeout(() => { if (this.wanted && this.status !== 'online' && !this.replay) this._open(SCHEMA.linkConfig(this.conn)).catch(() => {}); }, RETRY_MS);
  }

  _drop() {
    clearTimeout(this.hbTimer);
    const v = this.vehicle;
    this.vehicle = null;
    if (v) { v.removeAllListeners(); v.on('error', () => {}); try { v.disconnect(); } catch { /* yok */ } this.emit('dropped', v); }
    if (this.tlog) { this.tlog.close(); this.tlog = null; }
  }

  disconnect() {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    this._drop();
    this.replay = null;
    this._set('offline', 'user');
    this._state();
  }

  // --- Kayıt oynatma: .tlog canlı araç gibi gösterilir ---
  async startReplay(file) {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    const link = new ReplayLink({ file });
    this.replay = link;
    link.on('progress', (p) => { if (this.replay === link) this.deps.emit('planner:replay', p); });
    const r = await this._open({ type: 'replay' }, { createLink: () => link });
    if (!r.ok) { this.replay = null; this._state(); }
    return r;
  }

  replayControl(op, value) {
    const l = this.replay;
    if (!l) return { ok: false, error: 'not_connected' };
    if (op === 'play') l.play(); else if (op === 'pause') l.pause(); else if (op === 'seek') l.seek(value); else if (op === 'speed') l.setSpeed(value); else return { ok: false, error: 'invalid' };
    return { ok: true, ...l.progress() };
  }

  async stopReplay(reconnect = true) {
    if (!this.replay) return { ok: true };
    this._drop();
    this.replay = null;
    this.deps.emit('planner:replay', null);
    this._set('offline', 'user');
    return reconnect ? this.connect() : { ok: true };
  }

  async call(method, args) {
    if (!this.vehicle) return { ok: false, error: 'not_connected' };
    if (!METHODS.has(method) || typeof this.vehicle[method] !== 'function') return { ok: false, error: 'unsupported' };
    if (this.replay) return { ok: false, error: 'not_connected' };
    try {
      const r = await this.vehicle[method](...(Array.isArray(args) ? args : []));
      return r === undefined ? { ok: true } : r;
    } catch (e) { return { ok: false, error: 'error', detail: String((e && e.message) || e) }; }
  }

  params() { const v = this.vehicle; const list = v ? v.getParams() : []; return list.length ? { list, live: true } : { list: this.deps.offlineParams.get() || [], live: false }; }

  close() {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    clearInterval(this.pump);
    this._drop();
    this.emit('close');
    this.removeAllListeners();
  }
}

module.exports = { PlannerSession, METHODS, logFolder: (root, name) => path.join(root, String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 80) || 'vehicle') };
