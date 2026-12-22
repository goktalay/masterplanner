'use strict';

// Kurulum hizmeti: motor yerleşimleri, seri port adları (@SYS/uarts.txt), güvenli önyükleme anahtarları ve imzalama, SECURE_COMMAND, kayıttan pusula uydurma
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const eddsa = require('../su/eddsa');
const fw = require('../su/securefw');
const maglog = require('../su/maglog');
const L = require('../renderer/pages/su0logic');
const LAYOUTS = require('../mav/motorlayouts.json').layouts;

const REPLY_MS = 2500;

exports.create = (ctx) => {
  let pair = null; // { seed, pub, name } — yalnız bellekte; dosyayı kullanıcı saklar
  let waiter = null;
  let seq = crypto.randomBytes(4).readUInt32LE(0) >>> 1;

  const known = (e) => (e && /^su_/.test(e.code || '') ? { ok: false, error: e.code, detail: ctx.t(`su.err.${e.code}`) } : { ok: false, error: 'error', detail: String((e && e.message) || e) });
  const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { return known(e); } };
  const bad = (code) => known({ code });
  const info = () => (pair ? { ok: true, loaded: true, name: pair.name, pub: pair.pub.toString('base64') } : { ok: true, loaded: false });

  const onMsg = (m) => {
    if (m.name !== 'SECURE_COMMAND_REPLY' || !waiter) return;
    if (m.fields.sequence !== waiter.sequence || m.fields.operation !== waiter.operation) return;
    const w = waiter; waiter = null; clearTimeout(w.timer);
    w.resolve({ result: m.fields.result, data: Buffer.from(m.fields.data.slice(0, m.fields.data_length)) });
  };
  ctx.session.on('message', onMsg);

  // Bir güvenli komut gönder, yanıtını bekle (üç deneme; her denemede sıra numarası artar)
  async function exchange(operation, data, session) {
    const v = ctx.vehicle();
    if (!v || !v.ready || ctx.session.replay) return { ok: false, error: 'not_connected' };
    if (waiter) return { ok: false, error: 'busy' };
    for (let i = 0; i < 3; i++) {
      seq = (seq + 1) >>> 0;
      const f = fw.secureCommand({ sequence: seq, operation, data, session, seed: pair && pair.seed });
      const p = new Promise((resolve) => { waiter = { sequence: seq, operation, resolve, timer: setTimeout(() => { waiter = null; resolve(null); }, REPLY_MS) }; });
      const sent = v.send('SECURE_COMMAND', f);
      if (!sent.ok) { clearTimeout(waiter.timer); waiter = null; return sent; }
      const r = await p;
      if (r) return r.result === 0 ? { ok: true, data: r.data } : r.result === 3 ? bad('su_unsupported') : bad('su_denied');
    }
    return bad('su_no_reply');
  }
  async function session() { const r = await exchange(fw.OP.GET_SESSION_KEY, Buffer.alloc(0), null); return r; }
  // Değişiklik komutları her zaman taze bir oturum anahtarıyla
  async function secured(operation, data) { const s = await session(); return s.ok ? exchange(operation, data, s.data) : s; }

  const nameOf = (k) => { const b = k.toString('base64'); return pair && pair.pub.equals(k) ? 'own' : fw.AP_KEYS.includes(b) ? 'ardupilot' : ''; };
  async function boardKeys() {
    const s = await session(); if (!s.ok) return s;
    const keys = [];
    for (let i = 0; i < fw.MAX_KEYS; i += fw.KEYS_PER_MSG) {
      const n = Math.min(fw.KEYS_PER_MSG, fw.MAX_KEYS - i);
      const r = await exchange(fw.OP.GET_PUBLIC_KEYS, Buffer.from([i, n]), s.data);
      if (!r.ok) return r;
      const got = fw.parseKeys(r.data);
      got.keys.forEach((k, j) => { if (k.some((x) => x)) keys.push({ index: got.index + j, key: k.toString('base64'), owner: nameOf(k) }); });
    }
    return { ok: true, keys };
  }

  const m = {
    layouts: () => ({ ok: true, layouts: LAYOUTS }),

    // Kartın seri port adları; araç MAVFTP desteklemiyorsa boş döner
    uarts: guard(async () => {
      let ftp = null; try { ftp = ctx.service('cf2ftp'); } catch { /* hizmet yok */ }
      if (!ftp) return { ok: true, names: {} };
      const r = await ftp.read('@SYS/uarts.txt');
      return { ok: true, names: r && r.ok ? L.parseUarts(r.data.toString('utf8')) : {} };
    }),

    keyInfo: info,
    keyGenerate: guard(async () => {
      const seed = eddsa.generate(); const pub = eddsa.publicKey(seed);
      const file = await ctx.saveFile({ title: ctx.t('su.sec.savePriv'), defaultPath: 'ardupilot_private_key.dat', filters: [{ name: 'dat', extensions: ['dat'] }], data: fw.encodeKey('PRIVATE', seed) });
      if (!file) return { ok: false, error: 'cancelled' };
      try { fs.chmodSync(file, 0o600); } catch { /* dosya sistemi desteklemiyor */ }
      const base = file.replace(/(_private_key)?\.dat$/i, '');
      const pubFile = `${base}_public_key.dat`;
      await fs.promises.writeFile(pubFile, fw.encodeKey('PUBLIC', pub));
      pair = { seed, pub, name: path.basename(file) };
      return { ...info(), file, pubFile };
    }),
    keyLoad: guard(async () => {
      const file = await ctx.openFile({ title: ctx.t('su.sec.load'), filters: [{ name: 'dat', extensions: ['dat'] }] });
      if (!file) return { ok: false, error: 'cancelled' };
      const k = fw.decodeKey(await fs.promises.readFile(file, 'utf8'));
      if (k.type !== 'PRIVATE') return bad('su_need_private');
      pair = { seed: k.key, pub: eddsa.publicKey(k.key), name: path.basename(file) };
      return info();
    }),
    keyForget: () => { if (pair) pair.seed.fill(0); pair = null; return info(); },

    signApj: guard(async () => {
      if (!pair) return bad('su_need_private');
      const file = await ctx.openFile({ title: ctx.t('su.sec.signFw'), filters: [{ name: 'apj', extensions: ['apj'] }] });
      if (!file) return { ok: false, error: 'cancelled' };
      const out = fw.signApj(await fs.promises.readFile(file, 'utf8'), pair.seed);
      const dst = await ctx.saveFile({ title: ctx.t('su.sec.signFw'), defaultPath: file.replace(/\.apj$/i, '-signed.apj'), filters: [{ name: 'apj', extensions: ['apj'] }], data: out });
      return dst ? { ok: true, file: dst } : { ok: false, error: 'cancelled' };
    }),
    signBootloader: guard(async (withArdupilot = true) => {
      if (!pair) return bad('su_need_private');
      const file = await ctx.openFile({ title: ctx.t('su.sec.signBl'), filters: [{ name: 'bin', extensions: ['bin'] }] });
      if (!file) return { ok: false, error: 'cancelled' };
      const keys = [...(withArdupilot ? fw.AP_KEYS.map((k) => Buffer.from(k, 'base64')) : []), pair.pub];
      const out = fw.signBootloader(await fs.promises.readFile(file), keys);
      const dst = await ctx.saveFile({ title: ctx.t('su.sec.signBl'), defaultPath: file.replace(/\.bin$/i, '-signed.bin'), filters: [{ name: 'bin', extensions: ['bin'] }], data: out });
      return dst ? { ok: true, file: dst } : { ok: false, error: 'cancelled' };
    }),

    boardKeys: guard(boardKeys),
    // which: 'own' | 'ardupilot' — boş yerlere ekler
    boardAdd: guard(async (which) => {
      if (which === 'own' && !pair) return bad('su_need_private');
      const cur = await boardKeys(); if (!cur.ok) return cur;
      // İlk anahtar yazılınca kart her isteği imzalı bekler: kendi anahtarımız yokken ArduPilot anahtarı eklemek kartı geri dönülmez kilitler
      if (which === 'ardupilot' && !cur.keys.some((k) => k.owner === 'own')) return bad('su_own_first');
      const want = (which === 'own' ? [pair.pub.toString('base64')] : fw.AP_KEYS).filter((k) => !cur.keys.some((x) => x.key === k));
      if (!want.length) return boardKeys();
      const used = new Set(cur.keys.map((k) => k.index));
      const free = []; for (let i = 0; i < fw.MAX_KEYS; i++) if (!used.has(i)) free.push(i);
      if (free.length < want.length) return bad('su_too_many');
      for (let i = 0; i < want.length; i++) { const r = await secured(fw.OP.SET_PUBLIC_KEYS, Buffer.concat([Buffer.from([free[i]]), Buffer.from(want[i], 'base64')])); if (!r.ok) return r; }
      return boardKeys();
    }),
    boardRemove: guard(async (index) => {
      const i = Number(index);
      if (!Number.isInteger(i) || i < 0 || i >= fw.MAX_KEYS) return { ok: false, error: 'invalid' };
      const r = await secured(fw.OP.REMOVE_PUBLIC_KEYS, Buffer.from([i, 1]));
      return r.ok ? boardKeys() : r;
    }),

    // Kayıttan pusula uydurma: { throttle, ellipsoid } → pusula başına yeni değerler
    magFitLog: guard(async ({ throttle = 30, ellipsoid = true } = {}) => {
      const file = await ctx.openFile({ title: ctx.t('su.mag.fromLog'), defaultPath: ctx.dirs.logs(), filters: [{ name: 'tlog, bin', extensions: ['tlog', 'bin', 'BIN'] }] });
      if (!file) return { ok: false, error: 'cancelled' };
      const buf = await fs.promises.readFile(file);
      const isT = /\.tlog$/i.test(file);
      const src = isT ? maglog.fromTlog(buf, { throttle: Number(throttle) || 0 }) : maglog.fromBin(buf);
      const fits = [];
      src.samples.forEach((list, i) => {
        if (!list.length) return;
        if (src.cal && !src.cal[i].known) { fits.push({ compass: i, total: list.length, error: 'su_no_ofs' }); return; }
        const bin = new L.MagBin();
        for (const p of list) bin.push(src.cal ? L.rawField(p, src.cal[i]) : p);
        fits.push({ compass: i, total: list.length, ...L.magFit(bin.data, { ellipsoid }) });
      });
      if (!fits.length) return bad('su_no_mag');
      return { ok: true, file: path.basename(file), fits };
    }),
  };
  return { methods: m, dispose() { ctx.session.off('message', onMsg); if (waiter) clearTimeout(waiter.timer); if (pair) pair.seed.fill(0); } };
};
