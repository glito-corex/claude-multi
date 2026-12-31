'use strict';

const side = $('side');
const list = $('accounts');

$('toggle').append(icon('user-round', 20));
$('addAcc').append(icon('plus', 16));
$('gear').append(icon('settings', 18));
$('layAdd').append(icon('plus', 16));
$('searchIc').append(icon('search', 15));

const OPEN_DELAY = 60;     // ms avant d'ouvrir au survol (évite les ouvertures par effleurement)
const CLOSE_DELAY = 180;   // ms avant de refermer quand la souris sort (évite le clignotement)

let S = null;
let R = null;              // dernière mesure de RAM : { appUsed, total, avail, reserve, budget }
let query = '';            // texte de la recherche de compte
let wantSearchFocus = false;
let lastSig = '';
let lastLaySig = '';
let editing = null;        // { kind: 'account' | 'group' | 'newGroup', id?, accountId? }
let editValue = '';
let focusEdit = false;
let confirmDel = null;
let confirmTimer = null;

const isEditing = (kind, id) => !!editing && editing.kind === kind && editing.id === id;

/* ---------------- saisie d'un nom (renommer un compte / un groupe, nouveau groupe) ---------------- */
const norm = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function tryFocusSearch() {
  if (!wantSearchFocus || !S || !S.expanded) return;
  wantSearchFocus = false;
  const el = $('search');
  el.focus(); el.select();
}

/* ---------------- recherche de conversations (tous les comptes) ---------------- */
let conv = { q: '', loading: false, results: [], failed: [], searched: 0 };
let convTimer = null;
let convSeq = 0;

const ago = (t) => {
  if (!t) return '';
  const d = (Date.now() - t) / 86400000;
  if (d < 1) return 'aujourd\'hui';
  if (d < 2) return 'hier';
  if (d < 30) return `il y a ${Math.floor(d)} j`;
  return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: d > 300 ? 'numeric' : undefined });
};

function renderConvs() {
  const box = $('convs');
  const q = query.trim();
  if (q.length < 2) { box.replaceChildren(); return; }
  const rows = [h('div', { class: 'sect' }, 'Conversations (titres, tous les comptes)')];
  if (conv.loading) rows.push(h('div', { class: 'note' }, 'Recherche…'));
  else if (conv.q === q) {
    if (!conv.results.length) rows.push(h('div', { class: 'note' }, 'Aucune conversation trouvée.'));
    conv.results.forEach((r) => rows.push(h('div', {
      class: 'conv', title: `Ouvrir dans ${r.accName}`,
      onclick: () => { api.openConversation(r.acc, r.id); query = ''; $('search').value = ''; $('search').blur(); render(); scheduleConvSearch(); },
    },
    h('span', { class: 't' }, r.title),
    h('span', { class: 'm' }, h('span', { class: 'cdot', style: r.color ? `background:${r.color}` : '' }), `${r.accName} · ${ago(r.updated)}`))));
    if (conv.failed.length) rows.push(h('div', { class: 'note' }, `Illisible (pas connecté ?) : ${conv.failed.join(', ')}`));
  }
  box.replaceChildren(...rows);
}

function scheduleConvSearch() {
  clearTimeout(convTimer);
  const q = query.trim();
  if (q.length < 2) { convSeq += 1; conv = { q: '', loading: false, results: [], failed: [], searched: 0 }; renderConvs(); return; }
  conv.loading = true;
  renderConvs();
  convTimer = setTimeout(() => {
    const seq = ++convSeq;
    api.searchConversations(q).then((r) => {
      if (seq !== convSeq) return;                         // une recherche plus récente est partie
      conv = { q, loading: false, results: (r && r.results) || [], failed: (r && r.failed) || [], searched: (r && r.searched) || 0 };
      renderConvs();
    }).catch(() => { if (seq === convSeq) { conv = { q, loading: false, results: [], failed: [], searched: 0 }; renderConvs(); } });
  }, 350);
}

$('search').addEventListener('input', (e) => { query = e.target.value; render(); scheduleConvSearch(); });
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { query = ''; e.target.value = ''; e.target.blur(); render(); scheduleConvSearch(); }
  if (e.key === 'Enter') {
    const q = norm(query.trim());
    const first = q && S.accounts.find((a) => norm(a.name).includes(q));
    if (first) { api.assign(first.id); query = ''; e.target.value = ''; e.target.blur(); render(); }
  }
});

function startEdit(kind, id, value, extra = {}) {
  editing = { kind, id, ...extra };
  editValue = value;
  focusEdit = true;
  render();
}
function commitEdit() {
  const e = editing;
  const v = editValue.trim();
  editing = null;
  if (e && v) {
    if (e.kind === 'account') api.renameAccount(e.id, v);
    else if (e.kind === 'group') api.renameGroup(e.id, v);
    else if (e.kind === 'newGroup') api.createGroup(v, e.accountId);   // le groupe est créé avec le compte cliqué dedans
  }
  render();
}
function cancelEdit() {
  editing = null;
  render();
}

function askDelete(id) {
  if (confirmDel === id) {
    confirmDel = null;
    clearTimeout(confirmTimer);
    api.removeAccount(id);
    return;
  }
  confirmDel = id;
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => { confirmDel = null; render(); }, 3000);
  render();
}

/* ---------------- liste : groupes (pliables) puis comptes sans groupe ---------------- */
let editInput = null;

function makeInput(placeholder) {
  const el = h('input', {
    class: 'edit', maxlength: '40', placeholder,
    onclick: (e) => e.stopPropagation(),
    oninput: (e) => { editValue = e.target.value; },
    onkeydown: (e) => {
      if (e.key === 'Enter') commitEdit();
      if (e.key === 'Escape') cancelEdit();
    },
  });
  el.value = editValue;
  editInput = el;
  return el;
}

function accountRow(a, nested, currentId) {
  const where = S.slots.map((id, i) => (id === a.id ? i + 1 : null)).filter(Boolean);
  const other = (S.elsewhere || []).find((e) => e.id === a.id);    // ouvert dans une autre fenêtre
  const elsewhere = !!other || (where.length > 0 && a.id !== currentId);
  const editingMe = isEditing('account', a.id);
  const row = h('div', {
    class: 'acc' + (a.id === currentId ? ' current' : '') + (nested ? ' nested' : ''),
    title: other
      ? `Ouvert dans la fenêtre ${other.win} (vue ${other.pane}) — clic pour y aller`
      : elsewhere
        ? `Déjà ouvert dans le panneau ${where[0]} — clic pour y aller (un compte ne s'ouvre que dans un seul renderer)`
        : 'Afficher ce compte dans le panneau actif · clic droit : groupe, couleur',
    onclick: () => { if (!editingMe) api.assign(a.id); },
    // clic droit : Créer un groupe / Ajouter à un groupe / Retirer du groupe
    oncontextmenu: (e) => { e.preventDefault(); if (!editingMe) api.openAccountMenu(a.id, e.clientX, e.clientY); },
  });

  if (editingMe) {
    row.append(makeInput('Nom du compte'));
  } else {
    if (a.color) row.append(h('span', { class: 'cdot', style: `background:${a.color}` }));
    row.append(h('span', { class: 'name' }, a.name));
    if (where.length) row.append(h('span', { class: 'badge', title: 'Panneau où il est affiché' }, where.join('·')));
    if (other) row.append(h('span', { class: 'badge', title: `Fenêtre ${other.win}, vue ${other.pane}` }, `F${other.win}·${other.pane}`));
    const confirm = confirmDel === a.id;
    row.append(h('span', { class: 'actions' + (confirm ? ' show' : '') },
      iconBtn('pencil', 'Renommer', () => startEdit('account', a.id, a.name)),
      confirm
        ? h('button', { class: 'icon-btn danger confirm', title: 'Confirmer la suppression', onclick: (e) => { e.stopPropagation(); askDelete(a.id); } }, 'Sûr ?')
        : iconBtn('trash-2', 'Supprimer (efface aussi la session)', () => askDelete(a.id), 'danger')));
  }
  return row;
}

function groupRow(g, members, currentId) {
  if (isEditing('group', g.id)) {
    return h('div', { class: 'grp editing' }, makeInput('Nom du groupe'));
  }
  const hasCurrent = members.some((m) => m.id === currentId);
  return h('div', {
    class: 'grp' + (g.collapsed ? ' collapsed' : ''),
    title: 'Clic : plier / déplier · clic droit : renommer ou supprimer le groupe',
    onclick: () => api.toggleGroup(g.id),
    oncontextmenu: (e) => { e.preventDefault(); api.openGroupMenu(g.id, e.clientX, e.clientY); },
  },
  icon(g.collapsed ? 'chevron-right' : 'chevron-down', 14),
  h('span', { class: 'gname' }, g.name),
  // groupe replié qui contient le compte actif : un point l'indique
  g.collapsed && hasCurrent ? h('span', { class: 'curdot', title: 'Contient le compte affiché dans le panneau actif' }) : null,
  h('span', { class: 'count', title: `${members.length} compte${members.length > 1 ? 's' : ''}` }, String(members.length)),
  h('span', { class: 'actions' }, iconBtn('pencil', 'Renommer le groupe', () => startEdit('group', g.id, g.name))));
}

function renderAccounts() {
  const currentId = S.slots[S.focus];
  const groups = S.groups || [];
  const q = norm(query.trim());
  if (q) {                                   // recherche : liste à plat des comptes qui correspondent
    const hits = S.accounts.filter((a) => norm(a.name).includes(q));
    editInput = null;
    list.replaceChildren(...(hits.length ? hits.map((a) => accountRow(a, false, currentId)) : [h('div', { class: 'sect' }, 'Aucun compte trouvé')]));
    return;
  }
  const gids = new Set(groups.map((g) => g.id));
  editInput = null;
  const rows = [];

  for (const g of groups) {
    const members = S.accounts.filter((a) => a.group === g.id);
    rows.push(groupRow(g, members, currentId));
    if (!g.collapsed) members.forEach((a) => rows.push(accountRow(a, true, currentId)));
  }

  // nouveau groupe en cours de saisie (« Créer un groupe » dans le menu d'un compte)
  if (editing && editing.kind === 'newGroup') {
    rows.push(h('div', { class: 'grp editing', title: 'Entrée : créer · Échap : annuler' }, makeInput('Nom du groupe')));
  }

  const loose = S.accounts.filter((a) => !a.group || !gids.has(a.group));
  if (groups.length && loose.length) rows.push(h('div', { class: 'sect' }, 'Sans groupe'));
  loose.forEach((a) => rows.push(accountRow(a, false, currentId)));

  list.replaceChildren(...rows);

  // le champ est déjà dans la page : focus immédiat (pas de frappe perdue), et une 2ᵉ fois à l'image suivante par sécurité
  if (editInput && focusEdit) {
    const el = editInput;
    focusEdit = false;
    el.focus(); el.select();
    requestAnimationFrame(() => { if (document.activeElement !== el) { el.focus(); el.select(); } });
  } else if (editInput) {
    const el = editInput;
    el.focus();
    requestAnimationFrame(() => { if (document.activeElement !== el) el.focus(); });
  }
}

/* ---------------- dispositions enregistrées ---------------- */
let renamingLayout = null;
let layoutRenameValue = '';

function renderLayouts() {
  const rows = (S.layouts || []).map((l, i) => {
    if (renamingLayout === l.id) {
      const el = h('input', {
        class: 'edit', maxlength: '40',
        onclick: (e) => e.stopPropagation(),
        oninput: (e) => { layoutRenameValue = e.target.value; },
        onkeydown: (e) => {
          if (e.key === 'Enter') { const v = layoutRenameValue.trim(); renamingLayout = null; if (v) api.renameLayout(l.id, v); renderLayouts(); }
          if (e.key === 'Escape') { renamingLayout = null; renderLayouts(); }
        },
      });
      el.value = layoutRenameValue;
      setTimeout(() => { el.focus(); el.select(); }, 0);
      return h('div', { class: 'lay' }, el);
    }
    const detail = l.accounts.map((n) => n || '—').join(' · ');
    return h('div', {
      class: 'lay', title: `${detail}\nClic : appliquer à cette fenêtre${i < 9 ? ` · Ctrl+Maj+${i + 1}` : ''}`,
      onclick: () => api.applyLayout(l.id),
    },
    icon('layout-grid', 15),
    h('span', { class: 'name' }, l.name),
    h('span', { class: 'meta' }, `${l.panes} vue${l.panes > 1 ? 's' : ''}${i < 9 ? ` · ^⇧${i + 1}` : ''}`),
    h('span', { class: 'actions' },
      iconBtn('pencil', 'Renommer', () => { renamingLayout = l.id; layoutRenameValue = l.name; renderLayouts(); }),
      iconBtn('trash-2', 'Supprimer la disposition', () => api.deleteLayout(l.id), 'danger')));
  });
  $('layouts').replaceChildren(...(rows.length ? rows : [h('div', { class: 'note' }, 'Aucune disposition')]));
}
$('layForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('layName').value.trim();
  if (!v) return;
  api.saveLayout(v);
  $('layName').value = '';
});

function render() {
  if (!S) return;
  applyTheme(S.theme, S.settings && S.settings.accent);
  side.classList.toggle('open', S.expanded);
  side.classList.toggle('pinned', S.pinned);
  $('toggle').title = S.pinned
    ? 'Volet épinglé — clique pour qu\'il se referme tout seul'
    : 'Clique pour épingler le volet ouvert (sinon il s\'ouvre au survol)';

  // on ne reconstruit la liste que si elle a changé : un champ en cours de saisie garde son focus
  const sig = JSON.stringify([S.accounts, S.groups, S.slots, S.focus, S.elsewhere, S.winIndex, editing, confirmDel, query]);
  if (sig !== lastSig) {
    lastSig = sig;
    renderAccounts();
  }

  tryFocusSearch();
  $('accCount').textContent = String(S.accounts.length);

  const lsig = JSON.stringify([S.layouts, renamingLayout]);
  if (lsig !== lastLaySig) {
    lastLaySig = lsig;
    renderLayouts();
  }
  const cb = $('castBtn');
  const cl = S.cast ? 'Fermer l\'envoi multi-panneaux' : 'Envoyer à plusieurs panneaux';
  if (cb.dataset.label !== cl) { cb.dataset.label = cl; cb.replaceChildren(icon('send', 14), ' ' + cl); }
  const btn = $('addPane');
  const label = `${S.slots.length}/${S.max}`;
  if (btn.dataset.label !== label) {
    btn.dataset.label = label;
    btn.replaceChildren(icon('plus', 14), ` Ajouter un panneau (${label})`);
  }
  btn.disabled = S.slots.length >= S.max;
  const nw = $('newWin');
  if (!nw.firstChild) nw.replaceChildren(icon('app-window', 14), ' Nouvelle fenêtre');
  nw.disabled = S.winCount >= S.maxWin;
}

$('toggle').addEventListener('click', () => api.togglePanel());
$('addPane').addEventListener('click', () => api.addPane());
$('newWin').addEventListener('click', () => api.newWindow());
$('castBtn').addEventListener('click', () => api.castToggle());
$('addForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('newName');
  const name = input.value.trim();
  if (!name) return;
  api.addAccount(name);
  input.value = '';
});

/* ---------------- survol : ouverture / fermeture ---------------- */
let inside = false;        // la souris est sur le volet
let sent = null;           // dernier état connu côté main : { want, lock }
let openTimer = null;
let closeTimer = null;

// un champ du volet a le focus (saisie d'un nom) : on ne referme pas pendant l'édition
function locked() {
  const a = document.activeElement;
  return !!a && a.tagName === 'INPUT' && document.hasFocus();
}

function report(want) {
  const lock = locked();
  if (sent && sent.want === want && sent.lock === lock) return;
  sent = { want, lock };
  api.sideHover(want, lock);
}

function evaluate() {
  clearTimeout(openTimer); openTimer = null;
  clearTimeout(closeTimer); closeTimer = null;
  if (inside || locked()) {
    openTimer = setTimeout(() => { openTimer = null; report(true); }, inside ? OPEN_DELAY : 0);
  } else {
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (!inside && !locked()) report(false);
    }, CLOSE_DELAY);
  }
}

document.documentElement.addEventListener('mouseenter', () => { inside = true; evaluate(); });
document.documentElement.addEventListener('mouseleave', () => { inside = false; evaluate(); });
// secours : sortie de la fenêtre détectée via mouseout
document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) { inside = false; evaluate(); } });
// secours : entrée manquée, ou volet refermé par le main alors que la souris est revenue dessus
document.addEventListener('mousemove', () => {
  inside = true;
  if (S && !S.hover && !S.pinned && !openTimer) evaluate();
}, { passive: true });
document.addEventListener('focusin', () => setTimeout(evaluate, 0));
document.addEventListener('focusout', () => setTimeout(evaluate, 0));
window.addEventListener('blur', () => setTimeout(evaluate, 0));
window.addEventListener('focus', () => setTimeout(evaluate, 0));

function apply(s) {
  S = s;
  sent = { want: !!s.hover, lock: !!s.sideLock };   // on s'aligne sur l'état réel du main
  render();
}
// commandes du main : saisir le nom d'un nouveau groupe / renommer un groupe (depuis le menu clic droit)
api.onSideCmd((c) => {
  if (!S || !c) return;
  if (c.type === 'newGroup') {
    startEdit('newGroup', null, '', { accountId: c.accountId });
  } else if (c.type === 'search') {          // Ctrl+Maj+K
    wantSearchFocus = true;
    render();
  } else if (c.type === 'renameGroup') {
    const g = (S.groups || []).find((x) => x.id === c.groupId);
    if (g) startEdit('group', g.id, g.name);
  }
});

/* ---------------- RAM : « 10,2 / 32 Go » = ce que l'app utilise / ce que la machine a ---------------- */
const GB = 1024 ** 3;
const fmt = (bytes, d = 1) => (bytes / GB).toFixed(d).replace('.', ',');

function renderRam() {
  const box = $('ram');
  box.classList.toggle('off', !!(R && R.disabled));
  if (R && R.disabled) { $('ramTxt').textContent = 'Suivi RAM désactivé'; box.title = 'Garde-fou mémoire désactivé (Paramètres › Mémoire)'; box.classList.remove('warn', 'crit'); return; }
  if (!R || !R.total) { $('ramTxt').textContent = '– / – Go'; return; }
  $('ramTxt').textContent = `${fmt(R.appUsed)} / ${Math.round(R.total / GB)} Go`;
  const ratio = R.budget > 0 ? R.appUsed / R.budget : 1;       // part du plafond actuel déjà consommée
  box.classList.toggle('warn', ratio >= 0.85 && ratio < 1);
  box.classList.toggle('crit', ratio >= 1);
  $('ramFill').style.width = `${Math.min(100, Math.round((R.appUsed / R.total) * 100))}%`;
  box.title = `Claude Multi utilise ${fmt(R.appUsed)} Go sur les ${fmt(R.total)} Go de RAM de ce PC.\n`
    + `Libre : ${fmt(R.avail)} Go · réserve pour Windows : ${fmt(R.reserve)} Go\n`
    + `Plafond actuel de l'app : environ ${fmt(R.budget)} Go (il s'adapte à ce que tu utilises à côté).`;
}

api.onRam((r) => { R = r; renderRam(); });
api.getRam().then((r) => { if (r) { R = r; renderRam(); } });

// l'engrenage ouvre la fenêtre des paramètres (modale, au centre, au-dessus de tout)
$('gear').addEventListener('click', () => api.openSettings());

api.onState(apply);
api.getState().then((s) => { if (s) apply(s); });
