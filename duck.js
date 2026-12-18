'use strict';

/* Duck Address : générer une adresse @duck.com (comme l'extension DuckDuckGo).
   Ce fichier n'est chargé (require) QUE si le réglage « Adresse Duck » est activé : désactivé, il n'existe
   pour l'app ni en mémoire ni en exécution.
   Le jeton ne quitte jamais le processus principal : les pages ne voient que « connecté ou non » et le nom. */
const path = require('path');
const { BrowserWindow, Notification, clipboard, safeStorage, session } = require('electron');

const duckClean = (u) => String(u || '').trim().toLowerCase().replace(/@duck\.com$/, '');
const duckUserOk = (u) => /^[a-z0-9._-]{1,64}$/.test(u);

function create(ctx) {
  const { state, scheduleSave, pushAll, pushCfg, alive, workspaces, openSettings, harden, liveNotifs } = ctx;

  const DUCK_API = 'https://quack.duckduckgo.com/api';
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

  const status = () => ({ connected: !!state.duck, user: state.duck ? state.duck.user : '', login: !!(duckWin && !duckWin.isDestroyed()), encrypted: !!(state.duck && state.duck.enc), recent: state.duck ? [...state.duck.recent] : [] });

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
    try { const UA = ctx.userAgent(); if (UA) ses.setUserAgent(UA); } catch { /* ignore */ }
    const win = new BrowserWindow({
      width: 600, height: 780, minWidth: 420, minHeight: 520,
      title: 'Connexion DuckDuckGo', autoHideMenuBar: true,
      ...(alive(ws) ? { parent: ws.win } : {}),
      backgroundColor: ctx.themeBg(),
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

  return {
    status,
    requestCode: duckRequestCode,
    login: duckLogin,
    logout: duckLogout,
    generate: duckGenerate,
    openLogin: duckOpenLogin,
    bridgeSender: duckBridgeSender,
    bridgeUser: duckBridgeUser,
    closeLogin() { try { if (duckWin && !duckWin.isDestroyed()) duckWin.close(); } catch { /* ignore */ } },
  };
}

module.exports = { create };
