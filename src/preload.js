'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const listener = (_e, data) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};
const call = (channel) => (...a) => ipcRenderer.invoke(channel, ...a);

contextBridge.exposeInMainWorld('api', {
  // arayüz dili (açılışta senkron alınır ki ilk çizim doğru dilde olsun)
  lang: ipcRenderer.sendSync('app:lang'),
  version: ipcRenderer.sendSync('app:version'),

  // Mastertool hesabı ve senkron
  accountState: call('account:state'),
  login: (email, password, remember) => ipcRenderer.invoke('account:login', { email, password, remember }),
  localMode: call('account:localMode'),
  signIn: call('account:signIn'),
  logout: call('account:logout'),
  syncNow: call('account:syncNow'),
  setSyncEnabled: call('account:setSync'),
  deleteRemoteLibrary: call('account:deleteRemote'),
  openWeb: call('account:openWeb'), // 'forgot' | 'register' | 'account'
  onAccountStatus: on('account:status'),
  onUpdateAvailable: on('app:update'),
  onLibraryBackup: on('account:backup'),
  openMastertool: call('app:openMastertool'),
  about: call('app:about'),
  checkUpdate: call('app:checkUpdate'),
  openLicenses: call('app:openLicenses'),
  showMain: call('app:showMain'),
  copyText: call('app:copy'),
  openUrl: call('app:openUrl'),
  openLogDir: call('app:openLogDir'),
  serialPorts: call('serial:list'),

  // depo
  getStore: call('store:get'),
  onStoreChanged: on('store:changed'),
  setSettings: call('settings:set'),
  pickDir: call('dialog:pickDir'),

  // bağlantılar, klasörler, görevler
  saveConnection: call('connection:save'),
  deleteConnection: call('connection:delete'),
  duplicateConnection: call('connection:duplicate'),
  moveConnection: (id, folderId) => ipcRenderer.invoke('connection:move', { id, folderId }),
  openConnection: call('connection:open'),
  saveFolder: call('folder:save'),
  moveFolder: (id, parentId) => ipcRenderer.invoke('folder:move', { id, parentId }),
  deleteFolder: call('folder:delete'),
  missionList: call('mission:list'),
  missionGet: call('mission:get'),
  missionSave: call('mission:save'),
  missionDelete: call('mission:delete'),

  // planner penceresi
  plannerInit: call('planner:init'),
  plannerConnect: call('planner:connect'),
  plannerDisconnect: call('planner:disconnect'),
  plannerCall: (method, ...args) => ipcRenderer.invoke('planner:call', method, args),
  plannerSubscribe: call('planner:subscribe'),
  plannerParams: call('planner:params'),
  plannerPopout: call('planner:popout'),
  plannerBriefs: call('planner:briefs'),
  replayStart: call('planner:replayStart'),
  replayControl: call('planner:replayControl'),
  replayStop: call('planner:replayStop'),
  paramMeta: call('params:meta'),
  onPlannerBrief: on('planner:brief'),
  onPlannerState: on('planner:state'),
  onPlannerMsgs: on('planner:msgs'),
  onPlannerText: on('planner:text'),
  onPlannerParams: on('planner:params'),
  onPlannerParamList: on('planner:paramlist'),
  onPlannerParam: on('planner:param'),
  onPlannerCalibration: on('planner:calibration'),
  onPlannerMission: on('planner:mission'),
  onPlannerPeers: on('planner:peers'),
  onPlannerReplay: on('planner:replay'),
  onPlannerConnection: on('planner:connection'),

  // hizmetler ve modül verisi
  svc: (service, method, ...args) => ipcRenderer.invoke('svc:call', { service, method, args }),
  onSvc: on('svc:event'),
  loadData: call('data:load'),
  saveData: call('data:save'),
  openFile: call('file:open'),
  saveFile: call('file:save'),

  // harita karoları
  tilesList: call('tiles:list'),
  tilesStats: call('tiles:stats'),
  tilesEstimate: call('tiles:estimate'),
  tilesDownload: call('tiles:download'),
  tilesCancel: call('tiles:cancel'),
  tilesClear: call('tiles:clear'),
  onTilesProgress: on('tiles:progress'),
});
