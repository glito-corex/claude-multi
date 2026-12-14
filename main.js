'use strict';
const {
  app, BrowserWindow, WebContentsView, ipcMain, shell, session, Menu, clipboard, screen, dialog, Notification,
  nativeTheme, Tray, safeStorage,
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const memguard = require('./memguard');

/* ------------------------------------------------------------------ */
/*  Identité de l'app (barre des tâches Windows + icône)               */
/* ------------------------------------------------------------------ */
const APP_ID = 'com.claudemulti.app';
app.setAppUserModelId(APP_ID);

const ICON_FILE = path.join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const ICON = fs.existsSync(ICON_FILE) ? ICON_FILE : null;
const iconOpt = ICON ? { icon: ICON } : {};

/* ------------------------------------------------------------------ */
/*  Switches Chromium : on coupe tout ce qui ne sert pas               */
/*  (doit être fait AVANT app.whenReady)                               */
/* ------------------------------------------------------------------ */
const cl = app.commandLine;
[
  'disable-background-networking',
  'disable-component-update',
  'disable-default-apps',
  'disable-sync',
  'disable-breakpad',
  'disable-domain-reliability',
  'disable-client-side-phishing-detection',
  'disable-print-preview',
  'no-pings',
  'metrics-recording-only',
  'no-default-browser-check',
  'no-first-run',
  'disable-speech-api',
].forEach((s) => cl.appendSwitch(s));

cl.appendSwitch('disable-features', [
  'Translate',
  'MediaRouter',
  'OptimizationHints',
  'AutofillServerCommunication',
  'InterestFeedContentSuggestions',
  'CertificateTransparencyComponentUpdater',
  'BackForwardCache',          // garde moins de pages en RAM
  'SpareRendererForSitePerProcess',
].join(','));

cl.appendSwitch('disk-cache-size', String(100 * 1024 * 1024)); // 100 Mo max
cl.appendSwitch('media-cache-size', String(10 * 1024 * 1024));
cl.appendSwitch('js-flags', '--max-old-space-size=1024');       // plafond heap V8 par renderer

/* ------------------------------------------------------------------ */
/*  Constantes                                                         */
/* ------------------------------------------------------------------ */
const HOME = 'https://claude.ai/';
const MAX_PANES = 4;
const HEAD_H = 30;
const BAR_W = 48;
const PANEL_W = 260;
const GAP = 6;             // espace entre deux panneaux = zone de saisie du séparateur
const MIN_W = 320;         // largeur minimale d'un panneau (donc aussi sa largeur maximale = total − 320)
const MIN_H = 220;         // hauteur minimale d'un panneau (en-tête compris)

// menu clic droit d'un en-tête (dimensions identiques à celles de style.css)
const MENU_W = 210;        // colonne du bouton « Déplacer vers »
const SUB_W = 210;         // colonne du sous-menu des vues
const SUB_ITEM_H = 34;     // hauteur d'une ligne du sous-menu (« Vue N », nom de groupe)
const SUB_PAD = 8;         // marges haut + bas du sous-menu
const ROW_H = 36;          // hauteur d'une ligne du menu principal
const SUB_MAX = 8;         // lignes visibles du sous-menu avant défilement
const CAST_H = 104;        // hauteur de la barre « envoyer à plusieurs panneaux » (en bas de la fenêtre)
// couleurs de fond selon le thème (les pages elles-mêmes sont themées par common.js / style.css)
const THEME_BG = { dark: { bg: '#1f1e1d', side: '#262624', menu: '#2b2a28' }, light: { bg: '#faf9f5', side: '#f0eee6', menu: '#ffffff' } };
const BG = THEME_BG.dark.bg;
const TITLE_SEP = ' — ';   // « Claude — corex »

// domaines de l'app : la navigation reste dans le panneau
const APP_HOSTS = ['claude.ai', 'claude.com', 'anthropic.com', 'stripe.com'];
// domaines de connexion : ouverts en popup (le lien window.opener est conservé,
// indispensable pour « Continuer avec Google / Apple »)
const LOGIN_HOSTS = [
  'google.com', 'googleusercontent.com', 'gstatic.com', 'youtube.com',
  'apple.com', 'icloud.com', 'cdn-apple.com',
  'microsoftonline.com', 'microsoft.com', 'live.com',
  'okta.com', 'auth0.com',
];
const PERMS = ['clipboard-sanitized-write', 'clipboard-read', 'fullscreen', 'media', 'notifications'];

/* ------------------------------------------------------------------ */
/*  État                                                               */
/*                                                                     */
/*  Chaque BrowserWindow est un ESPACE DE TRAVAIL (« ws ») complet :   */
/*  jusqu'à 4 renderers, son volet, ses en-têtes, ses séparateurs, son  */
/*  menu. Les comptes et les groupes sont GLOBAUX ; un compte n'est     */
/*  connecté que dans UN renderer pour toute l'app, toutes fenêtres     */
/*  confondues. Les fenêtres sont totalement indépendantes : en fermer  */
/*  une ne ferme jamais les autres.                                     */
/* ------------------------------------------------------------------ */
const MAX_WINDOWS = 8;

const workspaces = [];          // espaces de travail (une fenêtre chacun), dans l'ordre d'ouverture
const viewWs = new WeakMap();   // WebContentsView -> espace de travail qui la contient (change quand on la déplace)
let wsSeq = 0;
let UA = '';
const closing = new WeakSet();  // vues fermées volontairement par l'app
const bursts = new Map();       // anti-boucle (crash / fermeture en rafale)
let quitting = false;           // l'app se ferme : l'état est figé (les fenêtres qui se ferment ne le modifient plus)
let unopened = [];              // fenêtres de la dernière session non rouvertes faute de RAM (gardées pour plus tard)
let retired = null;             // dernière fenêtre fermée par l'utilisateur (sert à restaurer l'espace à la relance)

/* Pastilles de couleur des comptes (palette fermée : valeurs libres refusées) */
const COLORS = [
  { id: '#d97757', name: 'Orange' }, { id: '#e5a23a', name: 'Ambre' }, { id: '#7fb069', name: 'Vert' },
  { id: '#4fb3a9', name: 'Turquoise' }, { id: '#5b9bd5', name: 'Bleu' }, { id: '#8e7cc3', name: 'Violet' },
  { id: '#d46a9f', name: 'Rose' }, { id: '#d4574a', name: 'Rouge' }, { id: '#9a978d', name: 'Gris' },
];
const ZOOM_MIN = -3;      // niveaux de zoom Chromium (facteur 1,2 ^ niveau) : de ≈58 % à ≈249 %
const ZOOM_MAX = 5;
const ZOOM_STEP = 0.5;

const SLEEP_CHOICES = [0, 5, 10, 15, 30, 60];   // minutes d'inactivité avant la veille d'un panneau (0 = jamais)
const THEMES = ['system', 'dark', 'light'];
const DEFAULT_SETTINGS = {
  reserveFraction: 0.15, reserveFloorGB: 2,   // RAM laissée à Windows (voir memguard.js)
  sleepMinutes: 10, notifyDone: true,
  theme: 'system',                            // thème de l'app (suit Windows par défaut)
  accent: '#d97757',                          // couleur d'accentuation (palette COLORS)
  runInTray: true,                            // fermer la dernière fenêtre = rester en arrière-plan (icône près de l'horloge)
  openAtLogin: false,                         // lancer avec Windows
  restoreSession: true,                       // rouvrir la dernière conversation, au même défilement, avec le brouillon
};
const MAX_LAYOUTS = 12;

const state = {
  settings: { ...DEFAULT_SETTINGS },
  accounts: [],                 // [{ id, name, group, color, zoom, pinned, last }]  (group = id d'un groupe, ou null)
  groups: [],                   // [{ id, name, collapsed }]  groupes de comptes dans le volet
  layouts: [],                  // [{ id, name, slots, ratios, focus }]  dispositions enregistrées
  duck: null,                   // { user, token, enc, recent[] } : compte Duck Address (jeton chiffré par Windows si possible)
  trayHint: false,              // l'info « l'app continue en arrière-plan » a déjà été montrée
};

const defaultRatios = () => ({ col: [0.5, 0.5], row: 0.5 });
const emptySnap = () => ({ slots: [null], focus: 0, panelOpen: false, ratios: defaultRatios() });

const statePath = () => path.join(app.getPath('userData'), 'state.json');

/* Ce qui est enregistré pour une fenêtre. */
function snapOf(ws) {
  return {
    slots: [...ws.slots],
    focus: ws.focus,
    panelOpen: ws.panelOpen,
    // position des séparateurs (part de l'espace utile, 0–1) :
    //   col[0] = séparateur vertical de la rangée du haut (ou seule rangée), col[1] = celui de la rangée du bas
    //   row    = séparateur horizontal entre les deux rangées (3 ou 4 panneaux)
    ratios: { col: [...ws.ratios.col], row: ws.ratios.row },
  };
}

function serialize() {
  let windows = workspaces.filter((w) => w.win && !w.win.isDestroyed()).map(snapOf);
  if (!windows.length) windows = [retired || emptySnap()];
  windows = windows.concat(unopened);
  return {
    settings: state.settings, accounts: state.accounts, groups: state.groups, layouts: state.layouts,
    trayHint: state.trayHint, duck: state.duck, windows,
  };
}

function writeState() {
  try { fs.writeFileSync(statePath(), JSON.stringify(serialize(), null, 2)); } catch { /* ignore */ }
}

let saveTimer = null;
function scheduleSave() {
  if (quitting) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeState, 300);
}

/* Valide la fenêtre lue sur le disque. `seen` : comptes déjà placés (un compte = un seul renderer, partout). */
function sanitizeWin(s, ids, seen) {
  const okRatio = (v) => typeof v === 'number' && v >= 0.1 && v <= 0.9;
  const out = emptySnap();
  if (!s || typeof s !== 'object') return out;
  if (Array.isArray(s.slots) && s.slots.length) {
    out.slots = s.slots.slice(0, MAX_PANES).map((id) => {
      if (!ids.has(id) || seen.has(id)) return null;
      seen.add(id);
      return id;
    });
  }
  out.focus = Number.isInteger(s.focus) ? Math.min(Math.max(s.focus, 0), out.slots.length - 1) : 0;
  out.panelOpen = s.panelOpen === true;
  const r = s.ratios;
  if (r && Array.isArray(r.col)) out.ratios.col = [okRatio(r.col[0]) ? r.col[0] : 0.5, okRatio(r.col[1]) ? r.col[1] : 0.5];
  if (r && okRatio(r.row)) out.ratios.row = r.row;
  return out;
}

/* Paramètres : réserve de RAM entre 5 et 50 % de la RAM, plancher entre 0 et 16 Go. Valeur invalide → défaut. */
/* `base` : valeurs gardées quand un réglage d'apparence est invalide (les réserves de RAM retombent sur les défauts). */
function sanitizeSettings(s, base = DEFAULT_SETTINGS) {
  const f = Number(s && s.reserveFraction);
  const g = Number(s && s.reserveFloorGB);
  return {
    reserveFraction: Number.isFinite(f) && f >= 0.05 && f <= 0.5 ? Math.round(f * 100) / 100 : DEFAULT_SETTINGS.reserveFraction,
    reserveFloorGB: Number.isFinite(g) && g >= 0 && g <= 16 ? Math.round(g * 2) / 2 : DEFAULT_SETTINGS.reserveFloorGB,
    sleepMinutes: SLEEP_CHOICES.includes(Number(s && s.sleepMinutes)) ? Number(s.sleepMinutes) : DEFAULT_SETTINGS.sleepMinutes,
    notifyDone: !(s && s.notifyDone === false),
    theme: THEMES.includes(s && s.theme) ? s.theme : base.theme,
    accent: COLORS.some((c) => c.id === (s && s.accent)) ? s.accent : base.accent,
    runInTray: !(s && s.runInTray === false),
    openAtLogin: !!(s && s.openAtLogin === true),
    restoreSession: !(s && s.restoreSession === false),
  };
}

/* ------------------------------------------------------------------ */
/*  Duck Address : générer une adresse @duck.com (comme l'extension)    */
/*  Le jeton ne quitte jamais le processus principal : les pages ne     */
/*  voient que « connecté ou non » et le nom d'utilisateur.             */
/* ------------------------------------------------------------------ */
const DUCK_API = 'https://quack.duckduckgo.com/api';
const duckClean = (u) => String(u || '').trim().toLowerCase().replace(/@duck\.com$/, '');
const duckUserOk = (u) => /^[a-z0-9._-]{1,64}$/.test(u);

function sanitizeDuck(d) {
  if (!d || typeof d !== 'object' || typeof d.token !== 'string' || !d.token || d.token.length > 4096) return null;
  const user = duckClean(d.user);
  if (user && !duckUserOk(user)) return null;        // vide = connecté via la page DuckDuckGo (nom inconnu)
  const recent = Array.isArray(d.recent) ? d.recent.filter((a) => typeof a === 'string' && /^[a-z0-9-]{1,40}@duck\.com$/.test(a)).slice(0, 8) : [];
  return { user, token: d.token, enc: d.enc === true, recent };
}

function duckSave(user, token) {
  let enc = false;
  let tok = token;
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) { tok = safeStorage.encryptString(token).toString('base64'); enc = true; }
  } catch { /* jeton gardé tel quel */ }
  state.duck = { user, token: tok, enc, recent: (state.duck && state.duck.user === user ? state.duck.recent : []) || [] };
  scheduleSave();
}

function duckToken() {
  const d = state.duck;
  if (!d) return '';
  try { return d.enc ? safeStorage.decryptString(Buffer.from(d.token, 'base64')) : d.token; } catch { return ''; }
}

const duckStatus = () => ({ connected: !!state.duck, user: state.duck ? state.duck.user : '', login: !!(duckWin && !duckWin.isDestroyed()), encrypted: !!(state.duck && state.duck.enc), recent: state.duck ? [...state.duck.recent] : [] });

async function duckFetch(url, init) {
  const f = globalThis.fetch;
  if (typeof f !== 'function') throw new Error('network');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try { return await f(url, { ...init, signal: ctl.signal }); } finally { clearTimeout(t); }
}

/* Étape 1 : DuckDuckGo envoie un code à usage unique (« passphrase ») à l'adresse privée de l'utilisateur. */
async function duckRequestCode(userRaw) {
  const user = duckClean(userRaw);
  if (!duckUserOk(user)) return { ok: false, error: 'user' };
  try {
    const r = await duckFetch(`${DUCK_API}/auth/loginlink?${new URLSearchParams({ user })}`);
    return r.ok ? { ok: true } : { ok: false, error: r.status === 404 ? 'user' : 'network' };
  } catch { return { ok: false, error: 'network' }; }
}

/* Étape 2 : le code contre un jeton. */
async function duckLogin(userRaw, codeRaw) {
  const user = duckClean(userRaw);
  // le mail de DuckDuckGo contient soit 4 mots, soit un lien « …/email/login?user=…&otp=mot-mot-mot-mot » : les deux sont acceptés
  let rawCode = String(codeRaw || '').trim();
  if (rawCode.length > 2000) return { ok: false, error: 'code' };
  const linkM = /[?&]otp=([^&\s#]+)/i.exec(rawCode);
  if (linkM) { try { rawCode = decodeURIComponent(linkM[1].replace(/\+/g, ' ')); } catch { rawCode = linkM[1]; } }
  const otp = rawCode.toLowerCase().split(/[\s,+\-_.]+/).filter(Boolean).join(' ');
  if (!duckUserOk(user)) return { ok: false, error: 'user' };
  if (!otp || otp.length > 200) return { ok: false, error: 'code' };
  try {
    const r = await duckFetch(`${DUCK_API}/auth/login?${new URLSearchParams({ user, otp })}`);
    if (!r.ok) return { ok: false, error: r.status === 401 || r.status === 400 || r.status === 404 ? 'code' : 'network' };
    const j = await r.json();
    if (!j || typeof j.token !== 'string' || !/^[a-z0-9]{1,512}$/i.test(j.token)) return { ok: false, error: 'code' };
    // le jeton de connexion s'échange contre le jeton d'accès (celui qui sert à créer les adresses)
    let access = j.token;
    try {
      const d = await duckFetch(`${DUCK_API}/email/dashboard`, { headers: { Authorization: `Bearer ${j.token}` } });
      if (d.ok) { const dj = await d.json(); if (dj && typeof dj.access_token === 'string' && /^[a-z0-9]{1,512}$/i.test(dj.access_token)) access = dj.access_token; }
    } catch { /* on garde le jeton de connexion */ }
    duckSave(user, access);
    return { ok: true };
  } catch { return { ok: false, error: 'network' }; }
}

function duckLogout() { state.duck = null; scheduleSave(); }

/* POST sur l'API des adresses avec un jeton donné. */
async function duckPost(token) {
  try {
    const r = await duckFetch(`${DUCK_API}/email/addresses`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } });
    if (r.status === 401) return { ok: false, error: 'notconnected' };
    if (!r.ok) return { ok: false, error: 'network' };
    const j = await r.json();
    const a = j && typeof j.address === 'string' ? j.address.trim().toLowerCase().replace(/@duck\.com$/, '') : '';
    if (!/^[a-z0-9-]{1,40}$/.test(a)) return { ok: false, error: 'network' };
    return { ok: true, address: `${a}@duck.com` };
  } catch { return { ok: false, error: 'network' }; }
}

const duckRemember = (address) => {
  if (state.duck) state.duck.recent = [address, ...state.duck.recent.filter((x) => x !== address)].slice(0, 8);
  scheduleSave();
};

/* Une nouvelle adresse privée : <alias>@duck.com */
async function duckNewAddress() {
  const token = duckToken();
  if (!token) return { ok: false, error: 'notconnected' };
  const r = await duckPost(token);
  if (r.ok) duckRemember(r.address);
  else if (r.error === 'notconnected') duckLogout();
  return r;
}

/* Connexion par la VRAIE page de DuckDuckGo : l'utilisateur s'y connecte comme dans son navigateur ;
   on lit le jeton dans les requêtes que la page envoie elle-même à l'API (aucun mot de passe ni code ne passe par nous). */
let duckWin = null;
function duckOpenLogin(ws) {
  if (duckWin && !duckWin.isDestroyed()) { try { duckWin.show(); duckWin.focus(); } catch { /* ignore */ } return; }
  const ses = session.fromPartition('persist:duck-login');
  try { if (UA) ses.setUserAgent(UA); } catch { /* ignore */ }
  const win = new BrowserWindow({
    width: 600, height: 780, minWidth: 420, minHeight: 520,
    title: 'Connexion DuckDuckGo', autoHideMenuBar: true,
    ...(alive(ws) ? { parent: ws.win } : {}),
    backgroundColor: THEME_BG[themeName()].bg,
    webPreferences: { preload: path.join(__dirname, 'ddg-bridge.js'), partition: 'persist:duck-login', sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, devTools: false, spellcheck: false },
  });
  duckWin = win;
  try { win.setMenuBarVisibility(false); } catch { /* ignore */ }
  harden(win.webContents, () => win, true);
  let busy = false;
  const seen = new Set();
  const onHeaders = (details, cb) => {
    const h = (details && details.requestHeaders) || {};
    const auth = String(h.Authorization || h.authorization || '');
    const m = /^Bearer\s+([A-Za-z0-9]{8,512})$/.exec(auth);
    if (m && !busy && !seen.has(m[1])) {
      seen.add(m[1]);
      busy = true;
      setImmediate(async () => {
        try { await duckAdopt(m[1], ws, win); } finally { busy = false; }
      });
    }
    cb({ requestHeaders: h });
  };
  try { ses.webRequest.onBeforeSendHeaders({ urls: ['https://quack.duckduckgo.com/*'] }, onHeaders); } catch { /* ignore */ }
  win.on('closed', () => {
    try { ses.webRequest.onBeforeSendHeaders(null); } catch { /* ignore */ }
    if (duckWin === win) duckWin = null;
  });
  win.loadURL('https://duckduckgo.com/email/settings/autofill').catch(() => {});
}

/* Poignée de main avec la page (voir ddg-bridge.js) : seuls la fenêtre de connexion, sur duckduckgo.com/email, sont écoutés. */
function duckBridgeSender(e) {
  if (!duckWin || duckWin.isDestroyed() || e.sender !== duckWin.webContents) return false;
  try { const u = new URL(e.sender.getURL()); return u.origin === 'https://duckduckgo.com' && u.pathname.startsWith('/email'); } catch { return false; }
}

async function duckBridgeUser(e, data) {
  if (!duckBridgeSender(e) || !data || typeof data !== 'object') return { ok: false };
  const token = String(data.token || '');
  const user = duckClean(data.userName);
  if (!/^[a-z0-9]{8,512}$/i.test(token) || !user || !duckUserOk(user)) return { ok: false };
  const r = await duckPost(token);
  if (!r.ok) return { ok: false };
  duckSave(user, token);
  duckRemember(r.address);
  try { clipboard.writeText(r.address); } catch { /* ignore */ }
  try {
    const n = new Notification({ title: 'DuckDuckGo connecté', body: `Connecté (${user}@duck.com). Adresse créée : ${r.address} — copiée.`, silent: true });
    liveNotifs.add(n); n.on('close', () => liveNotifs.delete(n)); n.show();
  } catch { /* ignore */ }
  const w = duckWin;
  setTimeout(() => { try { if (w && !w.isDestroyed()) w.close(); } catch { /* ignore */ } }, 1500);   // le temps que la page affiche « connecté »
  pushAll();
  for (const x of workspaces) if (alive(x) && x.settingsView) pushCfg(x);
  return { ok: true };
}

/* Un jeton vu dans la page : on vérifie qu'il sert bien à créer des adresses (au besoin après l'échange « dashboard »). */
async function duckAdopt(token, ws, win) {
  let access = token;
  let r = await duckPost(access);
  if (!r.ok && r.error === 'notconnected') {
    try {
      const d = await duckFetch(`${DUCK_API}/email/dashboard`, { headers: { Authorization: `Bearer ${token}` } });
      if (d.ok) {
        const dj = await d.json();
        if (dj && typeof dj.access_token === 'string' && /^[a-z0-9]{1,512}$/i.test(dj.access_token)) { access = dj.access_token; r = await duckPost(access); }
      }
    } catch { /* ignore */ }
  }
  if (!r.ok) return false;
  duckSave('', access);
  duckRemember(r.address);
  try { clipboard.writeText(r.address); } catch { /* ignore */ }
  try {
    const n = new Notification({ title: 'DuckDuckGo connecté', body: `Une première adresse a été créée : ${r.address} (copiée).`, silent: true });
    liveNotifs.add(n); n.on('close', () => liveNotifs.delete(n)); n.show();
  } catch { /* ignore */ }
  try { if (win && !win.isDestroyed()) win.close(); } catch { /* ignore */ }
  pushAll();
  if (alive(ws)) pushCfg(ws);
  return true;
}

let duckBusy = false;
/* Génère, copie dans le presse-papiers et (si on donne un webContents) insère dans le champ sélectionné. */
async function duckGenerate(ws, wc) {
  if (!state.duck) { if (alive(ws)) openSettings(ws, 'duck'); return { ok: false, error: 'notconnected' }; }
  if (duckBusy) return { ok: false, error: 'busy' };
  duckBusy = true;
  try {
    const r = await duckNewAddress();
    if (r.ok) {
      try { clipboard.writeText(r.address); } catch { /* ignore */ }
      if (wc && !(typeof wc.isDestroyed === 'function' && wc.isDestroyed())) { try { wc.insertText(r.address); } catch { /* ignore */ } }
      try {
        const n = new Notification({ title: 'Adresse Duck créée', body: `${r.address} — copiée dans le presse-papiers.`, silent: true });
        liveNotifs.add(n); n.on('close', () => liveNotifs.delete(n)); n.show();
      } catch { /* ignore */ }
    } else if (r.error === 'notconnected' && alive(ws)) {
      openSettings(ws, 'duck');
    }
    pushAll();
    return r;
  } finally { duckBusy = false; }
}

/* Dernière conversation d'un compte : adresse, défilement (px depuis le bas) et brouillon en cours. */
function sanitizeLast(l) {
  if (!l || typeof l !== 'object' || typeof l.url !== 'string' || l.url.length > 2048 || !isAppUrl(l.url)) return null;
  const fb = Number(l.fromBottom);
  return {
    url: l.url,
    fromBottom: Number.isFinite(fb) && fb >= 0 && fb <= 1e7 ? Math.round(fb) : 0,
    draft: typeof l.draft === 'string' ? l.draft.slice(0, 20000) : '',
  };
}

/* Dispositions enregistrées : comptes inconnus → case vide ; un compte n'apparaît qu'une fois par disposition. */
function sanitizeLayouts(raw, ids) {
  if (!Array.isArray(raw)) return [];
  const okRatio = (v) => typeof v === 'number' && v >= 0.1 && v <= 0.9;
  const seenId = new Set();
  const out = [];
  for (const l of raw) {
    if (out.length >= MAX_LAYOUTS) break;
    if (!l || typeof l.id !== 'string' || !/^[a-z0-9]+$/.test(l.id) || seenId.has(l.id)) continue;
    const name = typeof l.name === 'string' ? l.name.trim().slice(0, 40) : '';
    if (!name || !Array.isArray(l.slots) || !l.slots.length) continue;
    seenId.add(l.id);
    const used = new Set();
    const slots = l.slots.slice(0, MAX_PANES).map((id) => (ids.has(id) && !used.has(id) && used.add(id) ? id : null));
    const r = l.ratios;
    out.push({
      id: l.id,
      name,
      slots,
      focus: Number.isInteger(l.focus) ? Math.min(Math.max(l.focus, 0), slots.length - 1) : 0,
      ratios: {
        col: r && Array.isArray(r.col) ? [okRatio(r.col[0]) ? r.col[0] : 0.5, okRatio(r.col[1]) ? r.col[1] : 0.5] : [0.5, 0.5],
        row: r && okRatio(r.row) ? r.row : 0.5,
      },
    });
  }
  return out;
}

/* Retourne la liste des fenêtres à ouvrir (au moins une). */
function loadState() {
  let wins = [emptySnap()];
  try {
    const s = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    if (Array.isArray(s.groups)) {
      const seenG = new Set();
      state.groups = s.groups
        .filter((g) => g && typeof g.id === 'string' && /^[a-z0-9]+$/.test(g.id)
          && typeof g.name === 'string' && g.name.trim() && !seenG.has(g.id) && seenG.add(g.id))
        .map((g) => ({ id: g.id, name: g.name.trim().slice(0, 40), collapsed: g.collapsed === true }));
    }
    if (s.settings && typeof s.settings === 'object') state.settings = sanitizeSettings(s.settings);
    const groupIds = new Set(state.groups.map((g) => g.id));
    if (Array.isArray(s.accounts)) {
      state.accounts = s.accounts
        .filter((a) => a && /^[a-z0-9]+$/.test(a.id) && typeof a.name === 'string')
        .map((a) => ({
          id: a.id,
          name: a.name.slice(0, 40),
          group: typeof a.group === 'string' && groupIds.has(a.group) ? a.group : null,   // groupe inconnu → sans groupe
          color: COLORS.some((c) => c.id === a.color) ? a.color : null,                  // pastille (palette fermée)
          zoom: Number.isFinite(a.zoom) && a.zoom >= ZOOM_MIN && a.zoom <= ZOOM_MAX ? Math.round(a.zoom * 2) / 2 : 0,
          pinned: a.pinned === true,                                                      // panneau épinglé : jamais mis en veille
          last: sanitizeLast(a.last),                                                     // dernière conversation (restauration de session)
        }));
    }
    const ids = new Set(state.accounts.map((a) => a.id));
    state.layouts = sanitizeLayouts(s.layouts, ids);
    state.trayHint = s.trayHint === true;
    state.duck = sanitizeDuck(s.duck);
    const seen = new Set();
    // ancien format (une seule fenêtre) : slots / focus / panelOpen / ratios à la racine
    const raw = Array.isArray(s.windows) && s.windows.length ? s.windows.slice(0, MAX_WINDOWS) : [s];
    wins = raw.map((w) => sanitizeWin(w, ids, seen));
    // une fenêtre vide en plus d'autres n'a pas d'intérêt à la relance
    const useful = wins.filter((w) => w.slots.some(Boolean));
    if (wins.length > 1) wins = useful.length ? useful : [wins[0]];
  } catch { /* premier lancement */ }
  return wins;
}

const partition = (id) => `persist:acc-${id}`;
const accountName = (id) => (state.accounts.find((a) => a.id === id) || {}).name || 'Claude';
const windowTitle = (id) => (id ? `Claude${TITLE_SEP}${accountName(id)}` : 'Claude');
const alive = (ws) => !!ws && !!ws.win && !ws.win.isDestroyed();
const winFocused = (ws) => alive(ws) && (typeof ws.win.isFocused === 'function' ? ws.win.isFocused() : true);

/* ------------------------------------------------------------------ */
/*  Garde-fou mémoire : pas de limite fixe, une RÉSERVE laissée à Windows */
/*  (voir memguard.js). On refuse seulement ce que l'utilisateur vient   */
/*  d'ouvrir ; rien d'autre n'est fermé.                                 */
/* ------------------------------------------------------------------ */
// réserve laissée à Windows : state.settings (défaut 15 % de la RAM, au moins 2 Go ; réglable dans le volet)
const applyMemSettings = () => memguard.setLimits(state.settings.reserveFraction, state.settings.reserveFloorGB * 1024 ** 3);
let memNoticeOpen = false;

const gb = (n) => (n / 1024 ** 3).toFixed(1).replace('.', ',') + ' Go';

function memoryNotice(what, parent, c) {
  if (memNoticeOpen) return;               // une seule popup à la fois
  memNoticeOpen = true;
  const opts = {
    type: 'warning',
    title: 'Mémoire insuffisante',
    message: `Impossible d'ouvrir ${what}.`,
    detail:
      `Claude Multi utilise déjà ${gb(c.appPrivate)} de RAM et il ne reste que ${gb(c.availRam)} de libre.\n`
      + `Pour éviter que Windows ne rame, l'app doit laisser au moins ${gb(c.reserve)} de RAM libre `
      + `(son plafond actuel est d'environ ${gb(c.budget)}, selon ce que tu utilises à côté). `
      + `${what[0].toUpperCase()}${what.slice(1)} aurait pris environ ${gb(c.estimate)} de plus.\n\n`
      + 'Rien d\'autre n\'a été fermé. Ferme une fenêtre ou un autre programme, puis réessaie.',
    buttons: ['OK'],
    noLink: true,
  };
  const done = () => { memNoticeOpen = false; };
  try {
    const p = parent && !parent.isDestroyed() ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts);
    Promise.resolve(p).then(done, done);
  } catch { done(); }
}

/* true = on peut ouvrir ; false = refusé (popup affichée) */
function memoryAllows(what, parentWs) {
  const c = memguard.check();
  if (c.ok) return true;
  memoryNotice(what, parentWs && alive(parentWs) ? parentWs.win : null, c);
  return false;
}

/* webContents d'une vue, ou null si elle est détruite
   (WebContentsView.webContents vaut undefined après destruction) */
function wcOf(view) {
  try {
    const wc = view && view.webContents;
    return wc && !wc.isDestroyed() ? wc : null;
  } catch { return null; }
}

/* vrai si `key` a déclenché plus de `max` événements en `ms` millisecondes */
function tooMany(key, max = 3, ms = 10000) {
  const now = Date.now();
  const arr = (bursts.get(key) || []).filter((t) => now - t < ms);
  arr.push(now);
  bursts.set(key, arr);
  return arr.length > max;
}

/* ------------------------------------------------------------------ */
/*  État d'exécution d'un panneau : dernière utilisation, veille, réponse */
/*  en cours. Attaché à la VUE (pas à la case), donc il suit la vue      */
/*  quand on la déplace d'une fenêtre à l'autre.                         */
/* ------------------------------------------------------------------ */
const viewInfo = new WeakMap();
function infoOf(view) {
  let i = viewInfo.get(view);
  if (!i) { i = { lastUse: Date.now(), asleep: false, url: HOME, busy: false, busySince: 0, polling: false }; viewInfo.set(view, i); }
  return i;
}
const touch = (view) => { if (view) infoOf(view).lastUse = Date.now(); };

const TICK_MS = Number(process.env.CM_TICK_MS) || 3000;               // cadence de surveillance (réglable pour les tests)
const SLEEP_UNIT_MS = Number(process.env.CM_SLEEP_UNIT_MS) || 60000;   // 1 « minute » de veille
const BUSY_MIN_MS = Number(process.env.CM_BUSY_MIN_MS) || 2500;        // en dessous, pas de notification (réponse quasi instantanée)

/* Claude est-il en train de répondre ? (bouton « Arrêter » ou message en cours de streaming)
   Les sélecteurs sont regroupés ici : à ajuster si claude.ai change son interface. */
const BUSY_JS = `(() => { try { return !!document.querySelector('[data-is-streaming="true"], button[aria-label="Stop response"], button[aria-label="Arrêter la réponse"], button[aria-label^="Stop"], button[aria-label^="Arrêter"]'); } catch (e) { return false; } })()`;

/* La page « en veille » (sleep.html) n'a pas de pont vers l'app : un clic dessus ouvre cette adresse
   « sentinelle », interceptée ici. Elle ne réveille que si le panneau dort réellement. */
const WAKE_URL = 'https://claude.ai/#cm-wake';
function wakeFromSleepPage(wc) {
  for (const ws of workspaces) {
    if (!alive(ws)) continue;
    const i = ws.views.findIndex((v) => v && wcOf(v) === wc);
    if (i < 0) continue;
    const info = infoOf(ws.views[i]);
    let url = '';
    try { url = wc.getURL(); } catch { /* ignore */ }
    if (!info.asleep || !/^file:/i.test(url)) return;     // une vraie page Claude ne peut pas s'en servir
    ws.focus = i;
    if (wakePane(ws, i)) pushAll();
    return;
  }
}

const clampZoom = (z) => Math.min(Math.max(z, ZOOM_MIN), ZOOM_MAX);

/* ------------------------------------------------------------------ */
/*  Thème, icône de la zone de notification, démarrage avec Windows    */
/* ------------------------------------------------------------------ */
const isDark = () => { try { return nativeTheme ? !!nativeTheme.shouldUseDarkColors : true; } catch { return true; } };
const themeName = () => (isDark() ? 'dark' : 'light');

// fond des fenêtres / du volet / du menu (évite un flash de la mauvaise couleur au redimensionnement)
function paintBackgrounds() {
  const c = THEME_BG[themeName()];
  for (const ws of workspaces) {
    if (!alive(ws)) continue;
    try { ws.win.setBackgroundColor(c.bg); } catch { /* ignore */ }
    try { if (ws.sideView) ws.sideView.setBackgroundColor(c.side); } catch { /* ignore */ }
    try { if (ws.menuView) ws.menuView.setBackgroundColor(c.menu); } catch { /* ignore */ }
  }
}

// « Système » suit Windows ; « Sombre » / « Clair » forcent aussi le thème des pages Claude (prefers-color-scheme)
function applyTheme() {
  try { if (nativeTheme) nativeTheme.themeSource = state.settings.theme; } catch { /* ignore */ }
  paintBackgrounds();
}

let tray = null;
const liveWindows = () => workspaces.filter(alive);

function showAllWindows() {
  const live = liveWindows();
  if (!live.length) { createWorkspace(retired || emptySnap()); return; }
  for (const ws of live) {
    try { if (ws.win.isMinimized()) ws.win.restore(); ws.win.show(); } catch { /* ignore */ }
  }
  try { live[0].win.focus(); } catch { /* ignore */ }
}

function ensureTray() {
  const want = !!state.settings.runInTray && !!ICON && typeof Tray === 'function';
  if (want && !tray) {
    try {
      tray = new Tray(ICON);
      tray.setToolTip('Claude Multi');
      tray.on('click', showAllWindows);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Ouvrir Claude Multi', click: showAllWindows },
        { label: 'Nouvelle fenêtre', click: () => { showAllWindows(); const l = liveWindows(); if (l.length) actions.newWindow(l[l.length - 1]); pushAll(); } },
        { type: 'separator' },
        { label: 'Quitter', click: () => app.quit() },
      ]));
    } catch { tray = null; }
  } else if (!want && tray) {
    try { tray.destroy(); } catch { /* ignore */ }
    tray = null;
    // plus d'icône : on ne laisse jamais une fenêtre cachée sans moyen de la rouvrir
    for (const ws of liveWindows()) { try { if (!ws.win.isVisible()) ws.win.show(); } catch { /* ignore */ } }
  }
}

/* Dernière fenêtre visible fermée : elle est cachée (et non détruite) pour que les panneaux continuent
   de tourner en arrière-plan (notifications « Claude a fini »). */
function hideToTray(ws) {
  try { ws.win.hide(); } catch { return; }
  if (state.trayHint) return;
  state.trayHint = true;
  scheduleSave();
  try {
    if (Notification.isSupported()) {
      const n = new Notification({
        title: 'Claude Multi continue en arrière-plan',
        body: 'Clique sur l\'icône près de l\'horloge pour le rouvrir, ou fais clic droit › Quitter. (Réglable dans ⚙ Paramètres.)',
        ...(iconOpt.icon ? { icon: iconOpt.icon } : {}),
      });
      liveNotifs.add(n);
      n.on('close', () => liveNotifs.delete(n));
      n.show();
    }
  } catch { /* ignore */ }
}

function applyLogin() {
  try {
    app.setLoginItemSettings({
      openAtLogin: !!state.settings.openAtLogin,
      path: process.execPath,
      args: app.isPackaged ? ['--hidden'] : [app.getAppPath(), '--hidden'],   // démarre dans la zone de notification
    });
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/*  Sessions (1 partition persistante par compte = cookies séparés)    */
/* ------------------------------------------------------------------ */
const configured = new Set();
function configureSession(id) {
  if (configured.has(id)) return;
  configured.add(id);
  const ses = session.fromPartition(partition(id));
  ses.setUserAgent(UA);
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(PERMS.includes(perm)));
  ses.setPermissionCheckHandler((_wc, perm) => PERMS.includes(perm));
  ses.setDevicePermissionHandler(() => false);   // pas d'USB / HID / série / Bluetooth

  // Google refuse les « navigateurs embarqués » : on retire toute mention d'Electron
  // des client hints envoyés à ses domaines.
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['https://*.google.com/*', 'https://*.googleusercontent.com/*'] },
    (details, cb) => {
      const headers = details.requestHeaders;
      for (const k of Object.keys(headers)) {
        const low = k.toLowerCase();
        if (low === 'sec-ch-ua' || low === 'sec-ch-ua-full-version-list') {
          headers[k] = String(headers[k])
            .split(',')
            .filter((part) => !/electron/i.test(part))
            .join(',')
            .trim();
        }
      }
      cb({ requestHeaders: headers });
    },
  );
}

/* ------------------------------------------------------------------ */
/*  Sécurité / confort des pages Claude                                */
/* ------------------------------------------------------------------ */
function parseUrl(u) {
  try { return new URL(u); } catch { return null; }
}
const hostIn = (host, list) => list.some((d) => host === d || host.endsWith('.' + d));
function isAppUrl(u) {
  const p = parseUrl(u);
  return !!p && p.protocol === 'https:' && hostIn(p.hostname, APP_HOSTS);
}
function isLoginUrl(u) {
  const p = parseUrl(u);
  return !!p && p.protocol === 'https:' && hostIn(p.hostname, LOGIN_HOSTS);
}
const isAllowed = (u) => isAppUrl(u) || isLoginUrl(u);

function openExternal(u) {
  const p = parseUrl(u);
  if (p && (p.protocol === 'https:' || p.protocol === 'http:')) shell.openExternal(u);
}

/* La popup utilise EXPLICITEMENT la session du panneau qui l'a ouverte :
   le cookie de connexion atterrit dans le compte de ce panneau, jamais ailleurs. */
function popupOptions(owner, ses) {
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      width: 520,
      height: 720,
      title: 'Connexion',
      backgroundColor: BG,
      autoHideMenuBar: true,
      ...iconOpt,
      ...(owner && !owner.isDestroyed() ? { parent: owner } : {}),
      webPreferences: {
        ...(ses ? { session: ses } : {}),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        devTools: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
      },
    },
  };
}

/* Gestion de window.open / target=_blank.
   - popup de connexion (Google, Apple…) ou window.open avec features : VRAIE fenêtre,
     avec window.opener, qui se ferme toute seule en fin de connexion (sans toucher au panneau)
   - lien vers claude.ai / anthropic.com : chargé dans la même vue
   - le reste : navigateur du système */
function openHandler(wc, getOwner, details) {
  const { url, features, disposition } = details;
  if (url === WAKE_URL) { wakeFromSleepPage(wc); return { action: 'deny' }; }   // clic sur la page « en veille »
  const blank = url === 'about:blank';
  const wantsPopup = blank || !!features || disposition === 'new-window' || isLoginUrl(url);
  if (wantsPopup && (blank || isAllowed(url))) return popupOptions(getOwner(), wc.session);
  if (isAppUrl(url)) {
    wc.loadURL(url).catch(() => {});
    return { action: 'deny' };
  }
  openExternal(url);
  return { action: 'deny' };
}

function harden(wc, getOwner, popup = false) {
  wc.setWindowOpenHandler((details) => openHandler(wc, getOwner, details));

  // les popups créées par cette page sont durcies à leur tour (popups imbriquées comprises)
  wc.on('did-create-window', (child) => {
    harden(child.webContents, () => child, true);
    try { child.setMenuBarVisibility(false); } catch { /* ignore */ }
  });

  wc.on('will-navigate', (e, url) => {
    if (popup) {
      // dans une popup de connexion : tout https est permis (SSO, IdP d'entreprise…)
      if (!/^(https:|about:)/i.test(url)) e.preventDefault();
      return;
    }
    if (!isAllowed(url)) { e.preventDefault(); openExternal(url); }
  });

  wc.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && (input.control || input.meta) && input.key.toLowerCase() === 'r') {
      e.preventDefault();
      wc.reload();
    }
  });

  wc.on('context-menu', (_e, p) => {
    const t = [];
    if (p.isEditable) {
      t.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' });
      const owner = typeof getOwner === 'function' ? getOwner() : null;
      const wsOwner = workspaces.find((w) => alive(w) && w.win === owner) || workspaces.find((w) => alive(w));
      t.push({
        label: state.duck ? 'Générer une adresse Duck ici' : 'Adresse Duck : se connecter…',
        click: () => { if (wsOwner) duckGenerate(wsOwner, wc); },
      });
    }
    else if (p.selectionText) t.push({ role: 'copy' });
    if (p.linkURL) t.push({ label: 'Copier le lien', click: () => clipboard.writeText(p.linkURL) });
    if (t.length) Menu.buildFromTemplate(t).popup();
  });
}

/* Un renderer = un bac à sable : processus sandboxé, session (cookies, localStorage,
   IndexedDB, cache…) propre au compte, aucun accès Node, aucun partage avec les autres. */
const pagePrefs = (id) => ({
  partition: partition(id),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  spellcheck: false,
  devTools: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  navigateOnDragDrop: false,
});

/* ------------------------------------------------------------------ */
/*  Panneaux                                                           */
/* ------------------------------------------------------------------ */
function createView(ws, id, url = HOME) {
  configureSession(id);
  const view = new WebContentsView({ webPreferences: pagePrefs(id) });
  const wc = view.webContents;
  viewWs.set(view, ws);
  // le « propriétaire » des popups est la fenêtre où se trouve la vue À CET INSTANT (elle peut changer)
  harden(wc, () => { const w = viewWs.get(view); return w && alive(w) ? w.win : null; });
  ws.win.contentView.addChildView(view);
  raiseOverlays(ws);                             // le volet reste toujours au-dessus des panneaux

  wc.on('focus', () => {
    const w = viewWs.get(view);
    if (!w) return;
    const i = w.views.indexOf(view);
    touch(view);
    if (i < 0) return;
    const info = infoOf(view);
    if (info.asleep) {                                  // un clic sur un panneau en veille le réveille
      // le chargement de la page de veille déclenche lui-même un évènement « focus » : on l'ignore
      if (Date.now() - (info.sleptAt || 0) < 800) return;
      // …et on ne navigue JAMAIS depuis l'intérieur d'un évènement de focus (plantage natif d'Electron) : on diffère
      setTimeout(() => {
        const w2 = viewWs.get(view);
        const k = w2 ? w2.views.indexOf(view) : -1;
        if (k >= 0 && alive(w2) && wakePane(w2, k)) pushAll();
      }, 60);
      return;
    }
    if (w.focus !== i) { w.focus = i; scheduleSave(); push(w); }
  });

  // raccourcis clavier + « utilisé à l'instant » (pour la veille)
  wc.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown') touch(view);
    const w = viewWs.get(view);
    if (w && shortcut(w, input)) e.preventDefault();
  });

  // Ctrl + molette : zoom de ce panneau (mémorisé par compte)
  wc.on('zoom-changed', (_e, direction) => {
    const w = viewWs.get(view);
    if (!w) return;
    const i = w.views.indexOf(view);
    if (i < 0 || infoOf(view).asleep) return;
    adjustZoom(w, i, direction === 'in' ? ZOOM_STEP : -ZOOM_STEP);
    scheduleSave();
    pushAll();
  });
  wc.on('dom-ready', () => applyZoom(view));      // le zoom du compte est ré-appliqué à chaque chargement

  // crash du renderer : on recharge (avec un garde-fou anti-boucle)
  wc.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return;
    if (tooMany(`crash:${id}`)) return;
    setTimeout(() => { const live = wcOf(view); if (live) live.reload(); }, 800);
  });

  // page figée (grise, sans réponse) : on la remet en route d'elle-même
  wc.on('unresponsive', () => {
    setTimeout(() => {
      const live = wcOf(view);
      if (!live || infoOf(view).asleep) return;
      withTimeout(live.executeJavaScript('1'), 4000).then((r) => { if (r === undefined) revive(view); });
    }, 4000);
  });

  // la page a détruit son propre contenu (window.close() après une connexion, par ex.)
  // sans nous : on ne laisse pas un panneau gris et mort, on le recrée.
  wc.once('destroyed', () => onViewDestroyed(view, id));

  wc.loadURL(url).catch(() => {});
  return view;
}

function onViewDestroyed(view, id) {
  if (closing.has(view)) return;                 // fermeture voulue par l'app
  const ws = viewWs.get(view);
  if (!alive(ws)) return;
  const i = ws.views.indexOf(view);
  if (i < 0) return;
  try { ws.win.contentView.removeChildView(view); } catch { /* ignore */ }
  ws.views[i] = tooMany(`destroyed:${id}`) ? null : createView(ws, ws.slots[i] || id);
  scheduleSave();
  push(ws);
}

function destroyView(view) {
  if (!view) return;
  closing.add(view);
  const ws = viewWs.get(view);
  try {
    if (alive(ws)) ws.win.contentView.removeChildView(view);
  } catch { /* ignore */ }
  viewWs.delete(view);
  const wc = wcOf(view);
  if (wc) { try { wc.close(); } catch { /* ignore */ } }
}

/* Passe une vue d'une fenêtre à l'autre SANS la recharger (même webContents, même session). */
function moveView(view, from, to) {
  if (!view) return;
  try { if (alive(from)) from.win.contentView.removeChildView(view); } catch { /* ignore */ }
  try { if (alive(to)) to.win.contentView.addChildView(view); } catch { /* ignore */ }
  viewWs.set(view, to);
}

/* ------------------------------------------------------------------ */
/*  Volet des comptes (un par fenêtre)                                  */
/*  Vue séparée posée PAR-DESSUS les panneaux : réduit (48 px) ou ouvert */
/*  (260 px) au survol sans jamais décaler les panneaux. Épinglé (clic   */
/*  sur l'icône), il reste ouvert et décale les panneaux.               */
/* ------------------------------------------------------------------ */
function createSidebar(ws) {
  const v = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: false,
    },
  });
  ws.sideView = v;
  try { v.setBackgroundColor(THEME_BG[themeName()].side); } catch { /* ignore */ }
  const sw = v.webContents;
  sw.setWindowOpenHandler(() => ({ action: 'deny' }));
  sw.on('will-navigate', (e) => e.preventDefault());
  sw.on('before-input-event', (e, input) => { if (shortcut(ws, input)) e.preventDefault(); });
  sw.on('context-menu', (_e, p) => {
    if (!p.isEditable) return;
    Menu.buildFromTemplate([
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ]).popup();
  });
  ws.win.contentView.addChildView(v);
  sw.loadFile('sidebar.html').catch(() => {});
}

/* Remet en route une vue qui ne répond plus : rechargement, puis (si besoin) arrêt forcé du processus. */
function revive(view) {
  const wc = wcOf(view);
  if (!wc) return;
  const info = infoOf(view);
  const nowT = Date.now();
  info.revives = (info.revives || []).filter((t) => nowT - t < 30000);
  if (info.revives.length >= 4) return;               // garde-fou anti-boucle
  info.revives.push(nowT);
  const target = info.asleep ? null : ((() => { try { const u = wc.getURL(); return isAppUrl(u) ? u : (info.url || HOME); } catch { return info.url || HOME; } })());
  const reload = () => {
    const live = wcOf(view);
    if (!live) return;
    try { if (target) live.loadURL(target).catch(() => {}); else live.reload(); } catch { /* ignore */ }
  };
  try { wc.stop(); } catch { /* ignore */ }
  reload();
  setTimeout(() => {
    const live = wcOf(view);
    if (!live) return;
    withTimeout(live.executeJavaScript('1'), 3000).then((r) => {
      if (r !== undefined) return;
      try { if (typeof live.forcefullyCrashRenderer === 'function') live.forcefullyCrashRenderer(); } catch { /* ignore */ }
      setTimeout(reload, 600);
    });
  }, 2500);
}

/* Fenêtre ré-affichée (restaurée après une longue réduction, ré-affichée depuis la zone de notification…) :
   on remet tout en place, on réveille le panneau actif et on vérifie que chaque page répond encore. */
function recoverWindow(ws) {
  if (!alive(ws)) return;
  setTimeout(() => {
    if (!alive(ws)) return;
    try { layout(ws); } catch { /* ignore */ }
    raiseOverlays(ws);
    try { paintBackgrounds(); } catch { /* ignore */ }
    const f = ws.focus;
    const fv = ws.views[f];
    if (fv && infoOf(fv).asleep && winFocused(ws)) { /* réveil sur clic : on ne force pas */ }
    ws.views.forEach((v) => {
      const wc = wcOf(v);
      if (!v || !wc) return;
      const info = infoOf(v);
      info.lastUse = Date.now();                       // la durée de réduction ne compte pas comme du temps d'inactivité
      if (info.asleep) return;
      try { if (typeof wc.setVisible === 'function') { const c = ws.lastLayout && ws.lastLayout.cells && ws.lastLayout.cells[ws.views.indexOf(v)]; if (c && c.w > 0) v.setVisible(true); } } catch { /* ignore */ }
      withTimeout(wc.executeJavaScript('1'), 4000).then((r) => { if (r === undefined) revive(v); });
    });
    for (const extra of [ws.sideView, ws.win.webContents]) {
      const wc = extra && (extra.webContents || extra);
      if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) continue;
      withTimeout(wc.executeJavaScript('1'), 4000).then((r) => {
        if (r !== undefined) return;
        try { wc.reload(); } catch { /* ignore */ }
      });
    }
    push(ws);
  }, 150);
}

// ré-ajouter une vue déjà présente la remet au sommet de la pile
function raiseOverlays(ws) {
  if (!alive(ws)) return;
  try {
    if (ws.sideView) ws.win.contentView.addChildView(ws.sideView);
    if (ws.menuView) ws.win.contentView.addChildView(ws.menuView);   // le menu reste au-dessus du volet
    if (ws.settingsView) ws.win.contentView.addChildView(ws.settingsView);   // les paramètres passent au-dessus de TOUT
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/*  Paramètres : fenêtre modale au centre, au-dessus des panneaux et    */
/*  du volet. Sa vue couvre toute la fenêtre (fond assombri) : aucun    */
/*  panneau ne reçoit ni clic, ni molette, ni frappe tant qu'elle est   */
/*  ouverte. Fermeture : ✕, Échap, ou clic à côté.                      */
/* ------------------------------------------------------------------ */
const SETTINGS_TABS = ['appearance', 'memory', 'sleep', 'startup', 'notifications', 'duck', 'shortcuts'];

function cfgPayload(ws) {
  return {
    settings: state.settings,
    theme: themeName(),
    accent: state.settings.accent,
    ram: memguard.info(),
    duck: duckStatus(),
    tab: ws ? ws.settingsTab : 'appearance',
  };
}

function pushCfg(ws) {
  const wc = wcOf(ws && ws.settingsView);
  if (wc) wc.send('cfg', cfgPayload(ws));
}

function openSettings(ws, tab) {
  if (!alive(ws)) return;
  if (SETTINGS_TABS.includes(tab)) ws.settingsTab = tab;
  if (ws.settingsView) {                                   // déjà ouverte : on la remet devant
    raiseOverlays(ws);
    const live = wcOf(ws.settingsView);
    if (live) { try { live.focus(); } catch { /* ignore */ } pushCfg(ws); }
    return;
  }
  closeMenu(ws);
  const v = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: false,
    },
  });
  ws.settingsView = v;
  try { v.setBackgroundColor('#00000000'); } catch { /* ignore */ }      // transparent : le fond assombri est dessiné par la page
  const wc = v.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('before-input-event', (e, input) => {
    if (input && input.type === 'keyDown' && input.key === 'Escape') { e.preventDefault(); closeSettings(ws); }
  });
  ws.win.contentView.addChildView(v);
  try { v.setBounds(settingsBounds(ws)); } catch { /* ignore */ }
  wc.loadFile('settings.html').catch(() => {});
  wc.once('did-finish-load', () => { try { wc.focus(); } catch { /* ignore */ } });
}

function settingsBounds(ws) {
  const [W, H] = ws.win.getContentSize();
  return { x: 0, y: 0, width: W, height: H };
}

function closeSettings(ws) {
  if (!ws || !ws.settingsView) return;
  const v = ws.settingsView;
  ws.settingsView = null;
  closing.add(v);
  try { if (alive(ws)) ws.win.contentView.removeChildView(v); } catch { /* ignore */ }
  const wc = wcOf(v);
  if (wc) { try { wc.close(); } catch { /* ignore */ } }
  // le clavier retourne au panneau actif
  const pane = wcOf(ws.views[ws.focus]);
  if (pane && alive(ws)) { try { pane.focus(); } catch { /* ignore */ } }
}

/* ------------------------------------------------------------------ */
/*  Menu clic droit d'un en-tête : bouton « Déplacer vers » → vues      */
/*  de cette fenêtre, vues des autres fenêtres, nouvelle fenêtre.       */
/*  Vue flottante créée à la demande (0 Mo quand elle est fermée),      */
/*  posée sous le curseur ; le sous-menu s'ouvre à droite, ou à gauche  */
/*  si la place manque.                                                  */
/* ------------------------------------------------------------------ */
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));
const SUB_HEAD_H = 26;     // hauteur d'un intitulé de fenêtre dans le sous-menu

/* Trois sortes de menus, tous rendus par la même petite vue (menu.html) :
     'move'    clic droit sur un en-tête de panneau   → « Déplacer vers » ▸ vues / fenêtres
     'account' clic droit sur un compte du volet      → Créer un groupe / Ajouter à un groupe ▸ / Retirer du groupe
     'group'   clic droit sur un groupe du volet      → Renommer le groupe / Supprimer le groupe */
const findAccount = (id) => state.accounts.find((a) => a.id === id);
const findGroup = (id) => state.groups.find((g) => g.id === id);
const validIndex = (ws, i) => Number.isInteger(i) && i >= 0 && i < ws.slots.length;
const winNumber = (ws) => workspaces.indexOf(ws) + 1;

function menuRows(ws) {
  const menu = ws.menu;
  if (menu.kind === 'account') {
    const a = findAccount(menu.ctx);
    const rows = [
      { id: 'newGroup', label: 'Créer un groupe', icon: 'plus' },
      {
        id: 'addToGroup',
        label: 'Ajouter à un groupe',
        icon: 'layers',
        hasSub: true,
        disabled: state.groups.length === 0,       // grisé tant qu'aucun groupe n'existe
        title: state.groups.length === 0 ? 'Crée d\'abord un groupe' : '',
      },
    ];
    rows.push({ id: 'color', label: 'Couleur', icon: 'palette', hasSub: true });
    if (a && a.group) rows.push({ id: 'removeFromGroup', label: 'Retirer du groupe', icon: 'x' });
    return rows;
  }
  if (menu.kind === 'group') {
    return [
      { id: 'renameGroup', label: 'Renommer le groupe', icon: 'pencil' },
      { id: 'deleteGroup', label: 'Supprimer le groupe', icon: 'trash-2', danger: true,
        title: 'Les comptes du groupe ne sont pas supprimés' },
    ];
  }
  return [{ id: 'move', label: 'Déplacer vers', icon: 'arrow-left-right', hasSub: true }];
}

function paneItems(target, idPrefix, currentIndex) {
  return target.slots.map((id, i) => ({
    id: `${idPrefix}${i}`, n: i + 1, name: id ? accountName(id) : null, current: i === currentIndex,
  }));
}

function menuSubItems(ws) {
  const menu = ws.menu;
  if (menu.kind === 'account') {
    const a = findAccount(menu.ctx);
    if (menu.subRow === 'color') {
      return [
        ...COLORS.map((c) => ({ id: `c:${c.id}`, label: c.name, swatch: c.id, current: !!a && a.color === c.id })),
        { id: 'c:none', label: 'Aucune', swatch: null, current: !!a && !a.color, sep: true },
      ];
    }
    return state.groups.map((g) => ({ id: g.id, label: g.name, current: !!a && a.group === g.id }));
  }
  if (menu.kind !== 'move') return [];

  const others = workspaces.filter((w) => w !== ws && alive(w));
  const items = [];
  if (others.length) items.push({ header: true, label: 'Cette fenêtre' });
  items.push(...paneItems(ws, '', menu.from));
  for (const w of others) {
    items.push({ header: true, label: `Fenêtre ${winNumber(w)}` });
    items.push(...paneItems(w, `w${w.id}:`, -1));
    if (w.slots.length < MAX_PANES && ws.slots[menu.from]) {
      items.push({ id: `w${w.id}:add`, label: 'Ajouter une vue', icon: 'plus', addView: true });
    }
  }
  // sortir ce renderer dans une nouvelle fenêtre (inutile s'il est seul dans la sienne)
  if (ws.slots[menu.from] && ws.slots.length > 1 && workspaces.length < MAX_WINDOWS) {
    items.push({ id: 'new', label: 'Nouvelle fenêtre', icon: 'external-link', sep: true });
  }
  return items;
}

function subHeight(items) {
  const shown = items.slice(0, SUB_MAX);
  return SUB_PAD + shown.reduce((s, it) => s + (it.header ? SUB_HEAD_H : SUB_ITEM_H), 0);
}

function menuBounds(ws) {
  const menu = ws.menu;
  const [W, H] = ws.win.getContentSize();
  const mainH = 8 + menuRows(ws).length * ROW_H;                       // 1 ligne = 44 px
  const subH = menu.sub ? subHeight(menuSubItems(ws)) : 0;
  const width = menu.sub ? MENU_W + SUB_W : MENU_W;
  const height = Math.max(mainH, subH);
  const x = menu.sub && menu.side === 'left' ? menu.ax - SUB_W : menu.ax;
  return {
    x: clamp(x, 0, W - width),
    y: clamp(menu.ay, 0, H - height),
    width,
    height,
  };
}

function menuPayload(ws) {
  const menu = ws.menu;
  const subItems = menuSubItems(ws);
  return {
    theme: themeName(),
    accent: state.settings.accent,
    kind: menu.kind,
    side: menu.side,
    sub: menu.sub,
    subRow: menu.subRow,
    rows: menuRows(ws),
    subItems,
    // (anciens champs du menu « Déplacer vers »)
    from: menu.from,
    items: menu.kind === 'move'
      ? subItems.filter((i) => i.n !== undefined && !i.id.includes(':')).map((i) => ({ n: i.n, name: i.name, current: i.current }))
      : undefined,
  };
}

function pushMenu(ws) {
  if (!ws.menu || !ws.menuView) return;
  try { ws.menuView.setBounds(menuBounds(ws)); } catch { /* ignore */ }
  const wc = wcOf(ws.menuView);
  if (wc) wc.send('menu', menuPayload(ws));
}

/* Le volet est ouvert « par le survol » : pendant qu'un menu de compte / groupe est ouvert
   (il passe au-dessus du volet), le volet ne doit pas se refermer sous lui. */
function cursorInSide(ws) {
  if (!alive(ws) || ws.win.isMinimized() || !ws.win.isVisible()) return false;
  const p = screen.getCursorScreenPoint();
  const b = ws.win.getContentBounds();
  return p.x >= b.x && p.x < b.x + PANEL_W && p.y >= b.y && p.y < b.y + b.height;
}

// keepSide : le volet reste ouvert (saisie d'un nom de groupe qui va suivre)
function closeMenu(ws, { keepSide = false } = {}) {
  if (!ws || (!ws.menuView && !ws.menu)) return;
  const sideMenu = !!ws.menu && ws.menu.kind !== 'move';
  const v = ws.menuView;
  ws.menuView = null;
  ws.menu = null;
  if (v) {
    closing.add(v);
    try { if (alive(ws)) ws.win.contentView.removeChildView(v); } catch { /* ignore */ }
    const wc = wcOf(v);
    if (wc) { try { wc.close(); } catch { /* ignore */ } }
  }
  // le menu fermé, le volet suit de nouveau la souris
  if (sideMenu && !keepSide && ws.hover && alive(ws) && !cursorInSide(ws)) {
    ws.hover = false;
    stopHoverWatch(ws);
    push(ws);
  }
}

function openMenu(ws, kind, ctx, x, y) {
  if (!alive(ws)) return;
  if (kind === 'move' && !validIndex(ws, ctx)) return;
  if (kind === 'account' && !findAccount(ctx)) return;
  if (kind === 'group' && !findGroup(ctx)) return;
  closeMenu(ws);
  const [W] = ws.win.getContentSize();
  const px = Number.isFinite(x) ? x : 0;
  const py = Number.isFinite(y) ? y : 0;
  const ax = clamp(Math.round(px) - 4, 0, W - MENU_W);      // le curseur tombe sur la marge du menu
  const ay = Math.max(0, Math.round(py) - 4);
  ws.menu = {
    kind,
    ctx,
    from: kind === 'move' ? ctx : undefined,
    ax,
    ay,
    sub: false,
    // sous-menu à droite si ça tient dans la fenêtre, sinon à gauche
    side: ax + MENU_W + SUB_W <= W ? 'right' : 'left',
    openedAt: Date.now(),
  };
  const v = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: false,
    },
  });
  ws.menuView = v;
  try { v.setBackgroundColor(THEME_BG[themeName()].menu); } catch { /* ignore */ }
  const wc = v.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  // perte du focus (clic ailleurs, autre fenêtre…) : le menu se ferme
  wc.on('blur', () => {
    if (ws.menuView !== v || !ws.menu) return;
    if (Date.now() - ws.menu.openedAt < 300) { const live = wcOf(v); if (live) live.focus(); return; }
    closeMenu(ws);
  });
  ws.win.contentView.addChildView(v);
  try { v.setBounds(menuBounds(ws)); } catch { /* ignore */ }
  wc.loadFile('menu.html').catch(() => {});
  if (kind !== 'move') {                                   // menu du volet : on le garde ouvert dessous
    ws.hover = true;
    startHoverWatch(ws);
  }
}

/* ------------------------------------------------------------------ */
/*  Déplacements de renderers                                          */
/*  Les vues sont re-parentées telles quelles : aucune page ne se       */
/*  recharge, aucune session n'est touchée.                             */
/* ------------------------------------------------------------------ */

// échange deux vues d'une même fenêtre : le compte de `a` passe en `b` et inversement
function swapPanes(ws, a, b) {
  if (!validIndex(ws, a) || !validIndex(ws, b) || a === b) return;
  [ws.slots[a], ws.slots[b]] = [ws.slots[b], ws.slots[a]];
  [ws.views[a], ws.views[b]] = [ws.views[b], ws.views[a]];
  if (ws.focus === a) ws.focus = b;          // le focus suit le compte déplacé
  else if (ws.focus === b) ws.focus = a;
}

/* Retire la vue i d'une fenêtre. Retourne true si la fenêtre n'a plus aucun panneau
   (une fenêtre garde toujours au moins une case : elle devient alors vide). */
function removeSlot(ws, i) {
  if (ws.slots.length > 1) {
    ws.views.splice(i, 1);
    ws.slots.splice(i, 1);
    if (ws.focus > i) ws.focus -= 1;
    ws.focus = Math.min(Math.max(ws.focus, 0), ws.slots.length - 1);
    return false;
  }
  ws.views[0] = null;
  ws.slots[0] = null;
  ws.focus = 0;
  return true;
}

/* Une fenêtre qu'on vient de vider en déplaçant son dernier renderer se ferme
   (s'il reste d'autres fenêtres) : sinon elle resterait là, vide. */
function closeIfEmpty(ws) {
  if (!alive(ws) || workspaces.length < 2) return;
  if (ws.slots.length === 1 && !ws.slots[0] && !ws.views[0]) ws.win.close();
}

function finishMove(src, dst, focusIndex) {
  if (alive(dst)) {
    try { dst.win.show(); dst.win.focus(); } catch { /* ignore */ }
    const wc = wcOf(dst.views[focusIndex]);
    if (wc) { try { wc.focus(); } catch { /* ignore */ } }
    raiseOverlays(dst);
  }
  closeIfEmpty(src);
}

/* Déplace le renderer `i` de `src` vers `dst` : sur la case `target` (échange avec ce qui s'y trouve,
   ou simple dépôt si elle est vide) ou en AJOUTANT une vue (`target === 'add'`, 4 max). */
function moveToWindow(src, i, dst, target) {
  if (!alive(src) || !alive(dst) || src === dst || !validIndex(src, i)) return false;
  const view = src.views[i];
  const id = src.slots[i];
  if (target === 'add') {
    if (!id || !view || dst.slots.length >= MAX_PANES) return false;
    dst.slots.push(id);
    dst.views.push(view);
    moveView(view, src, dst);
    dst.focus = dst.slots.length - 1;
    removeSlot(src, i);
    finishMove(src, dst, dst.focus);
    return true;
  }
  const j = Number(target);
  if (!validIndex(dst, j)) return false;
  const otherView = dst.views[j];
  const otherId = dst.slots[j];
  dst.slots[j] = id;
  dst.views[j] = view;
  moveView(view, src, dst);
  if (otherId || otherView) {
    src.slots[i] = otherId;                   // l'ancien occupant prend la place laissée libre
    src.views[i] = otherView;
    moveView(otherView, dst, src);
  } else {
    removeSlot(src, i);
  }
  dst.focus = j;
  finishMove(src, dst, j);
  return true;
}

/* Applique une disposition enregistrée à cette fenêtre : mêmes comptes, mêmes cases, mêmes tailles.
   Un compte déjà ouvert (ici ou dans une autre fenêtre) est RÉUTILISÉ tel quel, sans rechargement ;
   les panneaux de cette fenêtre qui n'y figurent pas sont fermés ; les comptes manquants sont ouverts
   (sur leur dernière conversation) tant que la RAM le permet. */
function applyLayout(ws, layoutId) {
  const L = state.layouts.find((l) => l.id === layoutId);
  if (!L || !alive(ws)) return false;
  const target = L.slots.map((id) => (id && findAccount(id) ? id : null));
  const keep = new Map();                                   // compte → { view, from }
  for (const id of target) {
    if (!id) continue;
    const occ = occupant(id);
    if (occ && occ.ws.views[occ.pane]) keep.set(id, { view: occ.ws.views[occ.pane], from: occ.ws });
  }
  const kept = new Set([...keep.values()].map((k) => k.view));
  ws.views.forEach((v) => { if (v && !kept.has(v)) destroyView(v); });      // panneaux de cette fenêtre hors disposition
  const touched = new Set();
  for (const k of keep.values()) {
    if (k.from === ws) continue;
    const idx = k.from.views.indexOf(k.view);
    if (idx >= 0) removeSlot(k.from, idx);
    moveView(k.view, k.from, ws);
    touched.add(k.from);
  }
  ws.slots = [...target];
  ws.views = target.map((id) => (id && keep.has(id) ? keep.get(id).view : null));
  target.forEach((id, i) => {
    if (!id || ws.views[i]) return;
    if (!memoryAllows('un nouveau renderer', ws)) { ws.slots[i] = null; return; }
    ws.views[i] = createRestoredView(ws, id);
  });
  ws.ratios = { col: [...L.ratios.col], row: L.ratios.row };
  ws.focus = Math.min(Math.max(L.focus, 0), ws.slots.length - 1);
  ws.focusMode = false;
  ws.drag = null;
  raiseOverlays(ws);
  touched.forEach((t) => closeIfEmpty(t));
  const wc = wcOf(ws.views[ws.focus]);
  if (wc) { try { wc.focus(); } catch { /* ignore */ } }
  return true;
}

/* Sort le renderer `i` dans une toute nouvelle fenêtre (avec son volet, ses 4 cases possibles…). */
function detachToNewWindow(ws, i) {
  if (!alive(ws) || !validIndex(ws, i) || workspaces.length >= MAX_WINDOWS) return null;
  const view = ws.views[i];
  const id = ws.slots[i];
  if (!id || !view || ws.slots.length < 2) return null;
  const dst = createWorkspace(emptySnap(), ws);
  if (!dst) return null;                       // refusé faute de RAM : rien n'a bougé
  dst.slots[0] = id;
  dst.views[0] = view;
  moveView(view, ws, dst);
  removeSlot(ws, i);
  finishMove(ws, dst, 0);
  return dst;
}

/* ------------------------------------------------------------------ */
/*  Zoom, veille, surveillance des réponses, notifications, raccourcis  */
/* ------------------------------------------------------------------ */
function applyZoom(view) {
  const wc = wcOf(view);
  const w = viewWs.get(view);
  if (!wc || !w) return;
  const i = w.views.indexOf(view);
  const a = findAccount(w.slots[i]);
  try { wc.setZoomLevel(a && !infoOf(view).asleep ? a.zoom || 0 : 0); } catch { /* ignore */ }
}

/* delta : +0.5 / −0.5, ou 'reset' */
function adjustZoom(ws, i, delta) {
  const a = findAccount(ws.slots[i]);
  if (!a) return;
  a.zoom = delta === 'reset' ? 0 : Math.round(clampZoom((a.zoom || 0) + Number(delta)) * 2) / 2;
  applyZoom(ws.views[i]);
}

/* ------------------------------------------------------------------ */
/*  Restauration de session : dernière conversation, défilement, brouillon */
/* ------------------------------------------------------------------ */
const CAPTURE_MS = Number(process.env.CM_CAPTURE_MS) || 15000;

const withTimeout = (p, ms) => new Promise((resolve) => {
  const t = setTimeout(() => resolve(undefined), ms);
  Promise.resolve(p).then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(undefined); });
});
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/* Code injecté dans la page claude.ai (à ajuster si l'interface change) : zone qui défile (la plus grande) et zone de saisie. */
const FINDERS_JS = `
  const pickScroller = () => {
    let best = null, area = 0;
    const consider = (el) => {
      if (!el || el.scrollHeight - el.clientHeight < 40 || el.clientHeight < 120) return;
      const a = el.clientWidth * el.clientHeight;
      if (a > area) { best = el; area = a; }
    };
    consider(document.scrollingElement);
    for (const el of document.body ? document.body.querySelectorAll('div, main, section') : []) {
      if (el.scrollHeight - el.clientHeight < 40 || el.clientHeight < 120) continue;
      const oy = getComputedStyle(el).overflowY;
      if (oy === 'auto' || oy === 'scroll') consider(el);
    }
    return best;
  };
  const pickEditor = () => document.querySelector('div[contenteditable="true"][role="textbox"], div.ProseMirror[contenteditable="true"], div[contenteditable="true"], textarea');
  const editorText = (ed) => String(ed ? (ed.tagName === 'TEXTAREA' ? ed.value : ed.innerText) || '' : '');
  const typeInto = (ed, text, replaceAll) => {
    ed.focus();
    if (ed.tagName === 'TEXTAREA') {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      set.call(ed, text);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (replaceAll) document.execCommand('selectAll');
    text.split('\\n').forEach((line, i) => { if (i) document.execCommand('insertLineBreak'); if (line) document.execCommand('insertText', false, line); });
  };
`;
const SNAP_JS = `(() => { try { ${FINDERS_JS}
  const sc = pickScroller();
  return { fromBottom: sc ? Math.max(0, Math.round(sc.scrollHeight - sc.clientHeight - sc.scrollTop)) : 0, draft: editorText(pickEditor()).trim().slice(0, 20000) };
} catch (e) { return null; } })()`;
const restoreJs = (last) => `(async () => { try { ${FINDERS_JS}
  const FB = ${Math.max(0, Number(last.fromBottom) || 0)};
  const DR = ${JSON.stringify(String(last.draft || ''))};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (FB > 8) { for (let k = 0; k < 20; k++) { const sc = pickScroller(); if (sc) { sc.scrollTop = Math.max(0, sc.scrollHeight - sc.clientHeight - FB); break; } await wait(400); } }
  if (DR) { await wait(600); const ed = pickEditor(); if (ed && !editorText(ed).trim()) typeInto(ed, DR, false); }
  return true;
} catch (e) { return false; } })()`;

// pages qui ne valent pas la peine d'être restaurées
const restorableUrl = (u) => {
  const p = parseUrl(u);
  return !!p && isAppUrl(u) && !/^\/(login|logout|oauth|magic-link|onboarding|verify)/.test(p.pathname);
};

async function captureSession(view, { force = false } = {}) {
  if (!state.settings.restoreSession) return false;
  const ws = viewWs.get(view);
  const wc = wcOf(view);
  if (!ws || !wc) return false;
  const a = findAccount(ws.slots[ws.views.indexOf(view)]);
  const info = infoOf(view);
  if (!a || (info.asleep && !force) || Date.now() < (info.restoreUntil || 0)) return false;   // pas pendant la restauration
  let url = '';
  try { url = wc.getURL(); } catch { /* ignore */ }
  if (!restorableUrl(url)) return false;
  const r = await withTimeout(wc.executeJavaScript(SNAP_JS), 800);
  const snap = r && typeof r === 'object' ? r : {};
  const next = sanitizeLast({ url, fromBottom: snap.fromBottom, draft: snap.draft });
  if (!next || JSON.stringify(next) === JSON.stringify(a.last)) return false;
  a.last = next;
  scheduleSave();
  return true;
}

function captureAll() {
  if (quitting || !state.settings.restoreSession) return;
  for (const ws of workspaces) {
    if (!alive(ws)) continue;
    for (const v of ws.views) if (v && !infoOf(v).asleep) captureSession(v).catch(() => {});
  }
}

// une fois la page chargée : remet le défilement et le brouillon (seulement si la zone de saisie est vide)
function armRestore(view, last) {
  const wc = wcOf(view);
  if (!state.settings.restoreSession || !wc || !last || (!last.fromBottom && !last.draft)) return;
  infoOf(view).restoreUntil = Date.now() + 14000;
  const sameSpot = (u) => { const x = parseUrl(u); const y = parseUrl(last.url); return !!x && !!y && x.origin === y.origin && x.pathname === y.pathname; };
  wc.once('did-finish-load', () => {
    setTimeout(() => {
      const live = wcOf(view);
      if (!live) return;
      let u = '';
      try { u = live.getURL(); } catch { /* ignore */ }
      if (sameSpot(u)) Promise.resolve(live.executeJavaScript(restoreJs(last))).catch(() => {});
    }, 900);
  });
}

// vue d'un compte au lancement : sa dernière conversation, pas l'accueil
function createRestoredView(ws, id) {
  const a = findAccount(id);
  const last = state.settings.restoreSession && a && a.last && restorableUrl(a.last.url) ? a.last : null;
  const v = createView(ws, id, last ? last.url : HOME);
  if (last) armRestore(v, last);
  return v;
}

/* ------------------------------------------------------------------ */
/*  Envoi d'un même message à plusieurs panneaux                        */
/* ------------------------------------------------------------------ */
const sendJs = (text, replace) => `(async () => { try { ${FINDERS_JS}
  const TEXT = ${JSON.stringify(text)};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ed = pickEditor();
  if (!ed) return 'noeditor';
  const had = editorText(ed).trim();
  if (had && !${replace ? 'true' : 'false'}) return 'draft';
  typeInto(ed, TEXT, !!had);
  const sel = 'button[aria-label="Send message"], button[aria-label="Send Message"], button[aria-label="Envoyer le message"], button[aria-label="Envoyer un message"], button[data-testid="send-button"]';
  for (let k = 0; k < 15; k++) {
    await wait(120);
    const b = document.querySelector(sel);
    if (b && !b.disabled && b.getAttribute('aria-disabled') !== 'true') { b.click(); return 'sent'; }
  }
  return 'nobutton';
} catch (e) { return 'error'; } })()`;

function waitLoaded(view, ms) {
  return new Promise((resolve) => {
    const wc = wcOf(view);
    if (!wc) { resolve(false); return; }
    const on = () => { clearTimeout(t); resolve(true); };
    const t = setTimeout(() => { try { wc.removeListener('did-finish-load', on); } catch { /* ignore */ } resolve(false); }, ms);
    wc.once('did-finish-load', on);
  });
}

async function sendToPane(ws, view, text, replace) {
  let wc = wcOf(view);
  if (!wc) return 'closed';
  if (infoOf(view).asleep) {                          // panneau en veille : on le réveille, on attend la page, puis on envoie
    const i = ws.views.indexOf(view);
    if (i < 0 || !wakePane(ws, i)) return 'closed';
    const loaded = waitLoaded(view, 20000);
    pushAll();
    await loaded;
    await delay(2000);
    wc = wcOf(view);
    if (!wc) return 'closed';
  }
  let url = '';
  try { url = wc.getURL(); } catch { /* ignore */ }
  if (!isAppUrl(url)) return 'page';
  const r = await withTimeout(wc.executeJavaScript(sendJs(text, replace)), 8000);
  touch(view);
  return typeof r === 'string' ? r : 'error';
}

async function castSend(ws, text, replace) {
  const cast = ws.cast;
  if (!cast || cast.busy) return;
  const msg = String(text || '').replace(/\r\n/g, '\n').slice(0, 20000);
  if (!msg.trim()) return;
  const jobs = ws.slots.map((id, i) => ({ id, v: ws.views[i] })).filter((j) => j.id && j.v && !cast.off.has(j.id));
  if (!jobs.length) return;
  cast.busy = true;
  cast.status = {};
  jobs.forEach((j) => { cast.status[j.id] = 'wait'; });
  push(ws);
  await Promise.all(jobs.map(async (j) => {
    let r = 'error';
    try { r = await sendToPane(ws, j.v, msg, !!replace); } catch { /* ignore */ }
    cast.status[j.id] = r;
    if (alive(ws)) push(ws);
  }));
  cast.busy = false;
  if (alive(ws)) push(ws);
  setTimeout(() => { if (alive(ws) && ws.cast === cast && !cast.busy) { cast.status = {}; push(ws); } }, 10000).unref();
}

/* ------------------------------------------------------------------ */
/*  Recherche dans les conversations de TOUS les comptes                */
/*  (titres, via les pages Claude du compte — sa session fait foi)      */
/* ------------------------------------------------------------------ */
const CONV_TTL = 120000;
const convCache = new Map();                        // compte → { at, items }
const ID_RE = /^[0-9a-zA-Z-]{8,64}$/;
const normText = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// GET JSON sur claude.ai avec la session du compte : depuis sa page ouverte si possible, sinon via sa session
async function accountJson(accId, pathname) {
  const where = occupant(accId);
  const view = where && where.ws.views[where.pane];
  const wc = wcOf(view);
  let u = '';
  if (wc) { try { u = wc.getURL(); } catch { /* ignore */ } }
  if (wc && !infoOf(view).asleep && isAppUrl(u)) {
    const r = await withTimeout(wc.executeJavaScript(`fetch(${JSON.stringify(pathname)}, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)`), 8000);
    if (r !== undefined && r !== null) return r;
  }
  const ses = session.fromPartition(partition(accId));
  if (typeof ses.fetch !== 'function') return null;
  const r = await withTimeout((async () => {
    const res = await ses.fetch(HOME.replace(/\/$/, '') + pathname, { credentials: 'include' });
    return res.ok ? res.json() : null;
  })(), 8000);
  return r === undefined ? null : r;
}

const asList = (x) => (Array.isArray(x) ? x : x && Array.isArray(x.data) ? x.data : null);

async function listConversations(accId) {
  const hit = convCache.get(accId);
  if (hit && Date.now() - hit.at < CONV_TTL) return hit.items;
  const orgs = asList(await accountJson(accId, '/api/organizations'));
  if (!orgs) return null;                                       // non connecté, ou page inaccessible
  const items = [];
  for (const o of orgs.slice(0, 3)) {
    const oid = o && typeof o.uuid === 'string' && ID_RE.test(o.uuid) ? o.uuid : null;
    if (!oid) continue;
    const convs = asList(await accountJson(accId, `/api/organizations/${oid}/chat_conversations`)) || [];
    for (const c of convs) {
      if (!c || typeof c.uuid !== 'string' || !ID_RE.test(c.uuid)) continue;
      items.push({ id: c.uuid, title: String(c.name || '').trim() || 'Sans titre', updated: Date.parse(c.updated_at || c.created_at || '') || 0 });
    }
  }
  convCache.set(accId, { at: Date.now(), items });
  return items;
}

async function searchConversations(query) {
  const q = normText(String(query || '').trim()).slice(0, 80);
  if (q.length < 2) return { results: [], failed: [], searched: 0 };
  const accs = [...state.accounts];
  const results = [];
  const failed = [];
  let next = 0;
  const worker = async () => {
    while (next < accs.length) {
      const a = accs[next++];
      let items = null;
      try { items = await listConversations(a.id); } catch { /* ignore */ }
      if (!items) { failed.push(a.name); continue; }
      for (const it of items) {
        if (normText(it.title).includes(q)) results.push({ acc: a.id, accName: a.name, color: a.color || null, id: it.id, title: it.title, updated: it.updated });
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  results.sort((x, y) => y.updated - x.updated);
  return { results: results.slice(0, 40), failed, searched: accs.length - failed.length };
}

// ouvre une conversation : dans le panneau où le compte est déjà affiché, sinon dans le panneau actif
function openConversation(ws, accId, convId) {
  if (!findAccount(accId) || !ID_RE.test(String(convId))) return;
  const url = `https://claude.ai/chat/${convId}`;
  const where = occupant(accId);
  if (!where) { assign(ws, accId, url); return; }
  if (where.ws !== ws) focusWindow(where.ws);
  where.ws.focus = where.pane;
  const v = where.ws.views[where.pane];
  const info = infoOf(v);
  if (info.asleep) {
    info.url = url;
    wakePane(where.ws, where.pane);
  } else {
    setImmediate(() => { const wc = wcOf(v); if (wc) wc.loadURL(url).catch(() => {}); });
  }
  const wc = wcOf(v);
  if (wc) { try { wc.focus(); } catch { /* ignore */ } }
}

/* Met un panneau en veille : la page est déchargée (la RAM revient), le compte, sa session et sa place restent.
   Il se réveille d'un clic dessus. */
function sleepPane(ws, i) {
  const v = ws.views[i];
  const wc = wcOf(v);
  if (!v || !wc) return false;
  const info = infoOf(v);
  if (info.asleep) return false;
  let url = '';
  try { url = wc.getURL(); } catch { /* ignore */ }
  info.url = isAppUrl(url) ? url : HOME;       // on revient sur la même conversation
  info.asleep = true;
  info.busy = false;
  info.sleptAt = Date.now();
  // navigation différée : jamais depuis un évènement de clavier / de focus / d'IPC (plantage natif possible)
  setImmediate(() => {
    if (!wcOf(v) || !infoOf(v).asleep) return;
    // on note le défilement et le brouillon avant de décharger la page : ils reviennent au réveil
    captureSession(v, { force: true }).catch(() => {}).then(() => {
      const live = wcOf(v);
      if (live && infoOf(v).asleep) { try { live.loadFile('sleep.html').catch(() => {}); } catch { /* ignore */ } }
    });
  });
  return true;
}

function wakePane(ws, i) {
  const v = ws.views[i];
  const wc = wcOf(v);
  if (!v || !wc) return false;
  const info = infoOf(v);
  if (!info.asleep) return false;
  info.asleep = false;
  info.lastUse = Date.now();
  const target = info.url || HOME;
  const acc = findAccount(ws.slots[i]);
  const last = state.settings.restoreSession && acc && acc.last && acc.last.url === target ? acc.last : null;
  setImmediate(() => {
    const live = wcOf(v);
    if (live && !infoOf(v).asleep) {
      try { live.loadURL(target).catch(() => {}); } catch { /* ignore */ }
      if (last) armRestore(v, last);
    }
  });
  return true;
}

const liveNotifs = new Set();      // références gardées tant que la notification est visible (sinon ramassée par le GC)

function notifyDone(ws, view) {
  if (!state.settings.notifyDone || !alive(ws)) return;
  const i = ws.views.indexOf(view);
  if (i < 0) return;
  // on ne dérange pas si l'utilisateur regarde déjà ce panneau
  const watching = winFocused(ws) && ws.focus === i && !(typeof ws.win.isMinimized === 'function' && ws.win.isMinimized());
  if (watching) return;
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: `Claude${TITLE_SEP}${accountName(ws.slots[i])}`,
      body: 'Réponse terminée',
      silent: false,
      ...(iconOpt.icon ? { icon: iconOpt.icon } : {}),
    });
    liveNotifs.add(n);
    n.on('click', () => {
      const w = viewWs.get(view);
      if (!alive(w)) return;
      focusWindow(w);
      const k = w.views.indexOf(view);
      if (k >= 0) { w.focus = k; const wc = wcOf(view); if (wc) wc.focus(); }
      pushAll();
    });
    n.on('close', () => liveNotifs.delete(n));
    n.show();
    if (!winFocused(ws) && typeof ws.win.flashFrame === 'function') ws.win.flashFrame(true);   // la barre des tâches clignote
  } catch { /* ignore */ }
}

function onBusy(view, busy) {
  const info = infoOf(view);
  const ws = viewWs.get(view);
  if (!ws || busy === info.busy) return;
  info.busy = busy;
  if (busy) {
    info.busySince = Date.now();
  } else if (Date.now() - info.busySince >= BUSY_MIN_MS) {
    notifyDone(ws, view);
  }
  push(ws);                                    // le point de l'en-tête pulse / s'arrête
}

/* Mise en veille d'un panneau inutilisé. Appelée juste après une mesure fraîche « Claude répond ? » :
   jamais pendant une réponse, un son, un chargement, ni sur le panneau actif d'une fenêtre active. */
function maybeSleep(view) {
  const ws = viewWs.get(view);
  const wc = wcOf(view);
  const idleMs = state.settings.sleepMinutes * SLEEP_UNIT_MS;
  if (!ws || !alive(ws) || !wc || idleMs <= 0) return;
  const info = infoOf(view);
  if (info.asleep || info.busy || (info.calm || 0) < 2) return;      // 2 mesures calmes d'affilée
  const i = ws.views.indexOf(view);
  if (i < 0) return;
  const acc = findAccount(ws.slots[i]);
  if (acc && acc.pinned) return;                  // panneau épinglé : jamais mis en veille tout seul
  // fenêtre réduite / cachée : on ne navigue JAMAIS dans des vues invisibles (au retour : page grise figée)
  if ((typeof ws.win.isMinimized === 'function' && ws.win.isMinimized()) || (typeof ws.win.isVisible === 'function' && !ws.win.isVisible())) return;
  const inUse = (typeof wc.isCurrentlyAudible === 'function' && wc.isCurrentlyAudible())
    || i === ws.focus                                   // le panneau actif ne part jamais en veille tout seul
    || (winFocused(ws) && i === ws.focus)
    || (typeof wc.isLoading === 'function' && wc.isLoading());
  if (!inUse && Date.now() - info.lastUse > idleMs && sleepPane(ws, i)) pushAll();
}

function pollBusy(view) {
  const info = infoOf(view);
  const wc = wcOf(view);
  if (info.polling || !wc || info.asleep) return;
  let url = '';
  try { url = wc.getURL(); } catch { /* ignore */ }
  if (!isAppUrl(url) && url) { info.polledAt = Date.now(); info.calm = (info.calm || 0) + 1; if (info.busy) onBusy(view, false); maybeSleep(view); return; }   // pages de connexion : rien à surveiller
  info.polling = true;
  Promise.resolve(wc.executeJavaScript(BUSY_JS))
    .then((b) => { info.polledAt = Date.now(); info.calm = b ? 0 : (info.calm || 0) + 1; onBusy(view, !!b); maybeSleep(view); })
    .catch(() => {})
    .finally(() => { info.polling = false; });
}

/* Surveillance périodique : survol (= utilisé), réponses en cours, mise en veille. */
function tick() {
  if (quitting) return;
  const now = Date.now();
  const cur = screen.getCursorScreenPoint();
  for (const ws of [...workspaces]) {
    if (!alive(ws)) continue;
    const focused = winFocused(ws);
    let cb = null;
    try { cb = ws.win.getContentBounds(); } catch { /* ignore */ }
    ws.views.forEach((v, i) => {
      const wc = wcOf(v);
      if (!v || !wc) return;
      const info = infoOf(v);
      const c = ws.lastLayout && ws.lastLayout.cells && ws.lastLayout.cells[i];
      if (focused && cb && c && cur.x >= cb.x + c.x && cur.x < cb.x + c.x + c.w && cur.y >= cb.y + c.y && cur.y < cb.y + c.y + c.h) info.lastUse = now;
      if (info.asleep) return;
      pollBusy(v);                          // la décision de veille est prise juste APRÈS cette mesure (maybeSleep)
    });
  }
}

/* Raccourcis (Ctrl, ou Cmd sous macOS). Volontairement Ctrl+Maj+K / Ctrl+Maj+B pour ne pas voler
   Ctrl+K (recherche) à claude.ai. Retourne true si la touche a été utilisée. */
function shortcut(ws, input) {
  if (!alive(ws) || !input || input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return false;
  const key = String(input.key || '').toLowerCase();
  const code = String(input.code || '');
  const shift = !!input.shift;
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  const d = digit ? Number(digit[1]) : /^[0-9]$/.test(key) ? Number(key) : -1;
  let used = true;
  if (!shift && d >= 1 && d <= 4) {
    if (d > ws.slots.length) return false;
    actions.focusPane(ws, d - 1);
  } else if (key === 'tab') {
    const n = ws.slots.length;
    actions.focusPane(ws, (ws.focus + (shift ? n - 1 : 1)) % n);
  } else if (!shift && key === 'n') {
    actions.newWindow(ws);
  } else if (!shift && (key === ',' || code === 'Comma')) {
    openSettings(ws);
  } else if (shift && (key === 'k' || key === 'f')) {
    searchAccounts(ws);                              // comptes ET conversations de tous les comptes
  } else if (shift && key === 'enter') {
    actions.toggleFocusMode(ws);
  } else if (shift && key === 'p') {
    actions.togglePin(ws, ws.focus);
  } else if (shift && key === 'd') {
    duckGenerate(ws, null);                          // nouvelle adresse Duck, copiée dans le presse-papiers
  } else if (shift && key === 'e') {
    actions.castToggle(ws);
  } else if (shift && d >= 1 && d <= 9) {          // Ctrl+Maj+1…9 : disposition n° d
    const L = state.layouts[d - 1];
    if (!L) return false;
    applyLayout(ws, L.id);
  } else if (shift && key === 'b') {
    actions.togglePanel(ws);
  } else if (shift && key === 'm') {
    if (!sleepPane(ws, ws.focus)) wakePane(ws, ws.focus);
  } else if (key === '+' || key === '=' || code === 'NumpadAdd') {
    adjustZoom(ws, ws.focus, ZOOM_STEP);
  } else if (key === '-' || code === 'NumpadSubtract') {
    adjustZoom(ws, ws.focus, -ZOOM_STEP);
  } else if (!shift && d === 0) {
    adjustZoom(ws, ws.focus, 'reset');
  } else {
    used = false;
  }
  if (used) {
    if (ws.menu) closeMenu(ws);
    scheduleSave();
    pushAll();
  }
  return used;
}

// Ctrl+Maj+K : ouvre le volet et place le curseur dans la recherche de compte
function searchAccounts(ws) {
  ws.hover = true;
  ws.sideLock = true;
  startHoverWatch(ws);
  push(ws);                                    // le volet s'agrandit d'abord…
  sideCmd(ws, { type: 'search' });             // …puis reçoit l'ordre de mettre le focus
}

function stopHoverWatch(ws) {
  if (ws.hoverTimer) { clearInterval(ws.hoverTimer); ws.hoverTimer = null; }
}

// Filet de sécurité : si la page du volet rate l'évènement « souris sortie »,
// on referme quand le curseur n'est plus au-dessus du volet.
function startHoverWatch(ws) {
  if (ws.hoverTimer) return;
  ws.hoverTimer = setInterval(() => {
    if (!alive(ws) || !ws.hover) { stopHoverWatch(ws); return; }
    if (ws.sideLock) return;                        // saisie en cours : on laisse ouvert
    if (ws.menu && ws.menu.kind !== 'move') return;    // menu de compte / groupe ouvert : on laisse ouvert
    if (!cursorInSide(ws)) { ws.hover = false; stopHoverWatch(ws); push(ws); }
  }, 120);
}

/* Taille d'un côté d'un séparateur (px), bornée : chaque panneau garde au moins `min` px.
   C'est ce qui fixe aussi la taille maximale d'un panneau (espace utile − min de l'autre).
   Si la fenêtre est trop petite pour respecter `min`, on retombe sur un partage 50/50. */
function splitPx(ratio, usable, min) {
  if (usable <= 0) return 0;
  const lo = Math.min(min, Math.floor(usable / 2));
  return clamp(Math.round(ratio * usable), lo, usable - lo);
}
const ratioOf = (px, usable, min) => (usable > 0 ? splitPx(px / usable, usable, min) / usable : 0.5);

/* Disposition : 1 panneau = plein ; 2 = côte à côte ; 3 = 2 en haut + 1 en bas ; 4 = grille 2×2.
   Retourne les cellules et les séparateurs (v0 / v1 = verticaux haut / bas, h = horizontal). */
function computeLayout(n, b, ratios) {
  if (n <= 1) return { cells: [b], dividers: [] };
  const { col, row } = ratios;
  const uw = b.w - GAP;
  const w0 = splitPx(col[0], uw, MIN_W);
  const w1 = splitPx(col[1], uw, MIN_W);
  const rw0 = Math.max(0, b.w - w0 - GAP);
  const dividers = [];

  if (n === 2) {
    dividers.push({ id: 'v0', axis: 'v', x: b.x + w0, y: b.y, w: GAP, h: b.h });
    return {
      cells: [{ x: b.x, y: b.y, w: w0, h: b.h }, { x: b.x + w0 + GAP, y: b.y, w: rw0, h: b.h }],
      dividers,
    };
  }

  const hh = splitPx(row, b.h - GAP, MIN_H);
  const by = b.y + hh + GAP;
  const bh = Math.max(0, b.h - hh - GAP);
  const cells = [
    { x: b.x, y: b.y, w: w0, h: hh },
    { x: b.x + w0 + GAP, y: b.y, w: rw0, h: hh },
  ];
  dividers.push({ id: 'v0', axis: 'v', x: b.x + w0, y: b.y, w: GAP, h: hh });

  if (n === 3) {
    cells.push({ x: b.x, y: by, w: b.w, h: bh });
  } else {
    cells.push({ x: b.x, y: by, w: w1, h: bh });
    cells.push({ x: b.x + w1 + GAP, y: by, w: Math.max(0, b.w - w1 - GAP), h: bh });
    dividers.push({ id: 'v1', axis: 'v', x: b.x + w1, y: by, w: GAP, h: bh });
  }
  dividers.push({ id: 'h', axis: 'h', x: b.x, y: b.y + hh, w: b.w, h: GAP });
  return { cells, dividers };
}

// haut et bas alignés (même séparateur vertical) : on les déplace ensemble
function colsAligned(ws) {
  const c = ws.lastLayout && ws.lastLayout.cells;
  return !!c && c.length === 4 && Math.abs(c[0].w - c[2].w) <= 2;
}

/* Déplacement d'un séparateur à la position (x, y) de la fenêtre. */
function setSplit(ws, id, x, y) {
  const a = ws.lastArea;
  if (!a || !Number.isFinite(x) || !Number.isFinite(y)) return;
  if (id === 'h') {
    ws.ratios.row = ratioOf(y - a.y - GAP / 2, a.h - GAP, MIN_H);
  } else if (id === 'v0' || id === 'v1') {
    const r = ratioOf(x - a.x - GAP / 2, a.w - GAP, MIN_W);
    if (ws.drag && ws.drag.both) ws.ratios.col = [r, r];
    else ws.ratios.col[id === 'v1' ? 1 : 0] = r;
  }
}

const visState = new WeakMap();      // vue → visible ? (évite des appels inutiles)

function layout(ws) {
  const [W, H] = ws.win.getContentSize();
  const pinned = ws.panelOpen;
  const barW = pinned ? PANEL_W : BAR_W;               // origine des panneaux
  const sideW = pinned || ws.hover ? PANEL_W : BAR_W;  // largeur réelle du volet (survol : par-dessus les panneaux)
  const area = { x: barW, y: 0, w: Math.max(0, W - barW), h: Math.max(0, H - (ws.cast ? CAST_H : 0)) };
  if (ws.slots.length < 2) ws.focusMode = false;
  const solo = !!ws.focusMode;                          // mode focus : le panneau actif prend toute la place
  const out = solo
    ? { cells: ws.slots.map((_, i) => (i === ws.focus ? { ...area } : { x: 0, y: 0, w: 0, h: 0 })), dividers: [] }
    : computeLayout(ws.slots.length, area, ws.ratios);
  const cells = out.cells;
  ws.lastArea = area;
  ws.lastLayout = out;
  cells.forEach((c, i) => {
    const v = ws.views[i];
    if (v) {
      const show = !(solo && i !== ws.focus);
      if (visState.get(v) !== show) {
        try { if (typeof v.setVisible === 'function') v.setVisible(show); } catch { /* ignore */ }
        visState.set(v, show);
      }
      try {
        v.setBounds({
          x: c.x, y: c.y + HEAD_H, width: Math.max(0, c.w), height: Math.max(0, c.h - HEAD_H),
        });
      } catch { /* ignore */ }
    }
  });
  if (ws.settingsView) {
    try { ws.settingsView.setBounds({ x: 0, y: 0, width: W, height: H }); } catch { /* ignore */ }
  }
  if (ws.sideView) {
    try { ws.sideView.setBounds({ x: 0, y: 0, width: sideW, height: H }); } catch { /* ignore */ }
  }
  return { barW, sideW, cells, dividers: out.dividers };
}

/* Comptes affichés dans les AUTRES fenêtres : { id, win (n° de fenêtre), pane (n° de vue) } */
function elsewhereOf(ws) {
  const out = [];
  workspaces.forEach((w, wi) => {
    if (w === ws || !alive(w)) return;
    w.slots.forEach((id, pi) => { if (id) out.push({ id, win: wi + 1, pane: pi + 1 }); });
  });
  return out;
}

function payload(ws) {
  const { barW, sideW, cells, dividers } = layout(ws);
  const elsewhere = elsewhereOf(ws);
  return {
    accounts: state.accounts,
    groups: state.groups,
    slots: ws.slots,
    focus: ws.focus,
    panelOpen: ws.panelOpen,
    pinned: ws.panelOpen,                    // volet épinglé ouvert
    hover: ws.hover,                         // ouvert par le survol
    sideLock: ws.sideLock,
    expanded: ws.panelOpen || ws.hover,      // le volet est affiché en grand
    max: MAX_PANES,
    headH: HEAD_H,
    barW,
    sideW,
    cells,
    dividers,                                // séparateurs glissables entre les panneaux
    minW: MIN_W,
    minH: MIN_H,
    winIndex: winNumber(ws),                 // n° de cette fenêtre
    winCount: workspaces.length,
    elsewhere,                               // comptes ouverts dans d'autres fenêtres
    solo: elsewhere.map((e) => e.id),
    settings: state.settings,
    asleep: ws.views.map((v) => !!v && !!(viewInfo.get(v) || {}).asleep),   // panneaux en veille
    busy: ws.views.map((v) => !!v && !!(viewInfo.get(v) || {}).busy),       // Claude est en train de répondre
    zooms: ws.slots.map((id) => (findAccount(id) || {}).zoom || 0),         // niveau de zoom de chaque panneau
    pins: ws.slots.map((id) => !!(findAccount(id) || {}).pinned),           // panneaux épinglés (jamais en veille)
    focusMode: !!ws.focusMode && ws.slots.length > 1,                       // un seul panneau affiché en grand
    theme: themeName(),                                                     // thème effectif : 'dark' | 'light'
    layouts: state.layouts.map((l) => ({
      id: l.id, name: l.name, panes: l.slots.length,
      accounts: l.slots.map((id) => (id ? accountName(id) : null)),
    })),
    cast: ws.cast ? {                                                       // barre « envoyer à plusieurs panneaux »
      h: CAST_H,
      busy: !!ws.cast.busy,
      targets: ws.slots.map((id) => !!id && !ws.cast.off.has(id)),
      status: ws.slots.map((id) => (id && ws.cast.status[id]) || ''),
    } : null,
  };
}

/* Titre de chaque fenêtre : « Claude — <compte du panneau actif> ». */
function updateTitles() {
  for (const ws of workspaces) {
    if (!alive(ws)) continue;
    const t = windowTitle(ws.slots[ws.focus]);
    if (ws.win.getTitle() !== t) ws.win.setTitle(t);
  }
}

function push(ws) {
  if (!alive(ws)) return;
  updateTitles();
  const p = payload(ws);                     // (met aussi les bornes du volet et des panneaux à jour)
  ws.win.webContents.send('state', p);
  const sw = wcOf(ws.sideView);
  if (sw) sw.send('state', p);
  pushCfg(ws);
}

// les comptes / groupes / badges sont partagés : toutes les fenêtres se mettent à jour
function pushAll() {
  for (const ws of [...workspaces]) push(ws);
}

/* Où un compte est-il affiché ? Un compte ne vit que dans UN renderer à la fois,
   dans toute l'app (n'importe quelle fenêtre) : il n'est jamais connecté deux fois. */
function occupant(id) {
  for (const ws of workspaces) {
    if (!alive(ws)) continue;
    const pane = ws.slots.indexOf(id);
    if (pane >= 0) return { ws, pane };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  Actions (appelées par le shell via IPC) — `ws` = la fenêtre appelante */
/* ------------------------------------------------------------------ */
const cleanName = (n) => String(n || '').trim().slice(0, 40);
const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10);

function focusWindow(ws) {
  if (!alive(ws)) return;
  try {
    if (ws.win.isMinimized()) ws.win.restore();
    if (!ws.win.isVisible()) ws.win.show();
    ws.win.focus();
  } catch { /* ignore */ }
}

function assign(ws, id, url = HOME) {
  if (!findAccount(id)) return;
  const i = ws.focus;

  // déjà affiché quelque part (cette fenêtre ou une autre) : on va le chercher au lieu de le dupliquer
  const where = occupant(id);
  if (where) {
    if (where.ws !== ws) focusWindow(where.ws);
    if (where.ws !== ws || where.pane !== i) {
      where.ws.focus = where.pane;
      const wc = wcOf(where.ws.views[where.pane]);
      if (wc) wc.focus();
    }
    return;
  }

  // un renderer de plus (case vide) coûte de la RAM ; remplacer le compte d'une case occupée ne l'augmente pas
  if (!ws.views[i] && !memoryAllows('un nouveau renderer', ws)) return;
  destroyView(ws.views[i]);
  ws.views[i] = createView(ws, id, url);
  ws.slots[i] = id;
}

const actions = {
  togglePanel(ws) {                          // épingler / désépingler le volet de cette fenêtre
    ws.panelOpen = !ws.panelOpen;
  },
  // --- redimensionnement des panneaux (séparateurs) ---
  splitStart(ws, id, alt) {
    // 4 panneaux avec séparateurs alignés : haut et bas bougent ensemble (Alt = un seul côté)
    ws.drag = { id: String(id), both: !alt && ws.slots.length === 4 && colsAligned(ws) };
  },
  splitMove(ws, id, x, y) {
    if (!ws.drag || ws.drag.id !== String(id)) ws.drag = { id: String(id), both: false };
    setSplit(ws, String(id), x, y);
  },
  splitEnd(ws) {
    ws.drag = null;
  },
  splitReset(ws, id) {                       // double-clic : retour à 50 / 50
    if (id === 'h') {
      ws.ratios.row = 0.5;
    } else if (id === 'v0' || id === 'v1') {
      if (ws.slots.length === 4 && colsAligned(ws)) ws.ratios.col = [0.5, 0.5];
      else ws.ratios.col[id === 'v1' ? 1 : 0] = 0.5;
    }
  },
  sideHover(ws, want, lock) {                // signalé par la page du volet
    ws.sideLock = !!lock;
    // un menu de compte / groupe ouvert passe au-dessus du volet : la souris « quitte » le volet,
    // mais il doit rester ouvert tant que le menu l'est
    ws.hover = ws.menu && ws.menu.kind !== 'move' ? true : !!want;
    if (ws.hover) startHoverWatch(ws); else stopHoverWatch(ws);
  },
  toggleFocusMode(ws) {                      // le panneau actif prend toute la fenêtre / retour à la grille
    if (ws.slots.length < 2) return;
    ws.focusMode = !ws.focusMode;
    ws.drag = null;
  },
  togglePin(ws, i) {                         // panneau épinglé : jamais mis en veille automatiquement
    if (!validIndex(ws, i)) return;
    const a = findAccount(ws.slots[i]);
    if (!a) return;
    a.pinned = !a.pinned;
    if (a.pinned && ws.views[i] && infoOf(ws.views[i]).asleep) wakePane(ws, i);
  },
  castToggle(ws) {                           // barre d'envoi multi-panneaux
    if (ws.cast) { ws.cast = null; return; }
    ws.cast = { off: new Set(), status: {}, busy: false };
    try { ws.win.webContents.focus(); } catch { /* ignore */ }
  },
  castTarget(ws, i, on) {                    // inclure / exclure le panneau i de l'envoi
    if (!ws.cast || !validIndex(ws, i) || !ws.slots[i]) return;
    if (on) ws.cast.off.delete(ws.slots[i]); else ws.cast.off.add(ws.slots[i]);
  },
  castSend(ws, text, replace) { castSend(ws, text, replace).catch(() => {}); },
  saveLayout(ws, name) {                     // enregistre la disposition de CETTE fenêtre (comptes, cases, tailles)
    const n = cleanName(name);
    if (!n) return;
    const snap = snapOf(ws);
    const body = { slots: snap.slots, focus: snap.focus, ratios: snap.ratios };
    const same = state.layouts.find((l) => l.name.toLowerCase() === n.toLowerCase());
    if (same) { Object.assign(same, body); return; }                 // même nom : on met à jour
    if (state.layouts.length >= MAX_LAYOUTS) return;
    state.layouts.push({ id: newId(), name: n, ...body });
  },
  applyLayout(ws, id) { applyLayout(ws, id); },
  deleteLayout(_ws, id) { state.layouts = state.layouts.filter((l) => l.id !== id); },
  renameLayout(_ws, id, name) {
    const n = cleanName(name);
    const l = state.layouts.find((x) => x.id === id);
    if (l && n) l.name = n;
  },
  addAccount(ws, name) {
    const n = cleanName(name);
    if (!n) return;
    const id = newId();
    state.accounts.push({ id, name: n, group: null, color: null, zoom: 0, pinned: false, last: null });
    if (ws.slots[ws.focus] === null) assign(ws, id);
  },

  // --- groupes de comptes (globaux) ---
  createGroup(_ws, name, accountId) {        // crée le groupe, avec le compte cliqué dedans
    const n = cleanName(name);
    if (!n) return;
    const id = newId();
    state.groups.push({ id, name: n, collapsed: false });
    const a = findAccount(accountId);
    if (a) a.group = id;
  },
  renameGroup(_ws, id, name) {
    const n = cleanName(name);
    const g = findGroup(id);
    if (g && n) g.name = n;
  },
  deleteGroup(_ws, id) {                     // les comptes du groupe ne sont PAS supprimés : ils sortent du groupe
    if (!findGroup(id)) return;
    state.accounts.forEach((a) => { if (a.group === id) a.group = null; });
    state.groups = state.groups.filter((g) => g.id !== id);
  },
  toggleGroup(_ws, id) {                     // plier / déplier
    const g = findGroup(id);
    if (g) g.collapsed = !g.collapsed;
  },
  setAccountColor(_ws, accountId, color) {   // null : sans couleur ; sinon une couleur de la palette
    const a = findAccount(accountId);
    if (!a) return;
    if (color === null || color === undefined) a.color = null;
    else if (COLORS.some((c) => c.id === color)) a.color = color;
  },
  setAccountGroup(_ws, accountId, groupId) { // groupId = null : retire du groupe
    const a = findAccount(accountId);
    if (!a) return;
    if (groupId === null || groupId === undefined) a.group = null;
    else if (findGroup(groupId)) a.group = groupId;
  },
  renameAccount(_ws, id, name) {
    const n = cleanName(name);
    const a = findAccount(id);
    if (a && n) a.name = n;
  },
  setSettings(_ws, patch) {                  // réglages (volet → ⚙) : réserve de RAM, veille, notifications
    if (!patch || typeof patch !== 'object') return;
    const before = state.settings;
    state.settings = sanitizeSettings({ ...state.settings, ...patch }, before);   // valeur invalide : on garde l'ancienne
    applyMemSettings();
    if (before.theme !== state.settings.theme || before.accent !== state.settings.accent) applyTheme();
    if (before.runInTray !== state.settings.runInTray) ensureTray();
    if (before.openAtLogin !== state.settings.openAtLogin) applyLogin();
    if (before.restoreSession && !state.settings.restoreSession) state.accounts.forEach((a) => { a.last = null; });   // plus rien de gardé
  },
  removeAccount(_ws, id) {
    if (!findAccount(id)) return;
    // le compte disparaît de TOUTES les fenêtres (sa session est effacée)
    for (const w of workspaces) {
      w.slots.forEach((sid, i) => {
        if (sid === id) { destroyView(w.views[i]); w.views[i] = null; w.slots[i] = null; }
      });
    }
    state.accounts = state.accounts.filter((a) => a.id !== id);
    state.layouts.forEach((l) => { l.slots = l.slots.map((s) => (s === id ? null : s)); });
    convCache.delete(id);
    configured.delete(id);
    const ses = session.fromPartition(partition(id));
    ses.clearStorageData().then(() => ses.clearCache()).catch(() => {});
  },
  assign(ws, id) {
    assign(ws, id);
  },
  focusPane(ws, i) {
    if (!validIndex(ws, i)) return;
    ws.focus = i;
    const wc = wcOf(ws.views[i]);
    if (wc) wc.focus();
  },
  addPane(ws) {
    if (ws.slots.length >= MAX_PANES) return;
    ws.slots.push(null);
    ws.views.push(null);
    ws.focus = ws.slots.length - 1;
  },
  closePane(ws, i) {
    if (!validIndex(ws, i) || ws.slots.length <= 1) return;
    destroyView(ws.views[i]);
    removeSlot(ws, i);
  },
  // sort le renderer dans une NOUVELLE fenêtre : elle a son propre volet et peut recevoir jusqu'à 4 renderers
  detachPane(ws, i) {
    if (!validIndex(ws, i)) return;
    detachToNewWindow(ws, i);
  },
  sleepPane(ws, i) { if (validIndex(ws, i)) sleepPane(ws, i); },
  wakePane(ws, i) { if (validIndex(ws, i)) { wakePane(ws, i); } },
  zoomPane(ws, i, mode) {                    // mode : 'in' | 'out' | 'reset'
    if (!validIndex(ws, i)) return;
    adjustZoom(ws, i, mode === 'reset' ? 'reset' : mode === 'in' ? ZOOM_STEP : mode === 'out' ? -ZOOM_STEP : 0);
  },
  newWindow(ws) {                            // fenêtre vide (un panneau, aucun compte)
    if (workspaces.length >= MAX_WINDOWS) return;
    createWorkspace(emptySnap(), ws);
  },
};

/* Fenêtre (espace de travail) à laquelle appartient une page du shell ou du volet. */
function wsOfShell(sender) {
  return workspaces.find((w) => alive(w)
    && (sender === w.win.webContents || (!!w.sideView && sender === wcOf(w.sideView)))) || null;
}

// seules la page du shell et la page du volet d'une fenêtre peuvent la commander
function handle(channel, fn, { returns = false, light = false } = {}) {
  ipcMain.handle(channel, (e, ...args) => {
    const ws = wsOfShell(e.sender);
    if (!ws) return null;
    // toute action (hors survol du volet / lecture d'état) referme le menu clic droit
    if (ws.menu && channel !== 'side:hover' && channel !== 'state:get') closeMenu(ws);
    try {
      fn(ws, ...args);
    } catch (err) {
      console.error(`[${channel}]`, err);
    }
    if (returns) return alive(ws) ? payload(ws) : null;
    scheduleSave();
    if (light) push(ws); else pushAll();     // light : ne concerne que cette fenêtre
    return null;
  });
}

// commande envoyée à la page du volet (ex. « saisis le nom du nouveau groupe »)
function sideCmd(ws, cmd) {
  const sw = wcOf(ws.sideView);
  if (!sw) return;
  try { sw.focus(); } catch { /* ignore */ }     // le champ de saisie du volet doit pouvoir prendre le focus
  sw.send('side:cmd', cmd);
}

// IPC du menu clic droit. `from` dit qui a le droit d'appeler :
//   'shell' = la page des en-têtes (ouvre « Déplacer vers »)
//   'side'  = la page du volet (ouvre le menu d'un compte / d'un groupe)
//   'menu'  = la page du menu lui-même (tout le reste)
// Dans tous les cas, la fenêtre concernée est celle de l'appelant.
function handleMenu(channel, from, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    let ws = null;
    if (from === 'menu') {
      ws = workspaces.find((w) => alive(w) && w.menuView && wcOf(w.menuView) === e.sender) || null;
    } else if (from === 'side') {
      ws = workspaces.find((w) => alive(w) && w.sideView && wcOf(w.sideView) === e.sender) || null;
    } else {
      ws = workspaces.find((w) => alive(w) && w.win.webContents === e.sender) || null;
    }
    if (!ws) return null;
    try {
      return fn(ws, ...args) || null;
    } catch (err) {
      console.error(`[${channel}]`, err);
      return null;
    }
  });
}

/* ------------------------------------------------------------------ */
/*  Fenêtres (espaces de travail)                                      */
/* ------------------------------------------------------------------ */
function createWorkspace(snap, from) {
  if (!memoryAllows('une nouvelle fenêtre', from)) return null;   // avant toute allocation
  const s = snap || emptySnap();
  const ws = {
    id: ++wsSeq,
    win: null,
    views: [],
    slots: [...s.slots],
    focus: s.focus,
    panelOpen: s.panelOpen,
    ratios: { col: [...s.ratios.col], row: s.ratios.row },
    sideView: null,
    hover: false,                // volet ouvert par le survol (non persisté)
    sideLock: false,             // un champ du volet est en cours de saisie : pas de fermeture
    hoverTimer: null,            // filet de sécurité : surveille la position du curseur
    menuView: null,              // petit menu flottant (clic droit), créé à la demande
    menu: null,                  // { kind, ctx, from, ax, ay, side, sub, openedAt }
    lastArea: null,              // zone des panneaux au dernier calcul (sert à convertir un clic en ratio)
    lastLayout: null,            // { cells, dividers } au dernier calcul
    drag: null,                  // séparateur en cours de déplacement : { id, both }
    settingsView: null,          // fenêtre des paramètres (modale, plein écran de la fenêtre), créée à la demande
    settingsTab: 'appearance',   // onglet affiché à l'ouverture
    focusMode: false,            // un seul panneau affiché en grand (non persisté)
    cast: null,                  // barre d'envoi multi-panneaux : { off:Set(comptes exclus), status, busy } (non persistée)
  };

  // une nouvelle fenêtre s'ouvre en cascade, à la taille de celle d'où elle vient
  const geo = {};
  if (from && alive(from)) {
    try {
      const b = from.win.getBounds();
      Object.assign(geo, { width: b.width, height: b.height, x: b.x + 36, y: b.y + 36 });
    } catch { /* ignore */ }
  }

  const w = new BrowserWindow({
    width: 1400,
    height: 900,
    ...geo,
    minWidth: 720,
    minHeight: 480,
    title: windowTitle(ws.slots[ws.focus]),
    backgroundColor: THEME_BG[themeName()].bg,
    autoHideMenuBar: true,
    ...iconOpt,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  // ceinture : la fenêtre est vérifiée une fois créée ; refusée, elle est la SEULE à être détruite
  if (!memguard.guard(w)) {
    try { if (!w.isDestroyed()) w.destroy(); } catch { /* ignore */ }
    memoryNotice('une nouvelle fenêtre', from && alive(from) ? from.win : null, memguard.check());
    return null;
  }
  ws.win = w;
  workspaces.push(ws);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.on('before-input-event', (e, input) => { if (shortcut(ws, input)) e.preventDefault(); });
  w.on('focus', () => {
    try { w.flashFrame(false); } catch { /* ignore */ }
    const sv = wcOf(ws.settingsView);                // paramètres ouverts : ils gardent le clavier
    if (sv) { try { sv.focus(); } catch { /* ignore */ } }
  });
  // dernière fenêtre visible fermée avec l'icône de notification active : on la cache au lieu de la détruire
  w.on('close', (e) => {
    if (quitting || !tray) return;
    const otherVisible = workspaces.some((o) => o !== ws && alive(o) && o.win.isVisible());
    if (otherVisible) return;
    e.preventDefault();
    hideToTray(ws);
  });
  w.on('session-end', () => { writeState(); quitting = true; });      // arrêt / fermeture de session Windows : on ne bloque rien
  w.on('page-title-updated', (e) => e.preventDefault());   // le titre vient de updateTitles()
  w.loadFile('index.html');
  createSidebar(ws);

  // panneaux restaurés depuis la dernière session
  ws.views = ws.slots.map((id) => (id ? createRestoredView(ws, id) : null));
  raiseOverlays(ws);
  layout(ws);                                  // le volet et les panneaux ont leurs bornes dès l'ouverture

  w.on('resize', () => { closeMenu(ws); push(ws); });
  w.on('restore', () => recoverWindow(ws));
  w.on('show', () => recoverWindow(ws));
  w.on('maximize', () => recoverWindow(ws));
  w.on('unresponsive', () => { setTimeout(() => { if (alive(ws)) recoverWindow(ws); }, 3000); });
  w.on('closed', () => {
    // ferme seulement les panneaux de CETTE fenêtre ; les autres fenêtres restent ouvertes
    closeMenu(ws);
    if (ws.settingsView) {
      closing.add(ws.settingsView);
      const cw = wcOf(ws.settingsView);
      if (cw) { try { cw.close(); } catch { /* ignore */ } }
      ws.settingsView = null;
    }
    ws.views.forEach((v) => {
      if (!v) return;
      closing.add(v);
      viewWs.delete(v);
      const wc = wcOf(v);
      if (wc) { try { wc.close(); } catch { /* ignore */ } }
    });
    ws.views = [];
    if (ws.sideView) {
      closing.add(ws.sideView);
      const sw = wcOf(ws.sideView);
      if (sw) { try { sw.close(); } catch { /* ignore */ } }
      ws.sideView = null;
    }
    ws.hover = false;
    ws.sideLock = false;
    stopHoverWatch(ws);
    const k = workspaces.indexOf(ws);
    if (k >= 0) workspaces.splice(k, 1);
    if (quitting) return;
    // la dernière fenêtre fermée : on garde son état pour la rouvrir telle quelle au prochain lancement
    if (!workspaces.length) retired = snapOf(ws);
    scheduleSave();
    pushAll();                                 // les comptes de la fenêtre fermée redeviennent libres
  });
  return ws;
}

/* ------------------------------------------------------------------ */
/*  Démarrage                                                          */
/* ------------------------------------------------------------------ */
function openInitialWindows(snaps) {
  let prev = null;
  for (const snap of snaps) {
    const ws = createWorkspace(snap, prev);
    if (!ws) { unopened.push(snap); continue; }   // pas assez de RAM : gardée pour la prochaine fois
    prev = ws;
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!app.isReady()) return;
    const live = workspaces.filter(alive);
    if (!live.length) { createWorkspace(retired || emptySnap()); return; }   // tout était fermé : on rouvre
    focusWindow(live[0]);
  });

  // jamais de <webview>
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (ev) => ev.preventDefault());
  });

  app.whenReady().then(() => {
    // User-Agent sans « Electron » ni nom d'app (sinon Google refuse la connexion)
    UA = app.userAgentFallback
      .replace(/\s*Electron\/\S+/i, '')
      .replace(/(like Gecko\))\s+.*?(Chrome\/)/i, '$1 $2');

    // sortie de veille / déverrouillage de la session : on vérifie que toutes les pages répondent encore
    try {
      const { powerMonitor } = require('electron');
      if (powerMonitor && typeof powerMonitor.on === 'function') {
        const wakeAll = () => { for (const w of [...workspaces]) recoverWindow(w); };
        powerMonitor.on('resume', wakeAll);
        powerMonitor.on('unlock-screen', wakeAll);
      }
    } catch { /* ignore */ }

    if (process.platform === 'darwin') {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
      ]));
    } else {
      Menu.setApplicationMenu(null);
    }

    const snaps = loadState();
    applyMemSettings();
    applyTheme();
    if (nativeTheme && typeof nativeTheme.on === 'function') nativeTheme.on('updated', () => { paintBackgrounds(); pushAll(); });
    ensureTray();
    if (state.settings.openAtLogin) applyLogin();            // (rafraîchit le chemin si l'app a bougé)

    handle('state:get', () => {}, { returns: true });
    handle('panel:toggle', actions.togglePanel, { light: true });
    handle('side:hover', actions.sideHover, { light: true });
    handle('split:start', actions.splitStart, { light: true });
    handle('split:move', actions.splitMove, { light: true });
    handle('split:end', actions.splitEnd, { light: true });
    handle('split:reset', actions.splitReset, { light: true });

    handleMenu('menu:open', 'shell', (ws, i, x, y) => { openMenu(ws, 'move', i, x, y); });
    handleMenu('menu:openAccount', 'side', (ws, id, x, y) => { openMenu(ws, 'account', id, x, y); });
    handleMenu('menu:openGroup', 'side', (ws, id, x, y) => { openMenu(ws, 'group', id, x, y); });
    handleMenu('menu:get', 'menu', (ws) => {
      const wc = wcOf(ws.menuView);
      if (wc) wc.focus();                          // le focus permet de fermer le menu au clic ailleurs
      return ws.menu ? menuPayload(ws) : null;
    });
    handleMenu('menu:sub', 'menu', (ws, want, rowId) => {     // survol d'une ligne à sous-menu : ouvre / ferme le sous-menu
      if (!ws.menu) return;
      const subRows = menuRows(ws).filter((r) => r.hasSub && !r.disabled);
      const row = rowId ? subRows.find((r) => r.id === rowId) : subRows[0];   // sans précision : la première ligne à sous-menu
      ws.menu.subRow = row ? row.id : undefined;
      ws.menu.sub = !!want && !!row && menuSubItems(ws).length > 0;
      pushMenu(ws);
    });

    // un choix dans le sous-menu : une vue (échange / déplacement), « Ajouter une vue »,
    // « Nouvelle fenêtre », ou un groupe (y range le compte)
    const pick = (ws, id) => {
      if (!ws.menu) return;
      const { kind, ctx } = ws.menu;
      closeMenu(ws);
      if (kind === 'move') {
        if (id === 'new') {
          detachToNewWindow(ws, ctx);
        } else if (/^\d+$/.test(id)) {
          const to = Number(id);
          if (to === ctx) return;
          swapPanes(ws, ctx, to);
        } else {
          const m = /^w(\d+):(\d+|add)$/.exec(id);
          const dst = m && workspaces.find((w) => w.id === Number(m[1]));
          if (!dst || !moveToWindow(ws, ctx, dst, m[2])) return;
        }
      } else if (kind === 'account') {
        if (id.startsWith('c:')) {
          actions.setAccountColor(ws, ctx, id === 'c:none' ? null : id.slice(2));
        } else {
          if (!findGroup(id)) return;
          actions.setAccountGroup(ws, ctx, id);
        }
      } else {
        return;
      }
      scheduleSave();
      pushAll();
    };
    handleMenu('menu:pick', 'menu', (ws, id) => { pick(ws, String(id)); });
    handleMenu('menu:move', 'menu', (ws, to) => { if (Number.isInteger(to)) pick(ws, String(to)); });   // (ancien nom)

    // un clic sur une ligne du menu principal
    handleMenu('menu:action', 'menu', (ws, rowId) => {
      if (!ws.menu) return;
      const { kind, ctx } = ws.menu;
      const row = menuRows(ws).find((r) => r.id === rowId);
      if (!row || row.disabled || row.hasSub) return;          // ligne grisée ou à sous-menu : rien
      if (kind === 'account' && rowId === 'newGroup') {
        // le nom se saisit dans le volet : il reste ouvert, la saisie prend le focus
        closeMenu(ws, { keepSide: true });
        ws.sideLock = true;
        sideCmd(ws, { type: 'newGroup', accountId: ctx });
      } else if (kind === 'account' && rowId === 'removeFromGroup') {
        closeMenu(ws);
        actions.setAccountGroup(ws, ctx, null);
      } else if (kind === 'group' && rowId === 'renameGroup') {
        closeMenu(ws, { keepSide: true });
        ws.sideLock = true;
        sideCmd(ws, { type: 'renameGroup', groupId: ctx });
      } else if (kind === 'group' && rowId === 'deleteGroup') {
        closeMenu(ws);
        actions.deleteGroup(ws, ctx);
      } else {
        return;
      }
      scheduleSave();
      pushAll();
    });
    handleMenu('menu:close', 'menu', (ws) => { closeMenu(ws); });

    handle('group:create', actions.createGroup);
    handle('group:rename', actions.renameGroup);
    handle('group:delete', actions.deleteGroup);
    handle('group:toggle', actions.toggleGroup);
    handle('account:group', actions.setAccountGroup);
    handle('account:add', actions.addAccount);
    handle('account:rename', actions.renameAccount);
    handle('account:remove', actions.removeAccount);
    handle('pane:assign', actions.assign);
    handle('pane:focus', actions.focusPane);
    handle('pane:add', actions.addPane);
    handle('pane:close', actions.closePane);
    handle('pane:detach', actions.detachPane);
    handle('window:new', actions.newWindow);
    handle('settings:set', actions.setSettings);
    handle('settings:open', (ws, tab) => openSettings(ws, typeof tab === 'string' ? tab : undefined));
    // la page des paramètres (vue dédiée) ne peut commander que sa propre fenêtre, et seulement ces trois choses
    const ofSettings = (e) => workspaces.find((w) => alive(w) && w.settingsView && wcOf(w.settingsView) === e.sender) || null;
    ipcMain.handle('cfg:get', (e) => { const ws = ofSettings(e); return ws ? cfgPayload(ws) : null; });
    ipcMain.handle('cfg:set', (e, patch) => {
      const ws = ofSettings(e);
      if (!ws || !patch || typeof patch !== 'object') return null;
      try { actions.setSettings(ws, patch); } catch (err) { console.error('[cfg:set]', err); }
      scheduleSave();
      pushAll();
      return alive(ws) ? cfgPayload(ws) : null;
    });
    ipcMain.handle('cfg:duckCode', async (e, user) => (ofSettings(e) ? duckRequestCode(user) : null));
    ipcMain.handle('cfg:duckLogin', async (e, user, code) => {
      const ws = ofSettings(e);
      if (!ws) return null;
      const r = await duckLogin(user, code);
      pushAll();
      if (alive(ws)) pushCfg(ws);
      return r;
    });
    ipcMain.handle('duckbridge:state', (e) => (duckBridgeSender(e) ? { signedIn: !!(state.duck && state.duck.user), userName: state.duck ? state.duck.user : '' } : null));
    ipcMain.handle('duckbridge:user', (e, data) => duckBridgeUser(e, data));
    ipcMain.handle('duckbridge:logout', (e) => { if (!duckBridgeSender(e)) return null; duckLogout(); pushAll(); for (const x of workspaces) if (alive(x) && x.settingsView) pushCfg(x); return { ok: true }; });
    ipcMain.handle('cfg:duckOpenLogin', (e) => { const ws = ofSettings(e); if (!ws) return null; duckOpenLogin(ws); return { ok: true }; });
    ipcMain.handle('cfg:duckLogout', (e) => {
      const ws = ofSettings(e);
      if (!ws) return null;
      duckLogout();
      pushAll();
      pushCfg(ws);
      return { ok: true };
    });
    ipcMain.handle('cfg:duckGenerate', async (e) => {
      const ws = ofSettings(e);
      if (!ws) return null;
      if (!state.duck) return { ok: false, error: 'notconnected' };
      const r = await duckGenerate(ws, null);
      if (alive(ws)) pushCfg(ws);
      return r;
    });
    ipcMain.handle('cfg:close', (e) => { const ws = ofSettings(e); if (ws) closeSettings(ws); return null; });
    handle('pane:sleep', actions.sleepPane);
    handle('pane:wake', actions.wakePane);
    handle('pane:zoom', actions.zoomPane);
    handle('pane:pin', actions.togglePin);
    handle('focus:toggle', actions.toggleFocusMode);
    handle('cast:toggle', actions.castToggle);
    handle('cast:target', actions.castTarget, { light: true });
    handle('cast:send', actions.castSend, { light: true });
    handle('layout:save', actions.saveLayout);
    handle('layout:apply', actions.applyLayout);
    handle('layout:delete', actions.deleteLayout);
    handle('layout:rename', actions.renameLayout);
    handle('conv:open', openConversation);
    ipcMain.handle('conv:search', (e, q) => (wsOfShell(e.sender) ? searchConversations(q) : null));
    ipcMain.handle('ram:get', (e) => (wsOfShell(e.sender) ? memguard.info() : null));

    // RAM de l'app / RAM de la machine, affichée dans le pied du volet : rafraîchie seulement
    // tant qu'un volet est ouvert (aucun coût sinon)
    const ramTimer = setInterval(() => {
      const open = workspaces.filter((w) => alive(w) && w.sideView && (w.hover || w.panelOpen));
      const cfgOpen = workspaces.filter((w) => alive(w) && w.settingsView);
      if (!open.length && !cfgOpen.length) return;
      const r = memguard.info();
      for (const w of open) { const sw = wcOf(w.sideView); if (sw) sw.send('ram', r); }
      for (const w of cfgOpen) pushCfg(w);
    }, 2000);
    ramTimer.unref();
    const tickTimer = setInterval(tick, TICK_MS);
    tickTimer.unref();
    const captureTimer = setInterval(captureAll, CAPTURE_MS);   // dernière conversation / défilement / brouillon de chaque compte
    captureTimer.unref();

    openInitialWindows(snaps);
    // lancé avec Windows : on démarre dans la zone de notification
    if (process.argv.includes('--hidden') && tray) liveWindows().forEach((w) => { try { w.win.hide(); } catch { /* ignore */ } });

    app.on('activate', () => {
      if (!workspaces.some(alive)) createWorkspace(retired || emptySnap());
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    clearTimeout(saveTimer);
    if (quitting) return;
    writeState();                  // l'état est écrit AVANT que les fenêtres ne se ferment
    quitting = true;
  });
}
