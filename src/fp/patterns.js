'use strict';

// Uçuş planı: otomatik noktalar (FlightPlanner Auto WP menüsü, CircleSurveyMission, yazı, arama desenleri). Hepsi mission.js öğe listesi döndürür. (saf)
(function (root) {
  const node = typeof module !== 'undefined' && module.exports;
  const G = node ? require('./geo') : root.FP.geo;
  const { mk } = node ? require('./grid') : root.FP.grid;
  const wp = (cmd, q, alt, frame, p) => mk(cmd, p || [], { lat: q[0], lon: q[1], alt, frame: frame || 'rel' });
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // Dairesel noktalar: ilk nokta startAngle'da, kapanış noktası dahil. direction 1: saat yönü, -1: ters
  function circle({ lat, lon, radius = 50, points = 20, direction = 1, startAngle = 0, alt = 100, frame }) {
    const n = clamp(Math.round(points), 3, 360); const out = [];
    for (let i = 0; i <= n; i++) out.push(wp(16, G.newpos(lat, lon, startAngle + (direction < 0 ? -1 : 1) * (360 / n) * i, radius), alt, frame));
    return out;
  }
  // Spline helis: merkeze bakış; ilk tur en alt irtifada, sonra tur başına altStep tırmanış, son nokta en üst irtifada
  function splineCircle({ lat, lon, radius = 50, minAlt = 5, maxAlt = 20, altStep = 5, startAngle = 0, frame }) {
    const N = 4; const out = [mk(201, [], { lat, lon, alt: 0, frame: 'rel' })];
    const step = Math.max(0.5, altStep) / N; let i = 0;
    for (; i <= N; i++) out.push(wp(82, G.newpos(lat, lon, startAngle + (360 / N) * i, radius), minAlt, frame));
    for (let a = minAlt + step; a < maxAlt + step && out.length < 1500; a += step, i++) out.push(wp(82, G.newpos(lat, lon, startAngle + (360 / N) * i, radius), Math.min(a, maxAlt), frame));
    return out;
  }
  // Dairesel tarama: ROI merkezde; her irtifa katmanında photos durak (2 sn) + fotoğraf
  function circleSurvey({ lat, lon, startAlt = 10, endAlt = 20, separation = 2, radius = 5, photos = 50, heading = 0, alt = 0, frame }) {
    const out = [mk(201, [], { lat, lon, alt, frame: 'rel' })]; const n = clamp(Math.round(photos), 1, 360);
    for (let a = startAlt; a <= endAlt + 1e-9; a += Math.max(0.1, separation)) for (let i = 0; i <= n; i++) {
      if (out.length > 1998) return out;
      out.push(wp(16, G.newpos(lat, lon, heading + (360 / n) * i, radius), Math.round(a * 100) / 100, frame, [2]), mk(203, [], { p5: 1 }));
    }
    return out;
  }

  // Arama: genişleyen kare (Sierra Sierra): bacaklar d, d, 2d, 2d, 3d, 3d… hep sağa dönüş
  function expandingSquare({ lat, lon, spacing = 50, legs = 12, heading = 0, alt = 50, frame, right = true }) {
    let q = [lat, lon]; const out = [wp(16, q, alt, frame)]; let h = heading;
    for (let i = 0; i < clamp(Math.round(legs), 1, 400); i++) { q = G.newpos(q[0], q[1], h, spacing * (Math.floor(i / 2) + 1)); out.push(wp(16, q, alt, frame)); h += right ? 90 : -90; }
    return out;
  }
  // Arama: sektör (Victor Sierra): merkezden geçen 3 eşkenar üçgen; her ek turda 30° dönük
  function sector({ lat, lon, radius = 200, heading = 0, sweeps = 1, alt = 50, frame }) {
    const c = [lat, lon]; const out = [wp(16, c, alt, frame)];
    for (let s = 0; s < clamp(Math.round(sweeps), 1, 12); s++) for (let k = 0; k < 3; k++) {
      const h = heading + s * 30 + k * 120;
      out.push(wp(16, G.newpos(lat, lon, h, radius), alt, frame), wp(16, G.newpos(lat, lon, h + 60, radius), alt, frame), wp(16, c, alt, frame));
    }
    return out;
  }

  // Tek çizgili yazı: 4×6 ızgara, "xy" çiftleri; boşluk yeni çizgi
  const GLYPH = { 'A': '000516364540 0343', 'B': '00063645443303 3342413000', 'C': '4536160501103041', 'D': '00062645412000', 'E': '46060040 0333', 'F': '460600 0333', 'G': '45361605011030414323', 'H': '0006 4640 0343', 'I': '1636 2620 1030', 'J': '4641301001', 'K': '0006 460240', 'L': '060040', 'M': '0006234640', 'N': '00064046', 'O': '160501103041453616', 'P': '00063645443303', 'Q': '160501103041453616 2240', 'R': '00063645443303 2340', 'S': '453616050413334241301001', 'T': '0646 2620', 'U': '060110304146', 'V': '062046', 'W': '0610233046', 'X': '0046 0640', 'Y': '062346 2320', 'Z': '06460040', '0': '160501103041453616 0145', '1': '152620 1030', '2': '05163645440040', '3': '064623334241301001', '4': '30360242', '5': '460604344341301001', '6': '4536160501103041423303', '7': '064610', '8': '13040516364544331302011030414233', '9': '0110304145361605041343', '-': '0343', '+': '0343 2125', '.': '2021', '/': '0046', '!': '2622 2120', '?': '051636454322 2120', '=': '0242 0444', '#': '1016 3630 0242 4404', '\'': '2624', ',': '2110', '(': '36252130', ')': '16252110', ':': '2122 2425' };
  // Metin → çizgi listesi [[x, y]…] (birim: harf yüksekliği 1). Aksanlı harfler temel harfe indirgenir.
  function strokes(text) {
    const out = []; let x0 = 0;
    for (const ch of String(text).replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()) {
      const g = GLYPH[ch];
      if (g) for (const st of g.split(' ')) { const line = []; for (let i = 0; i + 1 < st.length; i += 2) line.push([x0 + Number(st[i]) / 6, Number(st[i + 1]) / 6]); if (line.length) out.push(line); }
      x0 += ch === ' ' ? 4 / 6 : 6 / 6;
    }
    return out;
  }
  // Yazı uçuşu: başlangıç noktası sol alt köşe; size harf yüksekliği (m); rotate saat yönünde °. Çizgiler arası uçuşta da noktalar sıradadır.
  function text({ lat, lon, text: s, size = 5, rotate = 0, alt = 100, frame }) {
    const zone = G.utmZone(lat, lon); const c = G.toUTM(lat, lon, zone); const k = Math.cos(rotate * G.RAD) * size; const n = Math.sin(rotate * G.RAD) * size;
    return strokes(s).flat().slice(0, 1500).map(([x, y]) => wp(16, G.toLL({ x: c.x + x * k + y * n, y: c.y - x * n + y * k }, zone), alt, frame));
  }

  const api = { circle, splineCircle, circleSurvey, expandingSquare, sector, strokes, text, GLYPH };
  if (node) module.exports = api; else (root.FP = root.FP || {}).patterns = api;
})(typeof self !== 'undefined' ? self : this);
