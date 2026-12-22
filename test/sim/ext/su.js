'use strict';

// Zorunlu donanım benzetimi: kumanda/servo/seri port/pusula/kimlik parametreleri, ham pusula akışı, güvenli komutlar (SECURE_COMMAND), alıcı eşleme.
// Seçenekler (createSim): suVehicle: 'plane' | 'rover' | 'sub' | 'heli' (araç parametre kümesi; kalp atışı türünü değiştirmez), suNoSecure (güvenli komut yok)
// sim.su = { keys: [Buffer|null × 10], secure: [alanlar], magTrue: gerçek sapma, bind, subMotor: [motor no…] }

const path = require('path');
const crypto = require('crypto');
const { verify } = require(path.join(__dirname, '..', '..', '..', 'src', 'su', 'eddsa.js'));

const I8 = 2; const I16 = 4; const I32 = 6; const F = 9;
const seq = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const dev = (bus, n, addr, type) => bus | (n << 3) | (addr << 8) | (type << 16);
const MAG1 = dev(1, 0, 0x0e, 10); const MAG2 = dev(1, 1, 0x0c, 9); const MAG_OLD = dev(1, 1, 0x1e, 7);

const params = [
  ...seq(1, 16).flatMap((n) => [...(n > 4 ? [[`RC${n}_MIN`, 1100, I16], [`RC${n}_MAX`, 1900, I16], [`RC${n}_TRIM`, 1500, I16]] : []), [`RC${n}_REVERSED`, 0, I8], [`RC${n}_OPTION`, n === 7 ? 18 : 0, I16]]),
  ['RCMAP_ROLL', 1, I8], ['RCMAP_PITCH', 2, I8], ['RCMAP_THROTTLE', 3, I8], ['RCMAP_YAW', 4, I8],
  ...seq(1, 16).flatMap((n) => [[`SERVO${n}_FUNCTION`, n <= 4 ? 32 + n : 0, I16], [`SERVO${n}_MIN`, 1100, I16], [`SERVO${n}_MAX`, 1900, I16], [`SERVO${n}_TRIM`, 1500, I16], [`SERVO${n}_REVERSED`, 0, I8]]),
  ...seq(1, 6).flatMap((n) => [[`SERIAL${n}_BAUD`, [57, 57, 230, 38, 115, 115][n - 1], I32], [`SERIAL${n}_PROTOCOL`, [2, 2, 5, 5, -1, 2][n - 1], I8], [`SERIAL${n}_OPTIONS`, 0, I16]]), ['SERIAL0_PROTOCOL', 2, I8], ['BRD_SER1_RTSCTS', 2, I8], ['BRD_SER2_RTSCTS', 2, I8],
  ['COMPASS_DEV_ID', MAG1, I32], ['COMPASS_DEV_ID2', MAG2, I32], ['COMPASS_DEV_ID3', 0, I32], ['COMPASS_PRIO1_ID', MAG1, I32], ['COMPASS_PRIO2_ID', MAG_OLD, I32], ['COMPASS_PRIO3_ID', 0, I32],
  ['COMPASS_USE2', 1, I8], ['COMPASS_USE3', 0, I8], ['COMPASS_EXTERNAL', 1, I8], ['COMPASS_EXTERN2', 0, I8], ['COMPASS_EXTERN3', 0, I8], ['COMPASS_ORIENT', 0, I8], ['COMPASS_ORIENT2', 0, I8], ['COMPASS_ORIENT3', 0, I8],
  ['COMPASS_LEARN', 0, I8], ['COMPASS_AUTODEC', 1, I8], ['COMPASS_CAL_FIT', 16, F], ['COMPASS_OFFS_MAX', 1800, I16], ['COMPASS_TYPEMASK', 0, I32], ['COMPASS_MOTCT', 0, I8],
  ...['', '2', '3'].flatMap((s) => ['X', 'Y', 'Z'].flatMap((a) => [...(s ? [[`COMPASS_OFS${s}_${a}`, 0, F]] : []), [`COMPASS_DIA${s}_${a}`, 1, F], [`COMPASS_ODI${s}_${a}`, 0, F], [`COMPASS_MOT${s}_${a}`, 0, F]])),
  ['INS_ACC_ID', dev(2, 1, 4, 52), I32], ['INS_GYR_ID', dev(2, 1, 4, 52), I32], ['INS_ACC2_ID', dev(2, 4, 1, 43), I32], ['INS_GYR2_ID', dev(2, 4, 1, 43), I32], ['INS_ACC3_ID', 0, I32], ['INS_GYR3_ID', 0, I32],
  ['BARO1_DEVID', dev(1, 0, 0x76, 6), I32], ['BARO2_DEVID', 0, I32], ['AHRS_ORIENTATION', 0, I8], ['AHRS_TRIM_X', 0, F], ['AHRS_TRIM_Y', 0, F],
  ['SIMPLE', 2, I8], ['SUPER_SIMPLE', 0, I8], ['INITIAL_MODE', 0, I8],
  ['ADSB_TYPE', 0, I8], ['ADSB_LIST_MAX', 25, I16], ['ADSB_LIST_RADIUS', 10000, I16], ['ADSB_ICAO_ID', 0, I32], ['ADSB_EMIT_TYPE', 14, I8], ['ADSB_LEN_WIDTH', 1, I8], ['ADSB_SQUAWK', 1200, I16], ['ADSB_RF_SELECT', 0, I8], ['ADSB_OPTIONS', 0, I32],
  ['AVD_ENABLE', 0, I8], ['AVD_F_ACTION', 2, I8], ['AVD_W_ACTION', 1, I8], ['AVD_F_RCVRY', 0, I8], ['AVD_OBS_MAX', 20, I8], ['AVD_W_TIME', 30, F], ['AVD_F_TIME', 30, F], ['AVD_W_DIST_XY', 1000, F], ['AVD_F_DIST_XY', 300, F],
  ['GPS1_CAN_OVRIDE', 0, I32], ['GPS2_CAN_OVRIDE', 0, I32], ['GPS1_CAN_NODEID', 124, I32], ['GPS2_CAN_NODEID', 125, I32],
  ['ACRO_YAW_P', 4.5, F], ['MOT_SPIN_MAX', 0.95, F], ['MOT_PWM_TYPE', 0, I8], ['BATT_CRT_VOLT', 0, F], ['BATT_LOW_MAH', 0, F], ['BATT_CRT_MAH', 0, F], ['BATT_FS_CRT_ACT', 0, I8], ['BATT_LOW_TIMER', 10, I8], ['FS_DR_ENABLE', 2, I8], ['FS_DR_TIMEOUT', 30, I16], ['FS_EKF_THRESH', 0.8, F],
];

const LIGHT = [[1, 4], [2, 19], [3, 70], [4, 21]];
const VEHICLES = {
  plane: [['THR_FAILSAFE', 1, I8], ['THR_FS_VALUE', 950, I16], ['FS_GCS_ENABL', 0, I8], ['FS_SHORT_ACTN', 0, I8], ['FS_SHORT_TIMEOUT', 1.5, F], ['FS_LONG_ACTN', 1, I8], ['FS_LONG_TIMEOUT', 5, F], ['AFS_ENABLE', 0, I8], ['AFS_TERM_ACTION', 0, I8], ['MIXING_GAIN', 0.5, F], ['MIXING_OFFSET', 0, I16], ['KFF_RDDRMIX', 0.5, F], ['RUDD_DT_GAIN', 10, I16], ['FLAP_1_PERCNT', 0, I8], ['FLAP_1_SPEED', 0, I16], ['FLAP_SLEWRATE', 75, I8], ['THR_MIN', 0, I8], ['THR_MAX', 75, I8], ['THR_SLEWRATE', 100, I8], ['TRIM_THROTTLE', 45, I8], ['Q_ENABLE', 0, I8], ...LIGHT.map(([n, f]) => [`SERVO${n}_FUNCTION`, f, I16])],
  rover: [['FRAME_CLASS', 1, I8], ['FRAME_TYPE', 0, I8], ['PILOT_STEER_TYPE', 0, I8], ...[0, 0, 4, 5, 10, 11].map((v, i) => [`MODE${i + 1}`, v, I8]), ['MODE_CH', 5, I8], ['MOT_PWM_TYPE', 0, I8], ['MOT_THR_MAX', 100, I8], ['MOT_THR_MIN', 0, I8], ['MOT_SLEWRATE', 100, I16], ['CRUISE_SPEED', 2, F], ['CRUISE_THROTTLE', 50, I8], ['TURN_RADIUS', 0.9, F], ['ATC_STR_RAT_MAX', 120, F], ['FS_ACTION', 2, I8], ['FS_TIMEOUT', 1.5, F], ['SERVO1_FUNCTION', 26, I16], ['SERVO3_FUNCTION', 70, I16], ['SERVO2_FUNCTION', 0, I16], ['SERVO4_FUNCTION', 0, I16]],
  sub: [['FRAME_CONFIG', 2, I8], ...seq(1, 8).map((n) => [`MOT_${n}_DIRECTION`, 1, I8]), ['FS_LEAK_ENABLE', 1, I8], ['FS_PRESS_ENABLE', 0, I8], ['FS_PRESS_MAX', 105000, I32], ['FS_TEMP_ENABLE', 0, I8], ['FS_TEMP_MAX', 62, I8], ['FS_PILOT_INPUT', 2, I8], ['FS_PILOT_TIMEOUT', 3, F], ['FS_TERRAIN_ENAB', 0, I8]],
  heli: [['FRAME_CLASS', 6, I8], ['H_COL_MIN', 1250, I16], ['H_COL_MAX', 1750, I16], ['H_COL_ANG_MIN', -2, F], ['H_COL_ANG_MAX', 13, F], ['H_COL_ZERO_THRST', 0, F], ['H_COL_LAND_MIN', 0, F], ['H_CYC_MAX', 2500, I16], ['H_SV_MAN', 0, I8], ['H_SV_TEST', 0, I8], ['H_SW_TYPE', 3, I8], ['H_SW_COL_DIR', 1, I8], ['H_SW_LIN_SVO', 0, I8], ['H_FLYBAR_MODE', 0, I8], ['H_RSC_MODE', 1, I8], ['H_RSC_CRITICAL', 50, I16], ['H_RSC_RAMP_TIME', 5, I8], ['H_RSC_RUNUP_TIME', 10, I8], ['H_RSC_CLDWN_TIME', 0, I8], ['H_RSC_SETPOINT', 70, I16], ['H_RSC_IDLE', 0, I16],
    ...[25, 32, 38, 50, 100].map((v, i) => [`H_RSC_THRCRV_${i * 25}`, v, I16]), ['H_RSC_GOV_RPM', 1500, F], ['H_RSC_GOV_DROOP', 30, F], ['H_RSC_GOV_FF', 50, F], ['H_RSC_GOV_TORQUE', 30, F], ['H_RSC_GOV_RANGE', 100, F], ...[0, 40, 60, 100].map((v, i) => [`IM_STB_COL_${i + 1}`, v, I16]), ['IM_ACRO_COL_EXP', 0.3, F], ['H_TAIL_TYPE', 0, I8], ['H_TAIL_SPEED', 50, I16], ['H_GYR_GAIN', 350, I16], ['H_GYR_GAIN_ACRO', 0, I16], ['H_COLYAW', 0, F], ['SERVO1_FUNCTION', 33, I16], ['SERVO2_FUNCTION', 34, I16], ['SERVO3_FUNCTION', 35, I16], ['SERVO4_FUNCTION', 36, I16], ['SERVO8_FUNCTION', 31, I16]],
};
const DROP = { plane: /^(SIMPLE|SUPER_SIMPLE|FRAME_|MOT_|FS_THR|ESC_CAL|ATC_|FS_CRASH|FS_VIBE|FS_DR|FS_OPTIONS|FS_GCS_ENABLE$)/, rover: /^(SIMPLE|SUPER_SIMPLE|FLTMODE|ESC_CAL|MOT_SPIN|MOT_BAT|MOT_THST_H|INITIAL_MODE)/, sub: /^(SIMPLE|SUPER_SIMPLE|FLTMODE|FRAME_|ESC_CAL|FS_THR)/, heli: /^(ESC_CAL|MOT_)/ };

module.exports = {
  params,
  attach({ sim, params: P, opts, send, statustext, every, on, onCommand, start }) {
    const kind = opts.suVehicle;
    if (kind) {
      for (const n of [...P.keys()]) if (DROP[kind].test(n)) P.delete(n);
      for (const [name, value, type] of VEHICLES[kind]) P.set(name, { value, type });
      if (kind === 'rover') P.delete('FLTMODE_CH');
      for (const [name, value] of Object.entries(opts.params || {})) P.set(name, { value, type: (P.get(name) || {}).type || F });
    }
    const su = { keys: Array(10).fill(null), secure: [], magTrue: [38, -62, 91], bind: 0, subMotor: [] };
    sim.su = su;

    // Ham pusula: istenince (SET_MESSAGE_INTERVAL) aracın her yöne çevrildiği varsayılarak küreyi tarar. Alan 480 mGauss.
    const rate = new Map(); let k = 0;
    const num = (n, d = 0) => (P.get(n) ? P.get(n).value : d);
    const mag = (s, truth) => { const z = 1 - 2 * ((k * 0.61803) % 1); const a = k * 2.39996; const r = Math.sqrt(1 - z * z); return [r * Math.cos(a), r * Math.sin(a), z].map((v, i) => Math.round(v * 480 - truth[i] + num(`COMPASS_OFS${s}_${'XYZ'[i]}`))); };
    onCommand(511, (f, p) => { if ([27, 116].includes(p[0])) { if (p[1] > 0) rate.set(p[0], p[1]); else rate.delete(p[0]); } return undefined; });
    start(() => every(() => {
      if (!rate.size) return;
      for (let j = 0; j < 3; j++) {
        k++;
        if (rate.has(27)) { const [xmag, ymag, zmag] = mag('', su.magTrue); send('RAW_IMU', { time_usec: Date.now() * 1000, zacc: -1000, xmag, ymag, zmag }); }
        if (rate.has(116)) { const [xmag, ymag, zmag] = mag('2', [-20, 15, 5]); send('SCALED_IMU2', { zacc: -1000, xmag, ymag, zmag }); }
      }
    }, 60));

    onCommand(500, () => { su.bind++; statustext('Spektrum bind'); return 0; });
    onCommand(42006, (f, p) => { su.fixedYaw = p[0]; return 0; });
    if (kind === 'sub') onCommand(209, (f, p) => { su.subMotor.push(p[0]); return p[5] === 2 ? 0 : 4; });

    // Güvenli komutlar: AP_CheckFirmware kurallarıyla (karttaki bir anahtarla imza; anahtar yoksa imzasız)
    let session = null;
    on('SECURE_COMMAND', (f) => {
      su.secure.push(f);
      if (opts.suNoSecure) return true;
      const reply = (result, data = Buffer.alloc(0)) => { const b = Buffer.alloc(220); data.copy(b); send('SECURE_COMMAND_REPLY', { sequence: f.sequence, operation: f.operation, result, data_length: data.length, data: [...b] }); return true; };
      const all = Buffer.from(f.data); const data = all.subarray(0, f.data_length); const sig = all.subarray(f.data_length, f.data_length + f.sig_length);
      const have = su.keys.filter(Boolean);
      const head = Buffer.alloc(8); head.writeUInt32LE(f.sequence, 0); head.writeUInt32LE(f.operation, 4);
      const msg = Buffer.concat([head, data, ...(f.operation !== 0 && session ? [session] : [])]);
      if (have.length && (sig.length !== 64 || !have.some((q) => verify(q, msg, sig)))) return reply(4);
      if (f.operation === 0) { session = crypto.randomBytes(8); return reply(0, session); }
      if (!session) return reply(4);
      if (f.operation === 3) { const [i, n] = data; return reply(0, Buffer.concat([Buffer.from([i]), ...seq(i, i + n - 1).map((j) => su.keys[j] || Buffer.alloc(32))])); }
      if (f.operation === 4) { const i = data[0]; for (let j = 0; 1 + j * 32 < data.length; j++) su.keys[i + j] = Buffer.from(data.subarray(1 + j * 32, 33 + j * 32)); return reply(0); }
      if (f.operation === 2) { for (let j = 0; j < data[1]; j++) su.keys[data[0] + j] = null; return reply(0); }
      return reply(3);
    });
  },
};
