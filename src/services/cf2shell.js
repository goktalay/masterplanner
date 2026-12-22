'use strict';

// Araç kabukları:
//   Terminal (SERIAL_CONTROL; Mission Planner ConfigTerminal + MAVLinkSerialPort): open(aygıt, hız), send(metin), close()  → olay 'data' { text }
//   Lua REPL (MAV_CMD_SCRIPTING + MAVFTP ile repl/in, repl/out; Mission Planner ConfigREPL + AP_REPL): replStart(), replSend(satır), replStop() → olay 'repl' { text }
//   Durum: 'state' { term, repl }

const FLAG = { RESPOND: 2, EXCLUSIVE: 4, MULTI: 16 };
const CMD_SCRIPTING = 42701;

exports.create = (ctx) => {
  let term = null; // { device, baud, timer, at }
  let repl = null; // { dir, skip, size, timer, busy }
  const state = () => ctx.emit('state', { term: !!term, repl: !!repl });

  function control(flags, data = Buffer.alloc(0)) {
    const v = ctx.vehicle();
    if (!v || !v.ready) return false;
    const buf = Buffer.alloc(70); data.copy(buf);
    const r = v.send('SERIAL_CONTROL', { baudrate: term.baud, device: term.device, timeout: 0, flags, count: data.length, data: buf });
    return !!(r && r.ok);
  }
  const poll = () => { if (term) { term.at = Date.now(); control(FLAG.EXCLUSIVE | FLAG.RESPOND | FLAG.MULTI); } };
  ctx.session.on('message', (m) => {
    const v = ctx.vehicle();
    if (!term || m.name !== 'SERIAL_CONTROL' || !v || m.sysid !== v.sysid || m.fields.device !== term.device || !m.fields.count) return;
    ctx.emit('data', { text: Buffer.from(m.fields.data).subarray(0, m.fields.count).toString('latin1') });
    clearTimeout(term.next); term.next = setTimeout(poll, 20); // gelen veri varsa hemen sor, yoksa 200 ms'de bir
  });
  function closeTerm() { if (!term) return; clearInterval(term.timer); clearTimeout(term.next); control(0); term = null; state(); }

  function dropRepl() { if (!repl) return; clearInterval(repl.timer); repl = null; state(); }
  const ftp = () => ctx.service('cf2ftp');
  async function replPoll() {
    const s = repl;
    if (!s || s.busy) return;
    s.busy = true;
    try {
      const r = await ftp().read(`${s.dir}/out`);
      if (repl !== s) return;
      if (r.ok && r.data.length > s.skip) { ctx.emit('repl', { text: r.data.subarray(s.skip).toString('utf8') }); s.skip = r.data.length; } else if (!r.ok && r.error === 'not_connected') dropRepl();
    } finally { s.busy = false; }
  }

  ctx.onVehicle(() => { if (term) { clearInterval(term.timer); clearTimeout(term.next); term = null; } dropRepl(); state(); });

  const methods = {
    status: () => ({ ok: true, term: !!term, repl: !!repl }),
    open(device = 10, baud = 0) {
      const v = ctx.vehicle();
      if (!v || !v.ready) return { ok: false, error: 'not_connected' };
      closeTerm();
      term = { device: Number(device) || 0, baud: Number(baud) || 0, timer: null, next: null, at: 0 };
      if (!control(FLAG.EXCLUSIVE | FLAG.RESPOND)) { term = null; return { ok: false, error: 'not_connected' }; }
      term.timer = setInterval(() => { if (Date.now() - term.at >= 200) poll(); }, 100);
      state();
      return { ok: true };
    },
    send(text) {
      if (!term) return { ok: false, error: 'not_connected' };
      const b = Buffer.from(String(text), 'latin1');
      for (let i = 0; i < b.length; i += 70) { const part = b.subarray(i, i + 70); if (!control(FLAG.EXCLUSIVE | (i + 70 >= b.length ? FLAG.RESPOND : 0), part)) return { ok: false, error: 'not_connected' }; }
      return { ok: true };
    },
    close() { closeTerm(); return { ok: true }; },

    async replStart() {
      const v = ctx.vehicle();
      if (!v || !v.ready) return { ok: false, error: 'not_connected' };
      dropRepl();
      const r = await v.command(CMD_SCRIPTING, [0], { int: { frame: 0 } });
      if (!r.ok) return r;
      await new Promise((f) => setTimeout(f, 300));
      // SITL betik klasörünü kökte, kart /APM altında tutar
      const has = async (d) => { const l = await ftp().list(d); return l.ok && l.entries.some((e) => e.name === 'repl'); };
      const dir = !(await has('/')) && (await has('/APM')) ? '/APM/repl' : '/repl';
      repl = { dir, skip: 0, size: 0, timer: setInterval(() => replPoll().catch(() => {}), 1000), busy: false };
      state();
      replPoll().catch(() => {});
      return { ok: true };
    },
    async replSend(line) {
      if (!repl) return { ok: false, error: 'not_connected' };
      const s = repl; const b = Buffer.from(`${line}\n`, 'utf8');
      const r = await ftp().writeAt(`${s.dir}/in`, b, s.size);
      if (r.ok) { s.size += b.length; replPoll().catch(() => {}); }
      return r;
    },
    async replStop() {
      const had = !!repl; dropRepl();
      const v = ctx.vehicle();
      return had && v && v.ready ? v.command(CMD_SCRIPTING, [1], { int: { frame: 0 } }) : { ok: true };
    },
  };
  return { methods };
};
