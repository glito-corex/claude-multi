'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  togglePanel: () => ipcRenderer.invoke('panel:toggle'),
  sideHover: (want, lock) => ipcRenderer.invoke('side:hover', !!want, !!lock),
  addAccount: (name) => ipcRenderer.invoke('account:add', name),
  renameAccount: (id, name) => ipcRenderer.invoke('account:rename', id, name),
  removeAccount: (id) => ipcRenderer.invoke('account:remove', id),
  assign: (id) => ipcRenderer.invoke('pane:assign', id),
  focusPane: (i) => ipcRenderer.invoke('pane:focus', i),
  addPane: () => ipcRenderer.invoke('pane:add'),
  newWindow: () => ipcRenderer.invoke('window:new'),
  closePane: (i) => ipcRenderer.invoke('pane:close', i),
  detachPane: (i) => ipcRenderer.invoke('pane:detach', i),

  // redimensionnement des panneaux
  splitStart: (id, alt) => ipcRenderer.invoke('split:start', id, !!alt),
  splitMove: (id, x, y) => ipcRenderer.invoke('split:move', id, x, y),
  splitEnd: () => ipcRenderer.invoke('split:end'),
  splitReset: (id) => ipcRenderer.invoke('split:reset', id),

  // menus clic droit (petite vue flottante)
  openMenu: (i, x, y) => ipcRenderer.invoke('menu:open', i, x, y),                // en-tête de panneau
  openAccountMenu: (id, x, y) => ipcRenderer.invoke('menu:openAccount', id, x, y), // compte du volet
  openGroupMenu: (id, x, y) => ipcRenderer.invoke('menu:openGroup', id, x, y),     // groupe du volet
  menuGet: () => ipcRenderer.invoke('menu:get'),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, m) => cb(m)),
  menuSub: (want, rowId) => ipcRenderer.invoke('menu:sub', !!want, rowId),
  menuAction: (rowId) => ipcRenderer.invoke('menu:action', rowId),
  menuPick: (id) => ipcRenderer.invoke('menu:pick', id),
  menuMove: (to) => ipcRenderer.invoke('menu:move', to),
  menuClose: () => ipcRenderer.invoke('menu:close'),

  // groupes de comptes (volet)
  createGroup: (name, accountId) => ipcRenderer.invoke('group:create', name, accountId),
  renameGroup: (id, name) => ipcRenderer.invoke('group:rename', id, name),
  deleteGroup: (id) => ipcRenderer.invoke('group:delete', id),
  toggleGroup: (id) => ipcRenderer.invoke('group:toggle', id),
  setGroup: (accountId, groupId) => ipcRenderer.invoke('account:group', accountId, groupId),
  // paramètres + RAM (pied du volet)
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),   // { reserveFraction, reserveFloorGB, sleepMinutes, notifyDone }
  sleepPane: (i) => ipcRenderer.invoke('pane:sleep', i),
  wakePane: (i) => ipcRenderer.invoke('pane:wake', i),
  zoomPane: (i, mode) => ipcRenderer.invoke('pane:zoom', i, mode),   // 'in' | 'out' | 'reset'
  pinPane: (i) => ipcRenderer.invoke('pane:pin', i),
  toggleFocus: () => ipcRenderer.invoke('focus:toggle'),
  castToggle: () => ipcRenderer.invoke('cast:toggle'),
  castTarget: (i, on) => ipcRenderer.invoke('cast:target', i, !!on),
  castSend: (text, replace) => ipcRenderer.invoke('cast:send', String(text || ''), !!replace),
  saveLayout: (name) => ipcRenderer.invoke('layout:save', name),
  applyLayout: (id) => ipcRenderer.invoke('layout:apply', id),
  deleteLayout: (id) => ipcRenderer.invoke('layout:delete', id),
  renameLayout: (id, name) => ipcRenderer.invoke('layout:rename', id, name),
  searchConversations: (q) => ipcRenderer.invoke('conv:search', q),
  openConversation: (accId, convId) => ipcRenderer.invoke('conv:open', accId, convId),
  openSettings: (tab) => ipcRenderer.invoke('settings:open', tab),      // volet : ouvre la fenêtre des paramètres
  cfgGet: () => ipcRenderer.invoke('cfg:get'),                           // (page des paramètres seulement)
  cfgSet: (patch) => ipcRenderer.invoke('cfg:set', patch),
  cfgClose: () => ipcRenderer.invoke('cfg:close'),
  duckCode: (user) => ipcRenderer.invoke('cfg:duckCode', String(user || '')),               // (page des paramètres seulement)
  duckLogin: (user, code) => ipcRenderer.invoke('cfg:duckLogin', String(user || ''), String(code || '')),
  duckOpenLogin: () => ipcRenderer.invoke('cfg:duckOpenLogin'),
  duckLogout: () => ipcRenderer.invoke('cfg:duckLogout'),
  duckGenerate: () => ipcRenderer.invoke('cfg:duckGenerate'),
  mcpRestart: () => ipcRenderer.invoke('cfg:mcpRestart'),                                  // (page des paramètres seulement)
  onCfg: (cb) => ipcRenderer.on('cfg', (_e, c) => cb(c)),
  getRam: () => ipcRenderer.invoke('ram:get'),
  onRam: (cb) => ipcRenderer.on('ram', (_e, r) => cb(r)),
  onSideCmd: (cb) => ipcRenderer.on('side:cmd', (_e, c) => cb(c)),
});
