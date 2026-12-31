'use strict';
/* Page des paramètres (fenêtre modale). Tout passe par cfg:get / cfg:set / cfg:close : cette page
   ne peut commander que sa propre fenêtre, et seulement lire / écrire les réglages. */

const TABS = [
  ['appearance', 'Apparence', 'palette'],
  ['memory', 'Mémoire', 'cpu'],
  ['sleep', 'Veille', 'moon'],
  ['startup', 'Démarrage et session', 'power'],
  ['notifications', 'Notifications', 'bell'],
  ['duck', 'Adresse Duck', 'mail'],
  ['mcp', 'MCP', 'plug'],
  ['shortcuts', 'Raccourcis', 'keyboard'],
];
const ACCENTS = [['#d97757', 'Orange'], ['#e5a23a', 'Ambre'], ['#7fb069', 'Vert'], ['#4fb3a9', 'Turquoise'], ['#5b9bd5', 'Bleu'], ['#8e7cc3', 'Violet'], ['#d46a9f', 'Rose'], ['#d4574a', 'Rouge'], ['#9a978d', 'Gris']];
const GB = 1024 ** 3;
const fmt = (bytes, d = 1) => (bytes / GB).toFixed(d).replace('.', ',');

let C = null;                 // dernier état reçu : { settings, theme, accent, ram, tab }
let tab = null;
let setTimer = null;          // modification de la réserve en attente d'envoi

const frac = $('resFrac');
const floor = $('resFloor');

$('cfgClose').append(icon('x', 18));

/* ---------------- onglets ---------------- */
function showTab(id, focus) {
  if (!TABS.some((t) => t[0] === id)) id = TABS[0][0];
  tab = id;
  document.querySelectorAll('#tabs button').forEach((b) => {
    const on = b.dataset.tab === id;
    b.classList.toggle('cur', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  document.querySelectorAll('.page').forEach((p) => { p.hidden = p.dataset.tab !== id; });
  $('paneTitle').textContent = TABS.find((t) => t[0] === id)[1];
  $('pages').scrollTop = 0;
}

$('tabs').replaceChildren(...TABS.map(([id, label, ic]) => h('button', {
  type: 'button', role: 'tab', class: 'tab', 'data-tab': id, onclick: () => showTab(id),
}, icon(ic, 17), h('span', {}, label))));

// ↑ ↓ : changer d'onglet au clavier
$('tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const i = TABS.findIndex((t) => t[0] === tab);
  const n = TABS.length;
  showTab(TABS[(i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n][0], true);
});

/* ---------------- mémoire ---------------- */
function renderRam() {
  const R = C && C.ram;
  if (!R || R.disabled || !R.total) {
    $('ramBig').textContent = '– / – Go';
    $('setInfo').textContent = '';
    return;
  }
  $('ramBig').textContent = `${fmt(R.appUsed)} / ${Math.round(R.total / GB)} Go`;
  const ratio = R.budget > 0 ? R.appUsed / R.budget : 1;
  const bar = $('ramBar2');
  bar.classList.toggle('warn', ratio >= 0.85 && ratio < 1);
  bar.classList.toggle('crit', ratio >= 1);
  $('ramFill2').style.width = `${Math.min(100, Math.round((R.appUsed / R.total) * 100))}%`;
  $('setInfo').replaceChildren(
    'Sur ce PC (', h('b', {}, `${Math.round(R.total / GB)} Go`), ') la réserve est de ',
    h('b', {}, `${fmt(R.reserve)} Go`), ', donc l\'app peut aller jusqu\'à environ ',
    h('b', {}, `${fmt(R.budget)} Go`), ' en ce moment. Libre : ', h('b', {}, `${fmt(R.avail)} Go`), '.');
}

function sendReserve() {
  clearTimeout(setTimer);
  setTimer = setTimeout(() => {
    setTimer = null;
    const f = Number(frac.value) / 100;
    const g = Number(floor.value);
    const cur = C && C.settings;
    if (cur && Math.abs(cur.reserveFraction - f) < 1e-9 && (!Number.isFinite(g) || cur.reserveFloorGB === g)) return;   // rien de changé
    api.cfgSet(Number.isFinite(g) ? { reserveFraction: f, reserveFloorGB: g } : { reserveFraction: f });
  }, 150);
}

/* ---------------- réglages affichés = ceux du main (sauf pendant la saisie) ---------------- */
function sync() {
  if (!C) return;
  const s = C.settings;
  const busy = setTimer !== null;
  if (!busy && document.activeElement !== frac) frac.value = String(Math.round(s.reserveFraction * 100));
  if (!busy && document.activeElement !== floor) floor.value = String(s.reserveFloorGB);
  const R = C.ram;
  $('resFracVal').textContent = `${frac.value} %` + (R && R.total ? ` (${fmt(R.total * Number(frac.value) / 100)} Go)` : '');
  if (document.activeElement !== $('sleepSel')) $('sleepSel').value = String(s.sleepMinutes);
  if (document.activeElement !== $('notifyChk')) $('notifyChk').checked = s.notifyDone !== false;
  if (document.activeElement !== $('themeSel')) $('themeSel').value = s.theme;
  if (document.activeElement !== $('trayChk')) $('trayChk').checked = s.runInTray !== false;
  if (document.activeElement !== $('loginChk')) $('loginChk').checked = !!s.openAtLogin;
  if (document.activeElement !== $('restoreChk')) $('restoreChk').checked = s.restoreSession !== false;
  const ac = $('accents');
  if (ac.dataset.cur !== s.accent) {
    ac.dataset.cur = s.accent;
    ac.replaceChildren(...ACCENTS.map(([id, name]) => h('button', {
      type: 'button', class: id === s.accent ? 'cur' : '', title: name, 'aria-label': name, style: `background:${id}`,
      onclick: () => api.cfgSet({ accent: id }),
    })));
  }
  const memOn = s.memguardEnabled !== false;
  const duckOn = s.duckEnabled !== false;
  if (document.activeElement !== $('memChk')) $('memChk').checked = memOn;
  if (document.activeElement !== $('duckChk')) $('duckChk').checked = duckOn;
  $('memBody').hidden = !memOn;
  $('memOffNote').hidden = memOn;
  $('duckBody').hidden = !duckOn;
  renderRam();
  renderDuck();
  renderMcp();
}

/* ---------------- MCP : Desktop Commander ON / OFF ---------------- */
const MCP_STATE = {
  off: ['', 'Désactivé : rien n\'est chargé ni lancé.'],
  stopped: ['', 'Arrêté.'],
  starting: ['wait', 'Démarrage…'],
  running: ['ok', 'En marche.'],
  external: ['ok', 'Déjà en marche sur cet ordinateur (lancé en dehors de l\'app).'],
  error: ['bad', 'Erreur.'],
};

function renderMcp() {
  const m = (C && C.mcp) || { enabled: false, state: 'off', message: '', log: [] };
  const isOn = !!(C && C.settings && C.settings.mcpEnabled);
  const t = $('mcpToggle');
  t.classList.toggle('on', isOn);
  t.setAttribute('aria-checked', isOn ? 'true' : 'false');
  $('mcpToggleTxt').textContent = isOn ? 'ON' : 'OFF';
  const [cls, base] = MCP_STATE[isOn ? m.state : 'off'] || MCP_STATE.stopped;
  $('mcpDot').className = 'mcp-dot ' + cls;
  $('mcpStatusTxt').textContent = isOn && m.message ? m.message : base;
  $('mcpBody').hidden = !isOn;
  const log = $('mcpLog');
  const text = isOn && m.log && m.log.length ? m.log.join('\n') : '(aucune sortie pour l\'instant)';
  if (log.textContent !== text) {
    const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
    log.textContent = text;
    if (stick) log.scrollTop = log.scrollHeight;
  }
}

function apply(c) {
  if (!c) return;
  const first = C === null;
  C = c;
  applyTheme(c.theme, c.accent);
  if (first) showTab(c.tab);
  sync();
}

/* ---------------- commandes ---------------- */
const on = (id, ev, fn) => $(id).addEventListener(ev, fn);
const chg = (id, key, get) => on(id, 'change', (e) => { api.cfgSet({ [key]: get(e.target) }); });
chg('themeSel', 'theme', (el) => el.value);
chg('trayChk', 'runInTray', (el) => el.checked);
chg('loginChk', 'openAtLogin', (el) => el.checked);
chg('restoreChk', 'restoreSession', (el) => el.checked);
chg('sleepSel', 'sleepMinutes', (el) => Number(el.value));
chg('notifyChk', 'notifyDone', (el) => el.checked);
chg('memChk', 'memguardEnabled', (el) => el.checked);
chg('duckChk', 'duckEnabled', (el) => el.checked);

// MCP : bouton ON / OFF (l'affichage change tout de suite, le main confirme ensuite)
on('mcpToggle', 'click', () => {
  const next = !(C && C.settings && C.settings.mcpEnabled);
  if (C) {
    C.settings = { ...C.settings, mcpEnabled: next };
    C.mcp = next ? { enabled: true, state: 'starting', message: 'Démarrage…', log: [] } : { enabled: false, state: 'off', message: '', log: [] };
    renderMcp();
  }
  api.cfgSet({ mcpEnabled: next });
});
on('mcpRestart', 'click', () => { api.mcpRestart(); });

on('resFrac', 'input', () => { sync(); sendReserve(); });
on('resFloor', 'input', sendReserve);
on('resFloor', 'change', sendReserve);
on('setReset', 'click', () => {
  clearTimeout(setTimer);                    // une saisie en attente ne doit pas écraser la remise à zéro
  setTimer = null;
  frac.value = '15';
  floor.value = '2';
  sync();
  api.cfgSet({ reserveFraction: 0.15, reserveFloorGB: 2 });
});

/* ---------------- Adresse Duck ---------------- */
const DUCK_ERR = {
  user: 'Adresse Duck introuvable : écris seulement la partie avant @duck.com.',
  code: 'Code refusé ou expiré : redemande-en un.',
  network: 'DuckDuckGo ne répond pas : vérifie la connexion et réessaie.',
  notconnected: 'Connexion perdue : reconnecte-toi.',
  busy: 'Une génération est déjà en cours.',
};
const duckMsg = (id, text, bad) => { const el = $(id); el.textContent = text || ''; el.classList.toggle('bad', !!bad); };

function renderDuck() {
  const d = C && C.duck;
  if (!d || !d.enabled) return;
  $('duckOut').hidden = d.connected;
  $('duckIn').hidden = !d.connected;
  if (!d.connected) return;
  $('duckWho').replaceChildren('Compte : ', h('b', {}, d.user ? `${d.user}@duck.com` : 'DuckDuckGo'),
    d.encrypted ? ' · jeton chiffré par Windows' : ' · jeton gardé dans le dossier de données de l\'app');
  $('duckRecent').replaceChildren(...(d.recent || []).map((a) => h('div', { class: 'krow' },
    h('kbd', {}, a),
    h('span', {}, ''),
    iconBtn('copy', 'Copier', () => { try { navigator.clipboard.writeText(a); duckMsg('duckMsg', 'Copiée'); } catch { /* ignore */ } }))));
}

on('duckWeb', 'click', async () => {
  duckMsg('duckWebMsg', 'Fenêtre DuckDuckGo ouverte : connecte-toi dedans.');
  await api.duckOpenLogin();
});
on('duckSend', 'click', async () => {
  duckMsg('duckSendMsg', 'Envoi…');
  const r = await api.duckCode($('duckUser').value);
  duckMsg('duckSendMsg', r && r.ok ? 'Demande acceptée. Rien après 1 minute ? Ce n\'est pas le bon nom : prends l\'adresse PERSONNELLE affichée dans l\'extension DuckDuckGo.' : DUCK_ERR[(r && r.error) || 'network'], !(r && r.ok));
});
on('duckForm', 'submit', async (e) => {
  e.preventDefault();
  duckMsg('duckLoginMsg', 'Connexion…');
  const r = await api.duckLogin($('duckUser').value, $('duckCode').value);
  if (r && r.ok) { $('duckCode').value = ''; duckMsg('duckLoginMsg', ''); } else duckMsg('duckLoginMsg', DUCK_ERR[(r && r.error) || 'network'], true);
});
on('duckGen', 'click', async () => {
  duckMsg('duckMsg', 'Génération…');
  const r = await api.duckGenerate();
  duckMsg('duckMsg', r && r.ok ? `${r.address} — copiée` : DUCK_ERR[(r && r.error) || 'network'], !(r && r.ok));
});
on('duckOutBtn', 'click', async () => { await api.duckLogout(); duckMsg('duckMsg', ''); });

on('cfgClose', 'click', () => api.cfgClose());
on('backdrop', 'mousedown', () => api.cfgClose());                 // clic à côté de la fenêtre : fermer
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); api.cfgClose(); } });

api.onCfg(apply);
api.cfgGet().then(apply);
