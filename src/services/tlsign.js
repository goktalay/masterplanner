'use strict';

// MAVLink imzalama (AuthKeys): anahtarlar şifreli saklanır, araca SETUP_SIGNING ile yazılır
const K = require('../tl/signkey');
const { Signer } = require('../mav/mavlink');

module.exports = {
  name: 'tlsign',
  create(ctx) {
    const load = () => ctx.load('tl-keys', []) || []; const useKey = `tl-sign-${ctx.connId}`;
    const keyOf = (id) => { const k = load().find((x) => x.id === id); if (!k) return null; const t = ctx.decrypt(k.key); const b = t && Buffer.from(t, 'base64'); return b && b.length === 32 ? b : null; };
    let active = null; let sig = null; const st = { signed: 0, unsigned: 0, bad: 0 };
    const onMsg = (m) => { if (!m.raw || m.raw[0] !== 0xfd || !(m.raw[2] & 1)) { st.unsigned++; return; } st.signed++; if (sig && !sig.verify(m.raw)) st.bad++; };
    ctx.session.on('message', onMsg);
    const apply = (key, id) => { ctx.session.signingKey = key ? key.toString('hex') : null; const v = ctx.vehicle(); if (v) v.setSigning(key); sig = key ? new Signer(key) : null; active = id; Object.assign(st, { signed: 0, unsigned: 0, bad: 0 }); ctx.save(useKey, { id }); push(); };
    const view = () => ({ ok: true, active, keys: load().map((k) => ({ id: k.id, name: k.name, readable: !!keyOf(k.id) })), stats: { ...st } });
    const push = () => ctx.emit('state', view()); const timer = setInterval(() => ctx.emit('stats', { ...st }), 1000);
    const veh = () => { const v = ctx.vehicle(); return v && v.ready && !ctx.session.replay ? v : null; };
    const add = (name, key) => { const n = String(name || '').trim().slice(0, 60); if (!n) return { ok: false, error: 'tl_name' }; const l = load(); if (l.some((x) => x.name === n)) return { ok: false, error: 'tl_exists' }; const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; l.push({ id, name: n, key: ctx.encrypt(key.toString('base64')) }); ctx.save('tl-keys', l); push(); return { ok: true, id }; };
    return {
      methods: {
        list: view,
        strength: (p) => ({ ok: true, ...K.strength(p) }),
        add: (name, pass) => (String(pass || '') ? add(name, K.fromPass(pass)) : { ok: false, error: 'tl_pass' }),
        addKey(name, b64) { const k = K.fromBase64(b64); return k ? add(name, k) : { ok: false, error: 'tl_key' }; },
        reveal(id) { const k = keyOf(id); return k ? { ok: true, key: k.toString('base64') } : { ok: false, error: 'tl_key' }; },
        remove(id) { if (id === active) return { ok: false, error: 'tl_key_used' }; ctx.save('tl-keys', load().filter((x) => x.id !== id)); push(); return { ok: true }; },
        // Anahtarı araca yazar ve bağlantıyı imzalı hale getirir. onlyLocal: araçta zaten kayıtlı anahtar
        use(id, { onlyLocal = false } = {}) {
          const k = keyOf(id); if (!k) return { ok: false, error: 'tl_key' };
          if (!onlyLocal) { const v = veh(); if (!v) return { ok: false, error: 'not_connected' }; const f = K.setup(k); for (let i = 0; i < 2; i++) { const r = v.send('SETUP_SIGNING', f); if (!r.ok) return r; } }
          apply(k, id); return { ok: true };
        },
        disable({ onlyLocal = false } = {}) { if (!onlyLocal) { const v = veh(); if (!v) return { ok: false, error: 'not_connected' }; const f = K.setup(null); for (let i = 0; i < 2; i++) { const r = v.send('SETUP_SIGNING', f); if (!r.ok) return r; } } apply(null, null); return { ok: true }; },
        // Pencere açılınca: bu bağlantının son anahtarı
        restore() { const u = ctx.load(useKey, null); if (u && u.id && !active) { const k = keyOf(u.id); if (k) apply(k, u.id); } return { ok: true, active }; },
      },
      dispose() { clearInterval(timer); ctx.session.off('message', onMsg); },
    };
  },
};
