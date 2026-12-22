'use strict';

// Ham GPS ölçümleri (GPS_RAW_DATA: GRXH/GRXS, eski u-blox: GRAW) → RINEX 3.03 gözlem dosyası (PPK için). Kaynak: Mission Planner LogDownloadMavLink/writeRinex.
//   Zaman ölçeği GPS'tir. Taşıyıcı fazı geçersizse alan boş bırakılır; kilit süresi kısalmışsa kayma (LLI 1), yarım çevrim belirsizse LLI 2.
const F = require('./flight');
const { write } = require('./export');

const EPOCH = 315964800000; const WEEK = 604800;
const SYS = { 0: 'G', 1: 'S', 2: 'E', 3: 'C', 5: 'J', 6: 'R' };
const OBS = { G: ['C1C', 'L1C', 'D1C', 'S1C'], S: ['C1C', 'L1C', 'D1C', 'S1C'], E: ['C1C', 'L1C', 'D1C', 'S1C'], J: ['C1C', 'L1C', 'D1C', 'S1C'], R: ['C1C', 'L1C', 'D1C', 'S1C'], C: ['C2I', 'L2I', 'D2I', 'S2I'] };
const p2 = (n) => String(n).padStart(2, '0'); const line = (body, label) => `${body.slice(0, 60).padEnd(60)}${label}\n`;
const val = (v, lli = 0, str = 0) => (Number.isFinite(v) && Math.abs(v) < 1e10 ? `${v.toFixed(3).padStart(14)}${lli || ' '}${str || ' '}` : ' '.repeat(16));
function satId(gnss, sv) { const s = SYS[gnss]; if (!s) return null; const n = s === 'S' ? sv - 100 : s === 'J' ? (sv > 192 ? sv - 192 : sv) : sv; return n > 0 && n < 100 ? s + p2(n) : null; }
function civil(week, sec) { const d = new Date(EPOCH + Math.floor(week * WEEK + sec) * 1000); const f = sec - Math.floor(sec); return { d, s: d.getUTCSeconds() + f }; }

// Dönemler: [{ week, sec, sats: Map(ad → { pr, cp, dop, cno, lli }) }]
function epochs(log) {
  const out = []; const lock = new Map(); const glo = new Map(); let leap = null;
  const H = F.tb(log, 'GRXH'); const X = F.tb(log, 'GRXS');
  if (H && X) {
    const h = (f) => H.col(f); const x = (f) => X.col(f); const hs = H.seqs(); const xs = X.seqs(); const [tow, wk, lp, st] = ['rcvTime', 'week', 'leapS', 'recStat'].map(h); const c = Object.fromEntries(['prMes', 'cpMes', 'doMes', 'gnss', 'sv', 'freq', 'lock', 'cno', 'trk'].map((f) => [f, x(f)])); let j = 0;
    for (let i = 0; i < H.n; i++) {
      while (j < X.n && xs[j] < hs[i]) j++; const end = i + 1 < H.n ? hs[i + 1] : Infinity; const sats = new Map(); if (st && st[i] & 1) leap = lp[i];
      for (; j < X.n && xs[j] < end; j++) {
        const id = satId(c.gnss[j], c.sv[j]); if (!id || sats.has(id)) continue; const tr = c.trk[j]; const has = (tr & 2) !== 0; const was = lock.get(id); lock.set(id, c.lock[j]);
        if (id[0] === 'R') glo.set(id, c.freq[j] - 7); sats.set(id, { pr: tr & 1 ? c.prMes[j] : NaN, cp: has ? c.cpMes[j] : NaN, dop: c.doMes[j], cno: c.cno[j], lli: has ? (was === undefined || c.lock[j] < was || c.lock[j] === 0 ? 1 : 0) | (tr & 4 ? 0 : 2) : 0 });
      }
      if (sats.size && wk[i] > 0) out.push({ week: wk[i], sec: tow[i], sats });
    }
  }
  const W = F.tb(log, 'GRAW');
  if (!out.length && W) {
    const c = Object.fromEntries(['WkMS', 'Week', 'sv', 'cpMes', 'prMes', 'doMes', 'mesQI', 'cno', 'lli'].map((f) => [f, W.col(f)])); let cur = null;
    for (let i = 0; i < W.n; i++) { if (!c.Week[i]) continue; if (!cur || cur.ms !== c.WkMS[i] || cur.week !== c.Week[i]) { cur = { ms: c.WkMS[i], week: c.Week[i], sec: c.WkMS[i] / 1000, sats: new Map() }; out.push(cur); } const sv = c.sv[i]; const id = satId(sv > 100 ? 1 : 0, sv); if (!id || cur.sats.has(id)) continue; const q = c.mesQI[i]; cur.sats.set(id, { pr: q >= 4 ? c.prMes[i] : NaN, cp: q >= 6 ? c.cpMes[i] : NaN, dop: c.doMes[i], cno: c.cno[i], lli: q >= 6 ? c.lli[i] & 3 : 0 }); }
  }
  return { list: out.filter((e) => e.sats.size), glo, leap };
}
function ecef(lat, lng, alt) { const a = 6378137; const e2 = 0.00669437999014; const r = Math.PI / 180; const s = Math.sin(lat * r); const N = a / Math.sqrt(1 - e2 * s * s); const c = Math.cos(lat * r); return [(N + alt) * c * Math.cos(lng * r), (N + alt) * c * Math.sin(lng * r), (N * (1 - e2) + alt) * s]; }

function rinex(log, file) {
  const { list, glo, leap } = log.kind === 'df' ? epochs(log) : { list: [] }; if (!list.length) throw Object.assign(new Error('ham GPS ölçümü yok'), { code: 'no_raw' });
  const sys = 'GRECJS'.split('').filter((s) => list.some((e) => [...e.sats.keys()].some((k) => k[0] === s))); const tr = F.track(log, 'gps'); const pos = tr.t.length ? ecef(tr.lat[0], tr.lng[0], tr.alt[0]) : [0, 0, 0]; const now = new Date(); const first = civil(list[0].week, list[0].sec);
  write(file, (o) => {
    o.w(line(`${'3.03'.padStart(9)}${' '.repeat(11)}${'OBSERVATION DATA'.padEnd(20)}${sys.length > 1 ? 'M: MIXED' : sys[0]}`, 'RINEX VERSION / TYPE')); o.w(line(`${'Master Planner'.padEnd(40)}${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', ' ')} UTC`, 'PGM / RUN BY / DATE'));
    o.w(line('ROVER', 'MARKER NAME')); o.w(line('AIRCRAFT', 'MARKER TYPE')); o.w(line('', 'OBSERVER / AGENCY')); o.w(line('', 'REC # / TYPE / VERS')); o.w(line('', 'ANT # / TYPE')); o.w(line(pos.map((v) => v.toFixed(4).padStart(14)).join(''), 'APPROX POSITION XYZ')); o.w(line([0, 0, 0].map((v) => v.toFixed(4).padStart(14)).join(''), 'ANTENNA: DELTA H/E/N'));
    for (const s of sys) o.w(line(`${s}  ${String(OBS[s].length).padStart(3)} ${OBS[s].join(' ')}`, 'SYS / # / OBS TYPES'));
    const d = first.d; o.w(line(`${[d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()].map((v) => String(v).padStart(6)).join('')}${first.s.toFixed(7).padStart(13)}${'GPS'.padStart(8)}`, 'TIME OF FIRST OBS')); for (const s of sys) o.w(line(`${s} ${OBS[s][1]}`, 'SYS / PHASE SHIFT'));
    if (sys.includes('R')) { const g = [...glo].sort((a, b) => (a[0] < b[0] ? -1 : 1)); for (let i = 0; i < Math.max(1, g.length); i += 8) o.w(line(`${i ? '   ' : String(g.length).padStart(3)} ${g.slice(i, i + 8).map(([k, f]) => `${k} ${String(f).padStart(2)} `).join('')}`, 'GLONASS SLOT / FRQ #')); o.w(line(' C1C          C1P          C2C          C2P', 'GLONASS COD/PHS/BIS')); }
    if (leap !== null) o.w(line(String(leap).padStart(6), 'LEAP SECONDS')); o.w(line('', 'END OF HEADER'));
    for (const e of list) {
      const c = civil(e.week, e.sec); const q = c.d; o.w(`> ${q.getUTCFullYear()} ${p2(q.getUTCMonth() + 1)} ${p2(q.getUTCDate())} ${p2(q.getUTCHours())} ${p2(q.getUTCMinutes())}${c.s.toFixed(7).padStart(11)}  0${String(e.sats.size).padStart(3)}\n`);
      for (const [id, s] of [...e.sats].sort((a, b) => (a[0] < b[0] ? -1 : 1))) { const str = s.cno > 0 ? Math.min(9, Math.max(1, Math.floor(s.cno / 6))) : 0; o.w(`${id}${val(s.pr, 0, str)}${val(s.cp, s.lli, str)}${val(s.dop)}${val(s.cno > 0 ? s.cno : NaN)}`.trimEnd() + '\n'); }
    }
  });
  return file;
}
module.exports = { rinex, epochs, satId, ecef };
