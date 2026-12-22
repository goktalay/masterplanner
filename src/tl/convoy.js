'use strict';

// Görev yolunda konvoy (Swarm/WaypointLeader/DroneGroup.cs): araçlar "hava lideri"nin görev yolunu izler, "yer lideri"nin
// konumuna göre Lead kadar önden, Separation aralıklarla dizilir. Durum makinesi saf: do(...) geri çağrısıyla komut ister.
const S = require('./swarm');
const { distance } = require('./geo');

const nearestIsEnd = (path, p) => S.nearest(path, p) > path.length - 100; // son 10 m
const DEFAULTS = { separation: 5, lead: 20, offPathTrigger: 10, altSep: 2, altInterleave: false, v: false, wpnavAccel: 1 };
class Convoy {
  // act(id, iş, veri): 'mode' | 'arm' | 'accel' (m/s², null: eski değer) | 'takeoff' (yükseklik) | 'go' { lat, lon, alt, vx, vy, vz }
  constructor(cfg, act) { this.c = { ...DEFAULTS, ...cfg }; this.act = act; this.state = 'idle'; this.path = []; this.wps = []; this.waits = new Map(); this.launched = new Set(); this.landAt = new Map(); this.note = ''; }

  // wps: hava liderinin görevi (ilki ev)
  start(wps, units, air, ground) { this.wps = wps; this.path = S.genPath(wps); if (this.path.length < 2) return 'tl_no_path'; this.air = air; this.ground = ground; this.targetAlt = this.path[this.path.length - 1].alt; this.order = [air, ...units.filter((u) => u.id !== air && u.id !== ground).map((u) => u.id)]; this.state = 'takeoff'; return null; }

  once(id, key, now, ms, fn) { const k = `${id}:${key}`; if ((this.waits.get(k) || 0) > now) return; this.waits.set(k, now + ms); fn(); }

  tick(units, now = Date.now()) {
    if (this.state === 'idle') return; const by = new Map(units.map((u) => [u.id, u])); const list = this.order.map((id) => by.get(id)).filter(Boolean); const air = by.get(this.air); const gnd = by.get(this.ground); const c = this.c;
    if (!air || !gnd) { this.note = 'lost'; return; } this.note = '';
    const go = (u, p, v) => this.act(u.id, 'go', { ...p, ...(v || {}) });
    // Çarpışma: ayrışma komutu o turun hareketinin yerine geçer
    if (['flytouser', 'followuser', 'rth'].includes(this.state)) { const fix = S.collisions(list, c.separation, c.altSep); if (fix) { this.note = 'separate'; for (const f of fix) this.act(f.id, 'go', { lat: f.lat, lon: f.lon, alt: f.alt }); return; } }
    if (this.state === 'takeoff') {
      const pos = S.along(this.path, { lat: this.wps[0].lat, lon: this.wps[0].lon }, list.length * c.separation, c.separation); let ready = 0;
      for (let a = 0; a < list.length; a++) {
        const u = list[a]; const alt = this.targetAlt + c.altSep * (a % 3); const spot = pos[a] || pos[pos.length - 1]; if (!spot) return;
        if (!u.armed || u.alt < alt - 0.5) {
          if (u.mode !== 'GUIDED') this.once(u.id, 'mode', now, 2000, () => this.act(u.id, 'mode', 'GUIDED'));
          else if (!u.armed) { this.launched.delete(u.id); this.once(u.id, 'arm', now, 3000, () => this.act(u.id, 'arm')); } else if (!this.launched.has(u.id)) { this.launched.add(u.id); this.act(u.id, 'takeoff', alt); }
          if (!u.armed) break; // motoru çalışmayan aracın arkasındakiler bekler
          continue; // tırmanışta konum komutu verilmez
        }
        go(u, { lat: spot.lat, lon: spot.lon, alt }); if (distance(u, spot) < c.separation) ready++; else if (a % 3 === 2) break;
      }
      if (ready === list.length) this.state = 'flytouser'; return;
    }
    if (this.state === 'flytouser' || this.state === 'rth') {
      // Her ikisi de yol boyunca ileri uçar; dönüş, yolun sonuna varınca başlar
      const pos = S.along(this.path, air, c.separation, c.separation); const end = this.path[this.path.length - 1];
      if (!pos.length) { if (distance(air, end) < c.separation) { if (this.state === 'flytouser') this.home(list); else this.state = 'landalt'; } else if (nearestIsEnd(this.path, air)) go(air, end); return; }
      list.forEach((u, b) => { const p = pos[b]; if (p) go(u, { lat: p.lat, lon: p.lon, alt: p.alt + (c.altInterleave ? (b % 2) * c.altSep : 0) }); });
      if (this.state === 'flytouser') { const f = this.follow(gnd)[0]; if (f && distance(air, f) < c.separation) { for (const u of list) this.act(u.id, 'accel', c.wpnavAccel); this.state = 'followuser'; } }
      return;
    }
    if (this.state === 'followuser') {
      if (S.offPath(this.wps, gnd) > c.offPathTrigger) { this.home(list); return; }
      const pos = this.follow(gnd); const v = { vx: gnd.vx / 3, vy: gnd.vy / 3, vz: 0 };
      list.forEach((u, b) => { const p = pos[b]; if (p) go(u, { lat: p.lat, lon: p.lon, alt: p.alt + (c.altInterleave ? (b % 2) * c.altSep : 0) }, v); }); return;
    }
    if (this.state === 'landalt') {
      let ok = true; list.forEach((u, e) => { if (!this.landAt.has(u.id)) this.landAt.set(u.id, { lat: u.lat, lon: u.lon, alt: this.targetAlt + c.altSep * e }); const p = this.landAt.get(u.id); go(u, p); if (u.armed && u.alt < p.alt - 0.5) ok = false; }); if (ok) { for (const u of list) if (u.armed) this.act(u.id, 'mode', 'RTL'); this.state = 'land'; } return;
    }
    if (this.state === 'land') { // yükseklikleri ayrılmış araçlar RTL ile döner; RTL'e geçmeyen yeniden istenir
      const up = list.filter((u) => u.armed); if (!up.length) { this.state = 'idle'; return; }
      for (const u of up) if (u.mode !== 'RTL' && u.mode !== 'LAND') this.once(u.id, 'rtl', now, 2000, () => this.act(u.id, 'mode', 'RTL'));
    }
  }

  follow(g) { return (this.c.v ? S.alongV : S.along)(this.path, g, this.c.lead, this.c.separation); }

  home(list) { for (const u of list) this.act(u.id, 'accel', null); this.state = 'rth'; }

  stop() { this.state = 'idle'; this.waits.clear(); this.launched.clear(); this.landAt.clear(); }
}
module.exports = { Convoy, DEFAULTS };
