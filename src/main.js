'use strict';

const { app, BrowserWindow, ipcMain, safeStorage, shell, dialog, nativeTheme, protocol, Tray, Menu, nativeImage, clipboard, net, screen, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const I18N = require('./i18n');
const SCHEMA = require('./schema');
const MISSION = require('./mav/mission');
const { createAccount, apiBase, APP_CODE } = require('./account');
const { createSso } = require('./sso');
const { PlannerSession, logFolder } = require('./sessions');
const { listSerialPorts } = require('./mav/link');
const mav = require('./mav/mavlink');
const paramDefs = require('./mav/paramdefs');

// Arayüz dili: ayarlarda seçilen ya da sistem dili (desteklenmiyorsa İngilizce)
let t = I18N.createT('en');
const currentLang = () => (store && store.settings.language) || I18N.resolveLanguage(app.getLocale());
function applyLanguage() { t = I18N.createT(currentLang()); }

const APP_NAME = 'Master Planner';
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required'); // sesli uyarılar tıklama beklemesin
if (process.env.MPL_USER_DATA) app.setPath('userData', process.env.MPL_USER_DATA); // sınama: ayrı veri klasörü
const ICON = path.join(__dirname, '..', 'build', 'icon.png');
const userDir = (...p) => path.join(app.getPath('userData'), ...p);

protocol.registerSchemesAsPrivileged([{ scheme: 'mpl', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

// ---------------------------------------------------------------------------
// Kalıcı depo (userData/store.json)
// ---------------------------------------------------------------------------
const storePath = () => userDir('store.json');

const defaultStore = () => ({
  folders: [],      // { id, name, parentId }
  connections: [],  // bağlantı tanımları (src/schema.js; senkronlanır)
  missions: [],     // kaydedilmiş görev planları (src/mav/mission.js; senkronlanır)
  local: {},        // cihaza özgü: bağlantıId -> { vehicle, lastSeen }
  localMode: false, // sunucuda uygulama kaydı yokken hesapsız kullanım
  syncMeta: {},     // senkron: öğe id -> { kind, hash, updated_at, rev, device, deleted }
  settings: {
    appTheme: 'system',      // 'dark' | 'light' | 'system'
    language: null,          // null = sistem dili
    speedUnit: 'ms',         // ms | kmh | mph | kn
    altUnit: 'm',            // m | ft
    distUnit: 'm',           // m | ft
    speech: false,           // sesli uyarılar
    openAtLogin: false,      // cihaza özgü
    minimizeToTray: false,
    closeToTray: false,
    logDir: '',              // boşsa Belgeler\Master Planner (cihaza özgü)
  },
});
// Senkronlanan ve bütün pencerelere duyurulan ayarlar; geri kalanlar (görünüm, harita, sayfa tercihleri) sessiz kaydedilir
const LOUD_SETTINGS = new Set(['appTheme', 'language', 'speedUnit', 'altUnit', 'distUnit', 'speech']);
const SHOWN_SETTINGS = new Set(['minimizeToTray', 'closeToTray', 'logDir']);

let store = null;
const uid = () => crypto.randomBytes(8).toString('hex');

function loadStore() {
  applyLanguage();
  const def = defaultStore();
  try {
    store = { ...def, ...JSON.parse(fs.readFileSync(storePath(), 'utf8')) };
    store.settings = { ...def.settings, ...(store.settings || {}) };
    for (const k of ['folders', 'connections', 'missions']) if (!Array.isArray(store[k])) store[k] = [];
    for (const k of ['local', 'syncMeta']) if (!store[k]) store[k] = {};
  } catch (e) {
    // Bozuk dosyanın üzerine yazılmaz: kenara alınır
    if (e.code !== 'ENOENT') { try { fs.copyFileSync(storePath(), userDir(`store-broken-${Date.now()}.json`)); } catch { /* yok */ } }
    store = def;
  }
  applyAppTheme();
  applyLanguage();
}

function applyAppTheme() {
  const v = store.settings.appTheme;
  nativeTheme.themeSource = v === 'dark' || v === 'light' ? v : 'system';
}
const windowBg = () => (nativeTheme.shouldUseDarkColors ? '#0b0f17' : '#eef2f7');

let saveTimer = null;
function saveStore({ sync = true } = {}) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeStore, 150);
  if (sync && account) account.onLocalChange();
}
function writeStore() {
  clearTimeout(saveTimer);
  saveTimer = null;
  writeJson(storePath(), store, 2);
}
// Yarım yazılmış dosya kalmasın: geçici dosyaya yaz, sonra yerine koy
function writeJson(file, data, indent) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, indent), 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}
const readJson = (file, def = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return def; } };

function encrypt(text) {
  if (!text) return '';
  if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(text).toString('base64');
  return 'b64:' + Buffer.from(text, 'utf8').toString('base64');
}
function decrypt(value) {
  if (!value) return '';
  try {
    if (value.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64'));
    if (value.startsWith('b64:')) return Buffer.from(value.slice(4), 'base64').toString('utf8');
  } catch { return ''; }
  return value;
}

const getConn = (id) => store.connections.find((x) => x.id === id);
const publicConn = (c) => ({ ...SCHEMA.normalize(c), id: c.id, display: SCHEMA.display(c), local: store.local[c.id] || null });
const missionBrief = (m) => ({ id: m.id, name: m.name, vehicle: m.vehicle, createdAt: m.createdAt || null, stats: MISSION.stats(MISSION.normalize(m)) });
const publicStore = () => ({ folders: store.folders, settings: store.settings, connections: store.connections.map(publicConn), missions: store.missions.map(missionBrief) });

function broadcast(channel, data) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, data);
}
function broadcastStore() {
  if (tray) tray.setContextMenu(buildTrayMenu());
  broadcast('store:changed', publicStore());
}

// ---------------------------------------------------------------------------
// Mastertool hesabı (mastertool.download) ve uçtan uca şifreli senkron
// ---------------------------------------------------------------------------
let account = null;
let loginWindow = null;
let loginNotice = null;

function initAccount() {
  // Mastertool ortak oturumu: kimlik Windows Kimlik Bilgisi Yöneticisi'nde, durum işareti %APPDATA%\Mastertool altında
  let sso = null;
  try { sso = createSso({ stateDir: path.join(app.getPath('appData'), 'Mastertool') }); } catch { sso = null; }
  account = createAccount({
    sso,
    onSharedLogin: (r) => enterApp(r.backupFile),
    onSharedLogout: () => sharedLogout(),
    userDataDir: app.getPath('userData'),
    appVersion: app.getVersion(),
    encrypt,
    decrypt,
    getStore: () => ({ folders: store.folders, settings: store.settings, syncMeta: store.syncMeta, connections: store.connections, missions: store.missions }),
    replaceLibrary: ({ folders, connections, missions, settings, syncMeta }) => {
      const prevLang = currentLang();
      Object.assign(store, { folders, connections, missions: missions || [], syncMeta });
      Object.assign(store.settings, settings);
      writeStore();
      applyAppTheme();
      applyLanguage();
      broadcastStore();
      for (const id of [...planners.keys()]) if (!getConn(id)) closePlanner(id); // başka cihazda silindi
      if (currentLang() !== prevLang && mainWindow) mainWindow.webContents.reload();
    },
    persistStore: writeStore,
    backupAndClearLibrary: () => {
      let file = null;
      if (store.connections.length || store.folders.length || store.missions.length) {
        file = userDir(`store-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
        writeJson(file, store, 2);
      }
      Object.assign(store, { folders: [], connections: [], missions: [], local: {}, syncMeta: {} });
      writeStore();
      return file;
    },
    onStatus: (st) => broadcast('account:status', accountState(st)),
    onSessionExpired: (code) => {
      if (store.localMode) return;
      showLogin(t(code === 'app_disabled' ? 'auth.errAppDisabled' : code === 'wrong_app' ? 'auth.errWrongApp' : 'auth.errSessionExpired'));
    },
    onUpdate: (info) => mainWindow && mainWindow.webContents.send('app:update', info),
  });
}
const accountState = (st = account.state()) => ({ ...st, local: !account.isLoggedIn() && store.localMode });
const allowed = () => !!account && (account.isLoggedIn() || store.localMode);

// Giriş tamam (şifreyle ya da ortak oturumla): ana pencereyi aç, giriş penceresini kapat
function enterApp(backupFile) {
  loginNotice = null;
  pendingLogout = false;
  if (account.isLoggedIn() && store.localMode) { store.localMode = false; writeStore(); }
  const fresh = !mainWindow;
  if (fresh) createMainWindow();
  if (loginWindow) loginWindow.destroy();
  if (backupFile) {
    const send = () => mainWindow && mainWindow.webContents.send('account:backup', backupFile);
    if (fresh) mainWindow.webContents.once('did-finish-load', send); else send();
  }
  if (!fresh) broadcastStore();
  if (account.isLoggedIn()) account.start();
}

const isOnline = (s) => s.status === 'online' && !s.replay;
const anyBusy = () => [...planners.values()].some((p) => isOnline(p.session));

// Başka bir Mastertool uygulamasında çıkış yapıldı. Araç bağlıysa kullanıcıya sorulur: şimdi ya da bağlantı kapanınca.
let pendingLogout = false;
function sharedLogout() {
  if (pendingLogout) return;
  account.endLocal('signed_out_elsewhere');
  const notice = t('auth.signedOutElsewhere');
  if (!anyBusy()) return showLogin(notice);
  pendingLogout = true;
  const choice = dialog.showMessageBoxSync(BrowserWindow.getFocusedWindow() || mainWindow || undefined, {
    type: 'question', buttons: [t('auth.logoutNow'), t('auth.logoutWhenDone')], defaultId: 1, cancelId: 1,
    title: APP_NAME, message: notice, detail: t('auth.logoutBusy'),
  });
  if (choice === 0) { pendingLogout = false; return showLogin(notice); }
  const timer = setInterval(() => {
    if (!pendingLogout) return clearInterval(timer); // bu arada yeniden giriş yapıldı
    if (anyBusy()) return;
    clearInterval(timer);
    pendingLogout = false;
    showLogin(notice);
  }, 2000);
}

// ---------------------------------------------------------------------------
// Pencereler
// ---------------------------------------------------------------------------
let mainWindow = null;
const webPreferences = { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false };
const pageUrl = (p) => `mpl://app/renderer/${p}`;

function createLoginWindow() {
  loginWindow = new BrowserWindow({ width: 440, height: 660, resizable: false, maximizable: false, backgroundColor: windowBg(), title: APP_NAME, icon: ICON, autoHideMenuBar: true, webPreferences });
  loginWindow.setMenuBarVisibility(false);
  loginWindow.loadURL(pageUrl('login.html'));
  loginWindow.on('closed', () => (loginWindow = null));
}

// Oturum yoksa ya da düştüyse: giriş ekranını aç, diğer tüm pencereleri kapat
function showLogin(notice) {
  loginNotice = notice || null;
  if (!loginWindow) createLoginWindow(); else loginWindow.focus();
  destroyTray();
  for (const id of [...planners.keys()]) closePlanner(id);
  if (mainWindow) { const w = mainWindow; mainWindow = null; w.destroy(); }
}

function createMainWindow() {
  const win = new BrowserWindow({ width: 1180, height: 760, minWidth: 780, minHeight: 520, backgroundColor: windowBg(), title: APP_NAME, icon: ICON, autoHideMenuBar: true, webPreferences });
  mainWindow = win;
  win.setMenuBarVisibility(false);
  win.loadURL(pageUrl('index.html'));
  win.on('minimize', (e) => { if (store.settings.minimizeToTray) { e.preventDefault(); hideToTray(); } });
  win.on('close', (e) => {
    if (store.settings.closeToTray && !isQuitting) { e.preventDefault(); return hideToTray(); }
    if (!confirmArmed(win, [...planners.values()])) { e.preventDefault(); isQuitting = false; }
  });
  win.on('show', destroyTray);
  win.on('closed', () => {
    if (mainWindow !== win) return;
    mainWindow = null;
    for (const id of [...planners.keys()]) closePlanner(id); // ana pencere kapanınca uygulama biter
  });
}

// Motorları etkin bağlı araç varken pencere kapatılıyorsa sor
function confirmArmed(win, list) {
  if (!list.some((p) => isOnline(p.session) && p.session.vehicle && p.session.vehicle.armed)) return true;
  return dialog.showMessageBoxSync(win, { type: 'warning', buttons: [t('main.closeAnyway'), t('common.cancel')], defaultId: 1, cancelId: 1, title: APP_NAME, message: t('main.closeArmed') }) === 0;
}

// ---------------------------------------------------------------------------
// Sistem tepsisi
// ---------------------------------------------------------------------------
let tray = null;
let isQuitting = false;

function hideToTray() {
  ensureTray();
  mainWindow.hide();
  if (!store.settings.trayHintShown) {
    store.settings.trayHintShown = true;
    saveStore({ sync: false });
    if (process.platform === 'win32') tray.displayBalloon({ iconType: 'info', title: t('main.balloonTitle'), content: t('main.balloonBody') });
  }
}
function buildTrayMenu() {
  const list = store.connections.slice().sort((a, b) => a.name.localeCompare(b.name, currentLang())).map((c) => ({ label: c.name, click: () => openPlanner(c.id) }));
  return Menu.buildFromTemplate([
    { label: t('main.trayShow'), click: showMainWindow },
    { type: 'separator' },
    { label: t('main.trayConnections'), submenu: list.length ? list : [{ label: t('main.trayNone'), enabled: false }] },
    { type: 'separator' },
    { label: t('main.trayQuit'), click: () => { isQuitting = true; app.quit(); } },
  ]);
}
function ensureTray() {
  if (tray) { tray.setContextMenu(buildTrayMenu()); return; }
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16, quality: 'best' }));
  tray.setToolTip(APP_NAME);
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', showMainWindow);
  tray.on('double-click', showMainWindow);
}
function destroyTray() { if (tray) { tray.destroy(); tray = null; } }

function showMainWindow() {
  if (!allowed() && !pendingLogout) {
    if (!loginWindow) return showLogin(loginNotice);
    if (loginWindow.isMinimized()) loginWindow.restore();
    loginWindow.show();
    loginWindow.focus();
    return;
  }
  if (!mainWindow) createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---------------------------------------------------------------------------
// Planner pencereleri: her bağlantı kendi penceresinde, kendi araç oturumuyla
// ---------------------------------------------------------------------------
const planners = new Map(); // bağlantıId -> { id, win, session, services, pages: Set(ek pencereler) }
const logRoot = () => store.settings.logDir || path.join(app.getPath('documents'), APP_NAME);
const connLogDir = (c) => logFolder(logRoot(), c.name);
const paramCache = (id) => userDir('params', `${id}.json`);
const safeKey = (k) => String(k).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 100);

const briefOf = (p) => {
  const s = p.session; const v = s.vehicle; const snap = v ? v.snapshot() : null;
  return { id: p.id, status: s.status, error: s.error, replay: !!s.replay, armed: !!(snap && snap.armed), mode: (snap && snap.mode) || null, vehicle: (snap && snap.vehicle) || null, firmware: (snap && snap.firmware) || null,
    battery: snap && snap.telemetry ? snap.telemetry.batteryPct : null, voltage: snap && snap.telemetry ? snap.telemetry.voltage : null, sats: snap && snap.telemetry ? snap.telemetry.sats : null, altRel: snap && snap.telemetry ? snap.telemetry.altRel : null };
};

function openPlanner(id) {
  if (!allowed()) return;
  const c = getConn(id);
  if (!c) return;
  const existing = planners.get(id);
  if (existing) {
    if (existing.win.isMinimized()) existing.win.restore();
    existing.win.show();
    existing.win.focus();
    return;
  }
  const area = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({ width: Math.min(1560, area.width), height: Math.min(960, area.height), minWidth: 1000, minHeight: 640, backgroundColor: windowBg(), title: `${c.name} — ${APP_NAME}`, icon: ICON, autoHideMenuBar: true, webPreferences });
  win.setMenuBarVisibility(false);
  const p = { id, win, services: new Map(), pages: new Set(), session: null, blocker: null };
  const emit = (channel, data) => { for (const w of [win, ...p.pages]) if (!w.isDestroyed()) w.webContents.send(channel, data); };
  p.emit = emit;
  p.session = new PlannerSession(SCHEMA.normalize(c), {
    emit,
    logDir: () => connLogDir(getConn(id) || c),
    offlineParams: { get: () => (readJson(paramCache(id)) || {}).list || [], set: (list) => { const v = p.session.vehicle; writeJson(paramCache(id), { savedAt: Date.now(), firmware: v && v.firmware, vehicle: v && v.vehicle, list }); } },
  });
  planners.set(id, p);
  let lastBrief = '';
  p.session.on('state', () => {
    const b = briefOf(p);
    const key = JSON.stringify({ ...b, voltage: b.voltage && b.voltage.toFixed(1), altRel: b.altRel && Math.round(b.altRel) });
    if (key !== lastBrief && mainWindow) { lastBrief = key; mainWindow.webContents.send('planner:brief', b); }
    if (b.status === 'online' && b.vehicle && !b.replay) {
      const loc = store.local[id] || (store.local[id] = {});
      if (loc.vehicle !== b.vehicle) { loc.vehicle = b.vehicle; saveStore({ sync: false }); broadcastStore(); }
      loc.lastSeen = Date.now();
      if (p.blocker === null) p.blocker = powerSaveBlocker.start('prevent-display-sleep'); // uçuş sırasında ekran kapanmasın
    } else if (p.blocker !== null) { powerSaveBlocker.stop(p.blocker); p.blocker = null; }
  });
  win.loadURL(`${pageUrl('planner.html')}?id=${encodeURIComponent(id)}`);
  win.on('close', (e) => { if (!p.force && !confirmArmed(win, [p])) e.preventDefault(); });
  win.on('closed', () => disposePlanner(p));
  p.session.connect().catch(() => {});
}

function disposePlanner(p) {
  if (p.disposed) return;
  p.disposed = true;
  planners.delete(p.id);
  if (p.blocker !== null) powerSaveBlocker.stop(p.blocker);
  for (const s of p.services.values()) { try { if (s.dispose) s.dispose(); } catch { /* yok */ } }
  for (const w of p.pages) if (!w.isDestroyed()) w.destroy();
  p.session.close();
  saveStore({ sync: false });
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('planner:brief', { id: p.id, status: 'closed' });
}
function closePlanner(id) {
  const p = planners.get(id);
  if (!p) return;
  p.force = true;
  if (!p.win.isDestroyed()) p.win.destroy();
  disposePlanner(p);
}

// ---------------------------------------------------------------------------
// Hizmetler: src/services/<ad>.js — kendiliğinden bulunur, oturum başına ilk kullanımda kurulur
//   module.exports = { name, create(ctx) → { methods: { … }, dispose?() } }
// ---------------------------------------------------------------------------
const SERVICES = new Map();
for (const f of fs.readdirSync(path.join(__dirname, 'services'))) {
  if (!f.endsWith('.js') || f.startsWith('_')) continue;
  SERVICES.set(f.replace(/\.js$/, ''), path.join(__dirname, 'services', f));
}

function serviceContext(p, name) {
  const parent = () => (p.win.isDestroyed() ? undefined : p.win);
  return {
    connId: p.id,
    session: p.session,
    connection: () => publicConn(getConn(p.id) || p.session.conn),
    vehicle: () => p.session.vehicle,
    // fn(vehicle) hemen (araç varsa) ve her yeniden bağlanmada çağrılır; dönen işlev aboneliği kaldırır
    onVehicle: (fn) => { if (p.session.vehicle) fn(p.session.vehicle); p.session.on('vehicle', fn); return () => p.session.off('vehicle', fn); },
    emit: (event, data) => p.emit('svc:event', { service: name, event, data }),
    sessions: () => [...planners.values()].map((x) => ({ id: x.id, name: (getConn(x.id) || {}).name || '', session: x.session })),
    service: (other) => getService(p, other),
    dirs: { logs: () => connLogDir(getConn(p.id) || p.session.conn), userData: () => app.getPath('userData'), data: (...a) => userDir('data', ...a), temp: () => app.getPath('temp') },
    settings: () => store.settings,
    load: (key, def) => readJson(userDir('data', `${safeKey(key)}.json`), def),
    save: (key, value) => writeJson(userDir('data', `${safeKey(key)}.json`), value),
    lang: currentLang,
    t: (...a) => t(...a),
    encrypt,
    decrypt,
    mav,
    listSerialPorts,
    fetch: (url, opts) => net.fetch(url, opts),
    shell,
    async openFile({ title, filters, multi, defaultPath, directory } = {}) {
      const r = await dialog.showOpenDialog(parent(), { title, filters, defaultPath, properties: [directory ? 'openDirectory' : 'openFile', ...(multi ? ['multiSelections'] : [])] });
      return r.canceled ? null : multi ? r.filePaths : r.filePaths[0];
    },
    async saveFile({ title, filters, defaultPath, data } = {}) {
      const r = await dialog.showSaveDialog(parent(), { title, filters, defaultPath });
      if (r.canceled) return null;
      if (data !== undefined) await fs.promises.writeFile(r.filePath, data);
      return r.filePath;
    },
  };
}
function getService(p, name) {
  let s = p.services.get(name);
  if (!s) {
    const file = SERVICES.get(name);
    if (!file) return null;
    s = require(file).create(serviceContext(p, name));
    p.services.set(name, s);
  }
  return s;
}

const plannerOf = (e) => { for (const p of planners.values()) if (p.win.webContents === e.sender || [...p.pages].some((w) => w.webContents === e.sender)) return p; return null; };

ipcMain.handle('svc:call', async (e, { service, method, args }) => {
  const p = plannerOf(e);
  if (!p) return { ok: false, error: 'not_found' };
  try {
    const s = getService(p, String(service));
    const fn = s && s.methods && Object.prototype.hasOwnProperty.call(s.methods, method) ? s.methods[method] : null;
    if (!fn) return { ok: false, error: 'unsupported' };
    const r = await fn(...(Array.isArray(args) ? args : []));
    return r === undefined ? { ok: true } : r;
  } catch (err) {
    if (!app.isPackaged) console.error(`[svc ${service}.${method}]`, err);
    return { ok: false, error: err.code || 'error', detail: String((err && err.message) || err) };
  }
});

// Planner penceresi ↔ araç oturumu
const withPlanner = (fn) => (e, ...a) => { const p = plannerOf(e); return p ? fn(p, ...a) : null; };
ipcMain.handle('planner:init', withPlanner((p) => ({ connection: publicConn(getConn(p.id) || p.session.conn), state: p.session.snapshot(), texts: p.session.texts.slice(-300), settings: store.settings, missions: store.missions.map(missionBrief) })));
ipcMain.handle('planner:connect', withPlanner((p) => p.session.connect()));
ipcMain.handle('planner:disconnect', withPlanner((p) => p.session.disconnect()));
ipcMain.handle('planner:call', withPlanner((p, method, args) => p.session.call(String(method), args)));
ipcMain.handle('planner:subscribe', withPlanner((p, names) => p.session.subscribe(names)));
ipcMain.handle('planner:params', withPlanner((p) => p.session.params()));
ipcMain.handle('planner:replayStart', withPlanner(async (p, file) => {
  let f = file;
  if (!f) {
    const r = await dialog.showOpenDialog(p.win, { defaultPath: connLogDir(getConn(p.id) || p.session.conn), properties: ['openFile'], filters: [{ name: 'Telemetry log', extensions: ['tlog', 'rlog'] }] });
    if (r.canceled) return { ok: false, error: 'cancelled' };
    f = r.filePaths[0];
  }
  return p.session.startReplay(f);
}));
ipcMain.handle('planner:replayControl', withPlanner((p, op, value) => p.session.replayControl(op, value)));
ipcMain.handle('planner:replayStop', withPlanner((p) => p.session.stopReplay()));
ipcMain.handle('planner:briefs', () => [...planners.values()].map(briefOf));
// Bir sayfayı ayrı pencerede aç (Mission Planner'daki "undock"); aynı araç oturumunu paylaşır
ipcMain.handle('planner:popout', withPlanner((p, page) => {
  const win = new BrowserWindow({ width: 1000, height: 720, minWidth: 480, minHeight: 360, backgroundColor: windowBg(), title: APP_NAME, icon: ICON, autoHideMenuBar: true, webPreferences });
  win.setMenuBarVisibility(false);
  p.pages.add(win);
  win.on('closed', () => p.pages.delete(win));
  win.loadURL(`${pageUrl('planner.html')}?id=${encodeURIComponent(p.id)}&solo=${encodeURIComponent(String(page))}`);
}));

// Parametre açıklamaları: (yazılım, araç) → { AD: { ad, açıklama, birim, aralık, seçenekler… } }. Pencere bir kez alır ve önbellekler.
ipcMain.handle('params:meta', (_e, { firmware, vehicle, names }) => {
  const lang = currentLang();
  const defs = paramDefs.load(firmware || 'ardupilot', vehicle || 'copter');
  if (!defs) return {};
  const out = {};
  for (const n of Array.isArray(names) ? names : []) {
    const m = defs.lookup(n, lang);
    if (m) out[n] = { ...m, group: paramDefs.groupOf(n) };
  }
  return out;
});

// Modüllerin kalıcı verisi (denetim listeleri, uyarı kuralları, kullanıcı parametreleri…): userData/data/<anahtar>.json
ipcMain.handle('data:load', (_e, key) => readJson(userDir('data', `${safeKey(key)}.json`), null));
ipcMain.handle('data:save', (_e, key, value) => { writeJson(userDir('data', `${safeKey(key)}.json`), value); return true; });

// Dosya seç/oku/yaz (metin ya da ikili). Yol yalnız kullanıcının seçtiği dosyadan gelir.
ipcMain.handle('file:open', async (e, { title, filters, binary, maxBytes = 512 * 1048576 } = {}) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { title, filters, properties: ['openFile'] });
  if (r.canceled) return null;
  const file = r.filePaths[0];
  const size = (await fs.promises.stat(file)).size;
  if (size > maxBytes) return { path: file, name: path.basename(file), size, error: 'too_large' };
  return { path: file, name: path.basename(file), size, data: await fs.promises.readFile(file, binary ? null : 'utf8') };
});
ipcMain.handle('file:save', async (e, { title, filters, name, data } = {}) => {
  const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), { title, filters, defaultPath: name });
  if (r.canceled) return null;
  await fs.promises.writeFile(r.filePath, typeof data === 'string' ? data : Buffer.from(data));
  return r.filePath;
});

// ---------------------------------------------------------------------------
// mpl:// — uygulama sayfaları ve harita karoları
// ---------------------------------------------------------------------------
let tiles = null;
function tileCache() {
  if (!tiles) tiles = require('./tiles').createTileCache({ dir: () => userDir('tiles'), fetch: (url) => net.fetch(url), custom: () => store.settings.customTiles });
  return tiles;
}
ipcMain.handle('tiles:estimate', (_e, q) => tileCache().estimate(q || {}));
ipcMain.handle('tiles:list', () => tileCache().list());
ipcMain.handle('tiles:download', (e, q) => tileCache().download(q || {}, (p) => { try { e.sender.send('tiles:progress', p); } catch { /* pencere kapandı */ } }));
ipcMain.handle('tiles:cancel', () => tileCache().cancel());
ipcMain.handle('tiles:stats', () => tileCache().stats());
ipcMain.handle('tiles:clear', (_e, source) => tileCache().clear(source));

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.xml': 'text/xml', '.glb': 'model/gltf-binary' };
const listDir = (dir, ext) => { try { return fs.readdirSync(path.join(__dirname, dir)).filter((f) => f.endsWith(ext)).sort(); } catch { return []; } };
// Sayfalardaki yer tutucular: dil paketleri ve planner sayfaları kayıt gerektirmeden bulunur
function expandHtml(html) {
  return html
    .replace('<!--i18n-->', () => listDir('i18n', '.js').map((f) => `<script src="../i18n/${f}"></script>`).join('\n  '))
    .replace('<!--pages-css-->', () => listDir('renderer/pages', '.css').map((f) => `<link rel="stylesheet" href="pages/${f}">`).join('\n  '))
    .replace('<!--pages-->', () => listDir('renderer/pages', '.js').map((f) => `<script src="pages/${f}"></script>`).join('\n  '));
}
function registerProtocol() {
  protocol.handle('mpl', async (req) => {
    const u = new URL(req.url);
    if (u.host === 'app') {
      const file = path.normalize(path.join(__dirname, decodeURIComponent(u.pathname)));
      if (!file.startsWith(__dirname + path.sep)) return new Response('forbidden', { status: 403 });
      const ext = path.extname(file).toLowerCase();
      try {
        let body = await fs.promises.readFile(file);
        if (ext === '.html') body = expandHtml(body.toString('utf8'));
        return new Response(body, { status: 200, headers: { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' } });
      } catch { return new Response('not found', { status: 404 }); }
    }
    if (u.host === 'icon') return new Response(await fs.promises.readFile(ICON), { headers: { 'Content-Type': 'image/png' } });
    if (u.host === 'tiles') {
      const m = /^\/([a-z0-9_]+)\/(\d+)\/(\d+)\/(\d+)/.exec(u.pathname);
      const data = m ? await tileCache().get(m[1], Number(m[2]), Number(m[3]), Number(m[4])).catch(() => null) : null;
      const headers = { 'Access-Control-Allow-Origin': '*' };
      if (!data) return new Response(null, { status: 404, headers });
      const jpg = data[0] === 0xff && data[1] === 0xd8;
      return new Response(data, { status: 200, headers: { ...headers, 'Content-Type': jpg ? 'image/jpeg' : 'image/png', 'Cache-Control': 'max-age=86400' } });
    }
    // Kullanıcı katmanı (GeoTIFF/GeoPackage): karo dosyadan o anda üretilir
    if (u.host === 'layer') {
      const m = /^\/([a-f0-9]{12})\/(\d+)\/(\d+)\/(\d+)/.exec(u.pathname); const headers = { 'Access-Control-Allow-Origin': '*' };
      const data = m ? await require('./gis/layers').layers.tile(m[1], Number(m[2]), Number(m[3]), Number(m[4])).catch(() => null) : null;
      return data ? new Response(data, { status: 200, headers: { ...headers, 'Content-Type': data[0] === 0xff ? 'image/jpeg' : data[0] === 0x52 ? 'image/webp' : 'image/png', 'Cache-Control': 'no-store' } }) : new Response(null, { status: 404, headers });
    }
    return new Response('not found', { status: 404 });
  });
}

// ---------------------------------------------------------------------------
// IPC — hesap
// ---------------------------------------------------------------------------
ipcMain.handle('account:state', () => ({ ...accountState(), notice: loginNotice, appVersion: app.getVersion() }));
let notRegistered = false; // sunucu "bu uygulama yok" (404) dedi: hesapsız kullanım ancak o zaman açılır
ipcMain.handle('account:login', async (_e, { email, password, remember }) => {
  try {
    const { backupFile } = await account.login(email, password, remember);
    enterApp(backupFile);
    return { ok: true };
  } catch (e) {
    notRegistered = e.status === 404;
    return { ok: false, code: notRegistered ? 'not_registered' : e.code || 'error', message: e.message };
  }
});
ipcMain.handle('account:localMode', () => {
  if (!notRegistered) return { ok: false, error: 'denied' };
  store.localMode = true;
  writeStore();
  enterApp(null);
  return { ok: true };
});
ipcMain.handle('account:signIn', () => { store.localMode = false; writeStore(); showLogin(); });
ipcMain.handle('account:logout', async (event) => {
  if (anyBusy()) {
    const choice = dialog.showMessageBoxSync(BrowserWindow.fromWebContents(event.sender) || undefined, {
      type: 'question', buttons: [t('acct.logout'), t('common.cancel')], defaultId: 1, cancelId: 1, title: APP_NAME, message: t('auth.logoutBusy'),
    });
    if (choice !== 0) return;
  }
  pendingLogout = false;
  await account.logout(); // ortak kimliği siler: diğer Mastertool uygulamalarında da çıkış yapılır
  showLogin();
});
ipcMain.handle('account:syncNow', () => account.syncNow());
ipcMain.handle('account:setSync', async (_e, on) => { try { await account.setSyncEnabled(on); return { ok: true }; } catch (e) { return { ok: false, code: e.code }; } });
ipcMain.handle('account:deleteRemote', async () => { try { await account.deleteRemote(); return { ok: true }; } catch (e) { return { ok: false, code: e.code }; } });

const themeName = () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
ipcMain.handle('app:openMastertool', () => shell.openExternal(`https://mastertool.download/?lang=${encodeURIComponent(currentLang())}&theme=${themeName()}`));
ipcMain.handle('account:openWeb', (_e, page) => {
  const pages = { forgot: '/sifremi-unuttum', register: '/kayit', account: '/hesabim' };
  // Merkezi hesap: üyelik, oturumlar, cihazlar ve indirmeler tek yerde (Skyrex hesabı = Mastertool hesabı, aynı kullanıcı)
  if (page === 'skyrex') return shell.openExternal(`https://hesap.skyrex.com.tr/hesabim?${new URLSearchParams({ lang: currentLang(), theme: themeName() })}`);
  if (!pages[page]) return;
  shell.openExternal(`${apiBase()}${pages[page]}?${new URLSearchParams({ lang: currentLang(), theme: themeName(), app: APP_CODE })}`);
});

// Windows oturumu açılınca başlat (yalnız paketlenmiş uygulamada; geliştirmede electron.exe kaydedilmesin)
function applyOpenAtLogin() { if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!store.settings.openAtLogin, args: ['--hidden'] }); }

ipcMain.handle('app:about', () => ({
  version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, logDir: logRoot(), dataDir: app.getPath('userData'),
  openAtLogin: app.isPackaged ? app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin : !!store.settings.openAtLogin,
}));
ipcMain.handle('app:checkUpdate', async () => { try { return { ok: true, ...(await account.checkUpdate({ manual: true })) }; } catch (e) { return { ok: false, code: e.code || 'error', message: e.message }; } });
ipcMain.handle('app:openLicenses', () => {
  const file = path.join(path.dirname(process.execPath), 'LICENSES.chromium.html');
  return fs.existsSync(file) ? shell.openPath(file) : shell.openExternal('https://www.electronjs.org/docs/latest#license');
});
ipcMain.on('app:lang', (e) => { e.returnValue = currentLang(); });
ipcMain.on('app:version', (e) => { e.returnValue = app.getVersion(); });
ipcMain.handle('app:showMain', () => showMainWindow());
ipcMain.handle('app:copy', (_e, text) => clipboard.writeText(String(text || '')));
ipcMain.handle('app:openUrl', (_e, url) => (/^https?:\/\//i.test(url) ? shell.openExternal(url) : null));
ipcMain.handle('app:openLogDir', (e) => { const p = plannerOf(e); const dir = p ? connLogDir(getConn(p.id) || p.session.conn) : logRoot(); fs.mkdirSync(dir, { recursive: true }); return shell.openPath(dir); });
ipcMain.handle('serial:list', async () => { try { return await listSerialPorts(); } catch { return []; } });

// ---------------------------------------------------------------------------
// IPC — depo, bağlantılar, klasörler, görevler
// ---------------------------------------------------------------------------
ipcMain.handle('store:get', () => publicStore());

ipcMain.handle('connection:save', (_e, form) => {
  form = form || {};
  const prev = form.id ? getConn(form.id) : null;
  const c = SCHEMA.normalize(form);
  if (!c.name) c.name = t('main.untitled');
  const bad = SCHEMA.validate(c);
  if (bad.length) return { ok: false, invalid: bad };
  const id = prev ? prev.id : uid();
  const next = { ...c, id, createdAt: prev ? prev.createdAt : Date.now(), folderId: form.folderId !== undefined ? form.folderId || null : prev ? prev.folderId : null };
  if (prev) store.connections[store.connections.indexOf(prev)] = next; else store.connections.push(next);
  saveStore();
  broadcastStore();
  // Açık pencere: ayarlar hemen geçerli olur; hat ayarı değiştiyse yeni ayarlarla yeniden bağlanır
  const p = planners.get(id);
  if (p) {
    const hard = ['type', 'serialPort', 'baud', 'host', 'port', 'localPort', 'streamRate', 'gcsSysid', 'vehicle'].some((k) => p.session.conn[k] !== next[k]);
    p.session.conn = SCHEMA.normalize(next);
    p.win.setTitle(`${next.name} — ${APP_NAME}`);
    p.emit('planner:connection', publicConn(next));
    if (hard && !p.session.replay) p.session.connect().catch(() => {});
  }
  return { ok: true, id };
});
ipcMain.handle('connection:delete', (_e, id) => {
  closePlanner(id);
  store.connections = store.connections.filter((c) => c.id !== id);
  delete store.local[id];
  saveStore();
  broadcastStore();
  fs.promises.rm(paramCache(id), { force: true }).catch(() => {});
});
ipcMain.handle('connection:duplicate', (_e, id) => {
  const c = getConn(id);
  if (!c) return;
  store.connections.push({ ...JSON.parse(JSON.stringify(c)), id: uid(), name: c.name + t('main.copySuffix'), createdAt: Date.now() });
  saveStore();
  broadcastStore();
});
ipcMain.handle('connection:move', (_e, { id, folderId }) => { const c = getConn(id); if (c) c.folderId = folderId || null; saveStore(); broadcastStore(); });
ipcMain.handle('connection:open', (_e, id) => openPlanner(id));

ipcMain.handle('folder:save', (_e, { id, name, parentId }) => {
  let f = id ? store.folders.find((x) => x.id === id) : null;
  if (f) f.name = name; else { f = { id: uid(), name, parentId: parentId || null }; store.folders.push(f); }
  saveStore();
  broadcastStore();
  return f.id;
});
ipcMain.handle('folder:move', (_e, { id, parentId }) => {
  for (let p = parentId; p; p = (store.folders.find((x) => x.id === p) || {}).parentId) if (p === id) return false;
  const f = store.folders.find((x) => x.id === id);
  if (f) f.parentId = parentId || null;
  saveStore();
  broadcastStore();
  return true;
});
ipcMain.handle('folder:delete', (_e, id) => {
  const f = store.folders.find((x) => x.id === id);
  if (!f) return;
  for (const c of store.connections) if (c.folderId === id) c.folderId = f.parentId || null;
  for (const sub of store.folders) if (sub.parentId === id) sub.parentId = f.parentId || null;
  store.folders = store.folders.filter((x) => x.id !== id);
  saveStore();
  broadcastStore();
});

// Kayıtlı görevler (planner'daki Uçuş Planı sayfası; hesapla senkronlanır)
ipcMain.handle('mission:list', () => store.missions.map(missionBrief));
ipcMain.handle('mission:get', (_e, id) => store.missions.find((m) => m.id === id) || null);
ipcMain.handle('mission:save', (_e, m) => {
  const prev = m && m.id ? store.missions.find((x) => x.id === m.id) : null;
  const next = { ...MISSION.normalize(m), id: prev ? prev.id : uid(), createdAt: prev ? prev.createdAt : Date.now() };
  if (prev) store.missions[store.missions.indexOf(prev)] = next; else store.missions.push(next);
  saveStore();
  broadcastStore();
  return next.id;
});
ipcMain.handle('mission:delete', (_e, id) => { store.missions = store.missions.filter((m) => m.id !== id); saveStore(); broadcastStore(); });

ipcMain.handle('settings:set', (_e, patch) => {
  Object.assign(store.settings, patch);
  const keys = Object.keys(patch);
  const loud = keys.some((k) => LOUD_SETTINGS.has(k));
  saveStore({ sync: loud });
  if ('appTheme' in patch) applyAppTheme();
  if ('openAtLogin' in patch) applyOpenAtLogin();
  if ('language' in patch) {
    applyLanguage();
    if (tray) tray.setContextMenu(buildTrayMenu());
    if (mainWindow) mainWindow.webContents.reload();
    if (loginWindow) loginWindow.webContents.reload();
    return;
  }
  if (loud || keys.some((k) => SHOWN_SETTINGS.has(k))) broadcastStore();
});
ipcMain.handle('dialog:pickDir', async (event, defaultPath) => {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { defaultPath: defaultPath || logRoot(), properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

// ---------------------------------------------------------------------------
app.setAppUserModelId('com.masterplanner.app');

app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e) => e.preventDefault());
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showMainWindow);
  app.on('before-quit', () => (isQuitting = true));

  app.whenReady().then(async () => {
    registerProtocol();
    loadStore();
    initAccount();
    // Kamera/mikrofon, konum vb. yalnız uygulama sayfalarına
    const { session } = require('electron');
    session.defaultSession.setPermissionRequestHandler((wc, _perm, cb) => cb(wc.getURL().startsWith('mpl://app/')));
    // "Beni hatırla" ile saklı oturum varsa doğrudan açılır (çevrimdışıyken yerel kütüphaneyle).
    if (account.sharedEndedWhileClosed()) loginNotice = t('auth.signedOutElsewhere');
    let backupFile = null;
    if (!account.isLoggedIn()) {
      const r = await account.loginWithShared();
      if (r.ok) { backupFile = r.backupFile; store.localMode = false; } else if (r.code === 'app_disabled') loginNotice = t('auth.errAppDisabled');
    }
    account.watchShared();
    if (allowed()) {
      createMainWindow();
      if (process.argv.includes('--hidden') && store.settings.minimizeToTray) mainWindow.once('ready-to-show', () => hideToTray());
      if (backupFile) mainWindow.webContents.once('did-finish-load', () => mainWindow && mainWindow.webContents.send('account:backup', backupFile));
      if (account.isLoggedIn()) account.start();
    } else createLoginWindow();
    app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && showMainWindow());
  });

  app.on('window-all-closed', () => {
    destroyTray();
    if (account) account.stopShared();
    if (saveTimer) writeStore();
    app.quit();
  });
}
