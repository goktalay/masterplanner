'use strict';

// Yardımcı bilgisayardaki (Linux) kayıtlara SSH ile erişim. Kaynak: Mission Planner Log/LogDownloadscp.cs
//   connect(cfg, { known }) → { list(dir?), get(uzak, yerel, { size, onProgress }), remove(uzak), close, method: 'sftp' | 'shell' }
//   SFTP yoksa (küçük dropbear kurulumları) kabuk komutlarıyla (stat/ls, cat) çalışır. Hatalar e.code ile: ssh_auth, ssh_host, host_new…
const fs = require('fs');
const crypto = require('crypto');
const { Client } = require('ssh2');

const EXT = /\.(bin|ulg|tlog)$/i; const DIRS = ['/var/APM/logs', '/var/lib/ardupilot/logs', '/home/pi/logs', 'logs', 'APM/logs', '/fs/microsd/log', '/data/log', '/log'];
const fail = (code, detail, more) => Object.assign(new Error(detail || code), { code, detail, ...more });
const print = (key) => `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`; // OpenSSH ile aynı gösterim
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function codeOf(e) {
  if (e.level === 'client-authentication') return 'ssh_auth'; if (e.level === 'client-timeout') return 'ssh_timeout'; if (/^(ENOTFOUND|EAI_AGAIN)$/.test(e.code)) return 'ssh_name'; if (/^(ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|ECONNRESET|EPIPE)$/.test(e.code)) return 'ssh_unreachable'; if (e.level === 'handshake' || e.level === 'protocol') return 'ssh_handshake'; return 'ssh_failed';
}

// known: saklanan parmak izi (yoksa null). Tanınmayan ya da değişmiş anahtarda parola gönderilmeden bağlantı kesilir
function connect(cfg, { known = null, timeout = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    const c = new Client(); let verdict = null; let done = false; let dead = null; const waiting = new Set();
    const end = (e) => { if (!done) { done = true; reject(verdict || (e.code && !e.level && /^[a-z_]+$/.test(e.code) ? e : fail(codeOf(e), e.message))); } dead = dead || fail('ssh_lost', e.message); for (const f of [...waiting]) f(dead); };
    // Bağlantı koparsa bekleyen iş de biter
    const op = (fn) => new Promise((ok, no) => { if (dead) { no(dead); return; } const out = (e) => { waiting.delete(out); no(e); }; waiting.add(out); fn((v) => { waiting.delete(out); ok(v); }, out); });
    const exec = (cmd, sink) => op((ok, no) => c.exec(cmd, (e, s) => { if (e) { no(fail('ssh_failed', e.message)); return; } const o = []; let er = ''; let code = null; s.stderr.on('data', (d) => { er += d; }); s.on('exit', (q) => { code = q; }); if (sink) s.pipe(sink); else s.on('data', (d) => o.push(d)); s.on('error', no); const fin = () => { if (code) no(fail('ssh_failed', er.trim().slice(0, 200) || `${code}`)); else ok(Buffer.concat(o).toString('utf8')); }; if (sink) { sink.on('error', no); let left = 2; const one = () => { if (!--left) fin(); }; sink.on('finish', one); s.on('close', one); } else s.on('close', fin); }));

    c.on('error', end); c.on('close', () => end(fail('ssh_lost')));
    c.on('keyboard-interactive', (_n, _i, _l, prompts, fin) => fin(prompts.map(() => cfg.password || '')));
    c.on('ready', async () => {
      const sftp = await op((ok) => c.sftp((e, s) => ok(e ? null : s))).catch(() => null); if (done) return; done = true; if (sftp) sftp.on('error', () => { /* işlem kendi hatasını verir */ });
      const call = (m, ...a) => op((ok, no) => sftp[m](...a, (e, v) => (e ? no(fail(e.code === 3 ? 'ssh_denied' : e.code === 2 ? 'not_found' : 'ssh_failed', e.message)) : ok(v))));
      const entry = (dir, name, size, utc) => ({ id: name, path: `${dir === '/' ? '' : dir}/${name}`, size, utc: utc || null });
      async function read(dir) {
        const out = [];
        if (sftp) {
          const root = await call('realpath', dir); const walk = async (d, pre) => { for (const f of await call('readdir', d)) { if (f.filename === '.' || f.filename === '..') continue; if (EXT.test(f.filename) && !f.attrs.isDirectory()) out.push(entry(root, pre + f.filename, f.attrs.size, f.attrs.mtime)); else if (!pre && f.attrs.isDirectory()) await walk(`${d}/${f.filename}`, `${f.filename}/`).catch(() => {}); } }; await walk(root, ''); return { dir: root, logs: out }; // PX4 kayıtları günlük klasörlerdedir
        }
        const root = (await exec(`cd ${quote(dir)} && pwd`)).trim(); if (!root.startsWith('/')) throw fail('not_found');
        const text = await exec(`cd ${quote(root)} && { stat -c '%s %Y %n' * */* 2>/dev/null || true; }`); for (const l of text.split('\n')) { const m = /^(\d+) (\d+) (.+)$/.exec(l.trim()); if (m && EXT.test(m[3])) out.push(entry(root, m[3], Number(m[1]), Number(m[2]))); }
        if (!out.length) for (const l of (await exec(`cd ${quote(root)} && ls -ln`)).split('\n')) { const m = /^-\S+\s+\d+\s+\d+\s+\d+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(l.trim()); if (m && EXT.test(m[2])) out.push(entry(root, m[2], Number(m[1]), 0)); }
        return { dir: root, logs: out };
      }
      resolve({
        method: sftp ? 'sftp' : 'shell',
        // Klasör verilmezse bilinen yerlere bakılır; kayıt bulunan ilk yer, yoksa var olan ilk klasör
        async list(dir) { if (dir) return read(dir); let first = null; for (const d of DIRS) { try { const r = await read(d); if (r.logs.length) return r; first = first || r; } catch (e) { if (e.code === 'ssh_lost') throw e; } } if (!first) throw fail('ssh_dir'); return first; },
        async get(remote, local, { onProgress } = {}) {
          if (sftp) { await op((ok, no) => sftp.fastGet(remote, local, { concurrency: 24, step: (n, _c, all) => onProgress && onProgress(n, all) }, (e) => (e ? no(fail(e.code === 3 ? 'ssh_denied' : 'ssh_failed', e.message)) : ok()))); return; }
          let n = 0; const sink = fs.createWriteStream(local); const w = sink._write.bind(sink); sink._write = (b, enc, cb) => { n += b.length; if (onProgress) onProgress(n); w(b, enc, cb); }; await exec(`cat ${quote(remote)}`, sink);
        },
        async remove(remote) { if (sftp) await call('unlink', remote); else await exec(`rm -- ${quote(remote)}`); },
        close() { dead = dead || fail('cancelled'); for (const f of [...waiting]) f(dead); c.end(); setTimeout(() => c.destroy(), 500).unref(); },
      });
    });
    let key; try { key = cfg.auth === 'key' ? fs.readFileSync(cfg.keyFile) : undefined; } catch (e) { done = true; reject(fail('ssh_keyfile', e.message)); return; }
    try {
      c.connect({ host: cfg.host, port: cfg.port, username: cfg.user, password: cfg.auth === 'key' ? undefined : cfg.password || '', privateKey: key, passphrase: cfg.auth === 'key' && cfg.password ? cfg.password : undefined, tryKeyboard: cfg.auth !== 'key', readyTimeout: timeout, keepaliveInterval: 5000, keepaliveCountMax: 4, algorithms: { kex: { append: ['diffie-hellman-group14-sha1'], prepend: [], remove: [] } },
        hostVerifier: (k) => { const f = print(k); if (known === f) return true; verdict = fail(known ? 'host_changed' : 'host_new', undefined, { fingerprint: f, old: known }); return false; } });
    } catch (e) { done = true; reject(fail(/passphrase|decrypt|integrity/i.test(e.message) ? 'ssh_passphrase' : /privateKey|key/i.test(e.message) ? 'ssh_keyfile' : 'ssh_failed', e.message)); }
  });
}
module.exports = { connect, print, DIRS };
