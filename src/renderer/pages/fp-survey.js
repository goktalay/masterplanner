'use strict';

// Uçuş planı: tarama paneli (alan, koridor, sarmal, cephe). Hesap src/fp/grid.js; bu dosya yalnız formu, önizlemeyi ve göreve eklemeyi yapar.
window.FP = window.FP || {};
FP.surveyDefaults = { kind: 'area', camera: '', focal: 5, imageW: 4608, imageH: 3456, sensorW: 6.16, sensorH: 4.62, topDown: true, alt: 100, overlap: 75, sidelap: 60, manual: false, spacing: 25, distance: 40, angle: 0, autoAngle: true, startFrom: 'Home', overshoot1: 0, overshoot2: 0, leadin1: 0, leadin2: 0, alternateLanes: false, minLane: 1, useExtended: true, crossgrid: false,
  width: 80, reverse: false, laps: 10, clockwiseLaps: 0, matchPerimeter: false, height: 30, benches: 1, faceAngle: 80, camPitch: 0, faceDist: 20, flip: false, bermDepth: 5, toeHeight: 0, toepoint: 5, toeRuns: 0, pathHome: false,
  trigger: 'dist', breakTrigger: false, repeatNo: 5, repeatPwm: 1900, repeatCycle: 1, servoNo: 6, servoLow: 1100, servoHigh: 1900, relayNo: 0, useSpeed: false, speed: 5, delay: 0, useHeading: false, heading: 0, spline: false, takeoff: false, takeoffAlt: 30, land: '', split: 1, terrain: 'none', footprints: false, replace: false, advanced: false };

FP.survey = (E, start = {}, group = null) => {
  const { ctx } = E; const g = FP.grid; const o = { ...FP.surveyDefaults, ...(E.prefs.survey || {}), ...start }; let last = null; let points = []; let token = 0; let timer = null;
  const cams = () => [...FP.cameras.map((c) => ({ name: c[0], focal: c[1], imageW: c[2], imageH: c[3], sensorW: c[4], sensorH: c[5] })), ...(E.prefs.cameras || []).map((c) => ({ ...c, own: true }))].sort((a, b) => a.name.localeCompare(b.name));
  const area = (v) => v.kind === 'area'; const face = (v) => v.kind === 'face'; const adv = (v) => v.advanced; const cam = (v) => !v.manual;
  const sec = (label, when) => ({ el: h(`<h4>${esc(label)}</h4>`), when });
  const camBar = h('<div class="fp-row"></div>'); const gsdBox = h(`<div class="fp-field"><label>${esc(t('fp.s.gsd'))}</label><span class="unit-wrap"><input class="input" type="number" data-gsd min="0.1" step="any"><span>cm</span></span></div>`);
  const autoBtn = Kit.btn(t('fp.s.autoAngle'), { icon: 'refresh', cls: 'sm' }, () => { if (E.poly.length > 1) { f.set('angle', Math.round(g.longestAngle(E.poly))); run(); } });
  const N = (k, label, unit, min, max, when, step) => ({ k, label, v: o[k], unit, min, max, when, step }); const B = (k, label, when) => ({ k, label, v: o[k], type: 'check', when }); const L = (k, label, opts, when) => ({ k, label, v: o[k], type: 'select', opts, when });
  const f = FP.fields([
    L('kind', t('fp.s.kind'), ['area', 'corridor', 'spiral', 'face'].map((k) => [k, t(`fp.s.kind.${k}`)])),
    sec(t('fp.s.camera')), B('manual', t('fp.s.manual')),
    { ...L('camera', t('fp.s.camera'), [['', t('fp.s.custom')], ...cams().map((c) => [c.name, c.name])], cam) }, { el: camBar, when: cam },
    N('focal', t('fp.s.focal'), 'mm', 0.5, 2000, (v) => cam(v) && !v.camera), N('sensorW', t('fp.s.sensorW'), 'mm', 0.5, 200, (v) => cam(v) && !v.camera), N('sensorH', t('fp.s.sensorH'), 'mm', 0.5, 200, (v) => cam(v) && !v.camera), N('imageW', t('fp.s.imageW'), 'px', 16, 100000, (v) => cam(v) && !v.camera), N('imageH', t('fp.s.imageH'), 'px', 16, 100000, (v) => cam(v) && !v.camera),
    N('alt', t('fp.f.alt'), 'm', 1, 10000, (v) => !face(v)), N('faceDist', t('fp.s.faceDist'), 'm', 0.5, 2000, face), { el: gsdBox, when: cam },
    N('overlap', t('fp.s.overlap'), '%', 0, 99, cam), N('sidelap', t('fp.s.sidelap'), '%', 0, 99, cam), N('spacing', t('fp.s.spacing'), 'm', 0, 5000, (v) => v.manual), N('distance', t('fp.s.distance'), 'm', 0.5, 5000, (v) => v.manual), B('topDown', t('fp.s.topDown'), cam),
    sec(t('fp.s.pattern')),
    N('angle', t('fp.s.angle'), '°', 0, 360, area), { el: autoBtn, when: area }, N('width', t('fp.s.width'), 'm', 1, 5000, (v) => v.kind === 'corridor'), B('reverse', t('fp.s.reverse'), (v) => v.kind === 'corridor'),
    N('laps', t('fp.s.laps'), '', 1, 500, (v) => v.kind === 'spiral', 1), N('clockwiseLaps', t('fp.s.cwLaps'), '', -1, 500, (v) => v.kind === 'spiral', 1), B('matchPerimeter', t('fp.s.matchPerimeter'), (v) => v.kind === 'spiral'),
    N('height', t('fp.s.height'), 'm', 1, 2000, face), N('faceAngle', t('fp.s.faceAngle'), '°', 5, 90, face), N('camPitch', t('fp.s.camPitch'), '°', 0, 90, face), N('toepoint', t('fp.s.toepoint'), 'm', 0, 500, face), B('flip', t('fp.s.flip'), face),
    N('benches', t('fp.s.benches'), '', 1, 50, (v) => face(v) && adv(v), 1), N('bermDepth', t('fp.s.berm'), 'm', 0, 500, (v) => face(v) && adv(v)), N('toeHeight', t('fp.s.toeHeight'), 'm', -500, 5000, (v) => face(v) && adv(v)), N('toeRuns', t('fp.s.toeRuns'), '', 0, 20, (v) => face(v) && adv(v), 1), B('pathHome', t('fp.s.pathHome'), (v) => face(v) && adv(v)),
    L('startFrom', t('fp.s.startFrom'), ['Home', 'BottomLeft', 'TopLeft', 'BottomRight', 'TopRight'].map((k) => [k, t(`fp.s.start.${k}`)]), (v) => area(v) || v.kind === 'spiral'),
    B('crossgrid', t('fp.s.crossgrid'), area),
    N('overshoot1', t('fp.s.overshoot1'), 'm', -1000, 5000, (v) => area(v) && adv(v)), N('overshoot2', t('fp.s.overshoot2'), 'm', -1000, 5000, (v) => area(v) && adv(v)), N('leadin1', t('fp.s.leadin1'), 'm', -1000, 5000, (v) => area(v) && adv(v)), N('leadin2', t('fp.s.leadin2'), 'm', -1000, 5000, (v) => area(v) && adv(v)),
    B('alternateLanes', t('fp.s.alternate'), (v) => area(v) && adv(v)), N('minLane', t('fp.s.minLane'), '', 1, 50, (v) => area(v) && adv(v) && v.alternateLanes, 1),
    sec(t('fp.s.trigger')), L('trigger', t('fp.s.triggerKind'), [['none', t('fp.s.trig.none')], ['dist', 'DO_SET_CAM_TRIGG_DIST'], ['digicam', 'DO_DIGICAM_CONTROL'], ['setservo', 'DO_SET_SERVO'], ['repeatservo', 'DO_REPEAT_SERVO'], ['relay', 'DO_SET_RELAY']]),
    B('breakTrigger', t('fp.s.breakTrigger'), (v) => ['dist', 'repeatservo', 'relay'].includes(v.trigger) && !face(v)), N('repeatNo', t('fp.s.servoNo'), '', 1, 32, (v) => v.trigger === 'repeatservo', 1), N('repeatPwm', 'PWM', 'µs', 500, 2500, (v) => v.trigger === 'repeatservo', 1), N('repeatCycle', t('fp.s.cycle'), 's', 0, 100, (v) => v.trigger === 'repeatservo'),
    N('servoNo', t('fp.s.servoNo'), '', 1, 32, (v) => v.trigger === 'setservo', 1), N('servoLow', t('fp.s.servoOn'), 'µs', 500, 2500, (v) => v.trigger === 'setservo', 1), N('servoHigh', t('fp.s.servoOff'), 'µs', 500, 2500, (v) => v.trigger === 'setservo', 1), N('relayNo', t('fp.s.relayNo'), '', 0, 15, (v) => v.trigger === 'relay', 1),
    sec(t('fp.s.flight')), N('speed', t('fp.f.speed'), 'm/s', 0.1, 100), B('useSpeed', t('fp.s.useSpeed')), B('takeoff', t('fp.s.takeoff')), N('takeoffAlt', t('fp.s.takeoffAlt'), 'm', 1, 1000, (v) => v.takeoff && !face(v)), L('land', t('fp.s.land'), [['', '—'], ['rtl', 'RTL'], ['land', 'LAND']]),
    L('terrain', t('fp.s.terrain'), [['none', t('fp.s.terrain.none')], ['frame', t('fp.s.terrain.frame')], ['fit', t('fp.s.terrain.fit')]], (v) => !face(v)),
    N('split', t('fp.s.split'), '', 1, 30, (v) => adv(v) && !face(v), 1), N('delay', t('fp.s.delay'), 's', 0, 600, adv), B('useHeading', t('fp.s.useHeading'), (v) => adv(v) && !face(v)), N('heading', t('fp.s.heading'), '°', 0, 360, (v) => adv(v) && !face(v) && v.useHeading), B('spline', t('fp.s.spline'), (v) => adv(v) && !face(v)),
    sec(t('fp.s.display')), B('footprints', t('fp.s.footprints'), cam), B('advanced', t('fp.s.advanced')), B('replace', t('fp.s.replace')),
  ], (k) => { if (k === 'camera') pickCam(); if (k === 'kind') faceTriggers(); if (k === 'manual') paintCam(); if (k === 'angle') f.vals.autoAngle = false; run(); });

  // Cephe taramasında yalnız mesafeyle ya da DO_DIGICAM ile tetikleme vardır
  const faceTriggers = () => { const s = f.input('trigger'); const is = f.vals.kind === 'face'; for (const x of s.options) x.hidden = x.disabled = is && !['none', 'dist', 'digicam'].includes(x.value); if (is && !['none', 'dist', 'digicam'].includes(f.vals.trigger)) f.set('trigger', 'dist'); };
  const camOf = (v) => ({ focal: v.focal, imageW: v.imageW, imageH: v.imageH, sensorW: v.sensorW, sensorH: v.sensorH });
  function pickCam() { const c = cams().find((x) => x.name === f.vals.camera); if (c) for (const k of ['focal', 'imageW', 'imageH', 'sensorW', 'sensorH']) f.set(k, c[k]); paintCam(); }
  function fillCams(name) { const s = f.input('camera'); s.innerHTML = [['', t('fp.s.custom')], ...cams().map((c) => [c.name, c.name])].map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join(''); f.set('camera', name); s.value = name; f.refresh(); paintCam(); }
  function paintCam() {
    camBar.innerHTML = ''; const own = (E.prefs.cameras || []).some((c) => c.name === f.vals.camera);
    camBar.append(Kit.btn(t('fp.s.fromPhoto'), { icon: 'camera', cls: 'sm' }, async () => {
      const r = await ctx.svc('fp').openPhoto({ title: t('fp.s.fromPhoto') }); if (r.canceled) return; if (!r.ok) { E.fail(r); return; } const x = r.exif; const miss = ['focal', 'imageW', 'imageH', 'sensorW', 'sensorH'].filter((k) => !x[k]);
      f.set('camera', ''); f.input('camera').value = ''; for (const k of ['focal', 'imageW', 'imageH', 'sensorW', 'sensorH']) if (x[k]) f.set(k, x[k]); f.refresh(); paintCam(); run(); toast(x.name || r.name, { type: miss.length ? 'warn' : 'ok', sub: miss.length ? t('fp.s.photoMissing') : '' });
    }));
    if (!f.vals.camera) camBar.append(Kit.btn(t('fp.s.saveCamera'), { icon: 'hdd', cls: 'sm' }, async () => { const n = await prompt(t('fp.s.saveCamera'), { label: t('fp.f.name') }); if (!n) return; E.prefs.cameras = [...(E.prefs.cameras || []).filter((c) => c.name !== n), { name: n, ...camOf(f.vals) }]; E.savePrefs(); fillCams(n); }));
    if (own) camBar.append(Kit.btn(t('common.delete'), { icon: 'trash', cls: 'sm' }, () => { E.prefs.cameras = E.prefs.cameras.filter((c) => c.name !== f.vals.camera); E.savePrefs(); fillCams(''); }));
  }
  const gsd = gsdBox.querySelector('input'); gsd.addEventListener('input', () => { const v = Number(gsd.value); if (v > 0) { f.set(f.vals.kind === 'face' ? 'faceDist' : 'alt', Math.round(g.altForGsd(camOf(f.vals), v) * 10) / 10); run(); } });

  const stat = h('<div class="fp-stats"></div>'); const warn = h('<div></div>');
  const need = () => (f.vals.kind === 'corridor' || f.vals.kind === 'face' ? 2 : 3);
  function calc() {
    const v = f.get(); if (v.autoAngle && v.kind === 'area' && E.poly.length > 2) { v.angle = Math.round(g.longestAngle(E.poly)); f.set('angle', v.angle); }
    const c = v.manual ? null : g.camera(camOf(v), v.kind === 'face' ? v.faceDist : v.alt, v); if (c && document.activeElement !== gsd) gsd.value = c.gsd.toFixed(2);
    const spacing = c ? c.spacing : v.spacing; const distance = c ? c.distance : v.distance; const home = E.doc.home ? [E.doc.home.lat, E.doc.home.lon] : null; const poly = E.poly; let pts = [];
    if (poly.length >= need()) {
      const q = { ...v, polygon: poly, line: poly, spacing, distance, home, minLane: v.alternateLanes ? v.minLane : 0 };
      pts = v.kind === 'area' ? g.createCross(q) : v.kind === 'corridor' ? g.createCorridor(q) : v.kind === 'spiral' ? g.createSpiral(q) : g.createFace({ ...q, distance: v.faceDist, vertSpacing: c ? (1 - v.overlap / 100) * (v.topDown ? c.footH : c.footW) : v.distance });
    }
    const hs = v.kind === 'face' && c ? (1 - v.sidelap / 100) * (v.topDown ? c.footW : c.footH) : spacing;
    let photos = null; if (v.kind === 'face' && pts.length) { const r = g.facePhotos(pts, hs); photos = v.trigger === 'none' ? 0 : r.photos; if (v.trigger === 'digicam') pts = r.points; }
    return { v, c, spacing: hs, distance, pts, home, photos };
  }
  function run() { clearTimeout(timer); timer = setTimeout(update, 60); }
  async function update() {
    const my = ++token; last = calc(); const { v, c, spacing, distance, pts, home } = last; points = pts; warn.innerHTML = ''; apply.disabled = !pts.length;
    if (!pts.length) { E.preview = null; E.draw(); stat.innerHTML = ''; warn.appendChild(Kit.note(E.poly.length < need() ? t(need() === 2 ? 'fp.s.needLine' : 'fp.s.needPolygon') : t('fp.s.tooDense'), { type: 'warn', icon: 'alert' })); if (E.poly.length < need()) warn.appendChild(Kit.btn(t('fp.poly.draw'), { icon: 'polygon', cls: 'sm' }, () => E.drawPoly(need() === 2 ? 'line' : 'poly'))); return; }
    const s = g.stats(pts, { polygon: v.kind === 'area' || v.kind === 'spiral' ? E.poly : null, home, speed: v.speed, spacing: v.trigger === 'none' && v.manual && !v.spacing ? 0 : spacing, gsd: c ? c.gsd : 0 });
    const row = (l, x) => `<div><small>${esc(l)}</small><b>${esc(x)}</b></div>`;
    const base = [s.area ? row(t('fp.s.area'), s.area > 1e6 ? `${(s.area / 1e6).toFixed(2)} km²` : `${(s.area / 1e4).toFixed(2)} ha`) : '', row(t('fp.s.route'), Kit.dist(s.distance)), row(t('fp.s.time'), formatDuration(s.time * 1000)), row(t('fp.s.photos'), last.photos === null ? s.photos : last.photos), row(t('fp.s.strips'), s.strips), row(t('fp.s.spacing'), `${spacing.toFixed(1)} m`), v.kind === 'spiral' || v.kind !== 'face' ? row(t('fp.s.distance'), `${distance.toFixed(1)} m`) : '',
      c ? row(t('fp.s.footprint'), `${c.footW.toFixed(0)}×${c.footH.toFixed(0)} m`) : '', s.photoEvery ? row(t('fp.s.photoEvery'), `${s.photoEvery.toFixed(1)} s`) : '', s.shutter ? row(t('fp.s.shutter'), `1/${s.shutter} s`) : '', E.vehicleClass() === 'plane' ? row(t('fp.s.turn'), Kit.dist(s.turnDiameter)) : ''];
    stat.innerHTML = base.join('');
    let feet = null; if (v.footprints && c) { feet = []; let brg = v.angle; const legs = pts; for (let i = 0; i < legs.length && feet.length < 1500; i++) { const q = legs[i]; const n = legs[i + 1]; if (n && (n.lat !== q.lat || n.lon !== q.lon)) brg = FP.geo.bearing(q.lat, q.lon, n.lat, n.lon); if (q.tag === 'M') feet.push(g.footprint(q.lat, q.lon, v.topDown ? c.footW : c.footH, v.topDown ? c.footH : c.footW, v.useHeading ? v.heading : brg)); } }
    E.preview = { points: pts, footprints: feet }; E.draw();
    if (s.photoEvery && s.photoEvery < 1) warn.appendChild(Kit.note(t('fp.s.tooFast'), { type: 'warn', icon: 'alert' }));
    const pick = E.poly.slice(0, 200); const gr = (await Terrain.many(pick)).filter((x) => x !== null); if (my !== token || !gr.length) return; stat.insertAdjacentHTML('beforeend', row(t('fp.s.ground'), `${Math.min(...gr).toFixed(0)}–${Math.max(...gr).toFixed(0)} m`));
  }
  const apply = Kit.btn(t(group ? 'fp.s.update' : 'fp.s.apply'), { icon: 'check', cls: 'primary' }, async () => {
    last = calc(); const { v, spacing } = last; let pts = last.pts; if (!pts.length) return; const land = v.land; const home = last.home;
    if (v.split > 1 && !(v.takeoff && land)) { toast(t('fp.s.splitNeeds'), { type: 'err' }); return; } if (land === 'land' && !home) { toast(t('fp.needHome'), { type: 'err' }); return; }
    if (v.terrain === 'fit' && v.kind !== 'face') { if (!E.doc.home) { toast(t('fp.needHome'), { type: 'err' }); return; } const r = await FP.tools.terrainFit(pts.filter((q) => q.tag !== 'M' || v.trigger === 'digicam'), Terrain.at, E.doc.home.alt, {}); if (r.missing) { toast(t('fp.noTerrain'), { type: 'err' }); return; } pts = r.points; }
    const common = { trigger: v.trigger, spacing, delay: v.delay, land, home, takeoff: v.takeoff, takeoffAlt: v.takeoffAlt, speed: v.useSpeed ? v.speed : 0, speedType: 1, restoreSpeed: E.cruise() };
    const items = v.kind === 'face' ? g.buildFace(pts, { ...common, camPitch: v.camPitch, flip: v.flip, trigger: v.trigger })
      : g.buildMission(pts, { ...common, breakTrigger: v.breakTrigger, repeat: { servo: v.repeatNo, pwm: v.repeatPwm, cycle: v.repeatCycle }, servo: { no: v.servoNo, low: v.servoLow, high: v.servoHigh }, relay: { no: v.relayNo, cycle: v.repeatCycle }, split: v.split, headingHold: v.useHeading ? v.heading : null, spline: v.spline, frame: v.terrain === 'frame' ? 'terrain' : 'rel' });
    const keep = v.replace ? 0 : E.doc.items.filter((i) => i.group !== group || !group).length; if (items.length + keep > 2000) { toast(t('fp.tooMany', { n: items.length + keep }), { type: 'err' }); return; }
    const id = group || `s${Date.now().toString(36)}`; items.forEach((i) => { i.group = id; }); const { replace, ...args } = v; E.prefs.survey = { ...args, autoAngle: true }; E.savePrefs();
    E.commit((d) => {
      let at = v.replace ? 0 : E.insertIndex(); if (v.replace) d.items = []; else if (group) { const i = d.items.findIndex((x) => x.group === group); if (i >= 0) at = i; FP.tools.edit(d.items, (l) => { for (let k = l.length - 1; k >= 0; k--) if (l[k].group === group) l.splice(k, 1); }); }
      FP.tools.insert(d.items, at, items); d.patterns = { ...d.patterns, [id]: { kind: { area: 'survey', spiral: 'survey', corridor: 'corridor', face: 'structure' }[v.kind], args: { fp: 1, o: args, poly: E.poly } } };
    });
    E.sel.clear(); close(); toast(t('fp.added', { n: items.length }), { type: 'ok' });
  });
  const file = Kit.btn('.grid', { icon: 'file' }, (b) => FP.menuAt(b, [
    { label: t('fp.open'), icon: 'folder', action: async () => { const r = await Kit.openText(t('fp.open'), ['grid']); if (!r) return; let d; try { d = g.fromGridXml(r.data !== undefined ? r.data : r); } catch { toast(t('fp.err.not_grid'), { type: 'err' }); return; } if (d.polygon.length) E.setPoly(d.polygon); close(); FP.survey(E, FP.gridArgs(d), group); } },
    { label: t('common.save'), icon: 'hdd', action: () => { const { v, spacing, distance } = calc(); Kit.saveText('survey.grid', g.toGridXml({ ...v, polygon: E.poly, spacing, distance, internals: false, useSpeed: v.useSpeed, spiral: v.kind === 'spiral' }), ['grid']); } }]));
  const close = () => { token++; clearTimeout(timer); E.preview = null; E.onPoly = null; E.setSide(null); E.draw(); };
  const body = h('<div class="fp-panel-body"></div>'); body.append(stat, warn, f.el); const foot = h('<footer class="fp-panel-foot"></footer>'); foot.append(file, h('<span style="flex:1"></span>'), Kit.btn(t('common.cancel'), {}, close), apply);
  const p = h(`<div class="fp-panel" data-panel="survey"><header>${icon('grid')}<b>${esc(t('fp.s.title'))}</b></header></div>`); p.append(body, foot); E.setSide(p, close); E.onPoly = run;
  if (E.tool === 'wp') E.setTool('select'); // panel açıkken yanlış tıklama nokta eklemesin
  if (f.vals.camera) pickCam(); paintCam(); faceTriggers(); update();
};
// .grid dosyasındaki adlar → panel alanları
FP.gridArgs = (d) => { const { polygon, camera, ...r } = d; const known = FP.cameras.some((c) => c[0] === camera); return { ...r, kind: d.spiral ? 'spiral' : 'area', camera: known ? camera : '', manual: !known, autoAngle: false, advanced: true }; };
