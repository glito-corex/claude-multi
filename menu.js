'use strict';

/* Petit menu clic droit. Le contenu vient du main (M.rows / M.subItems) :
     - clic droit sur un en-tête de panneau : « Déplacer vers » ▸ Vue 1…4
     - clic droit sur un compte du volet    : Créer un groupe / Ajouter à un groupe ▸ / Retirer du groupe
     - clic droit sur un groupe du volet    : Renommer le groupe / Supprimer le groupe
   Le sous-menu s'ouvre au survol d'une ligne à sous-menu, à droite ou à gauche (décidé par le main). */

const wrap = $('wrap');
const rowsEl = $('rows');
const sub = $('sub');

const CLOSE_DELAY = 400;   // ms : la souris a quitté le menu → il se ferme
let M = null;
let closeTimer = null;
let subSent = false;
let subRowSent = null;

function render() {
  if (!M) return;
  wrap.classList.toggle('left', M.side === 'left');   // sous-menu à gauche : colonnes inversées
  const chev = M.side === 'left' ? 'chevron-left' : 'chevron-right';

  rowsEl.replaceChildren(...M.rows.map((r) => h('button', {
    type: 'button',
    class: 'row' + (r.danger ? ' danger' : '') + (r.disabled ? ' disabled' : '') + (r.hasSub && M.sub && (!M.subRow || M.subRow === r.id) ? ' active' : ''),
    'aria-disabled': r.disabled ? 'true' : 'false',
    title: r.title || '',
    // survoler une ligne à sous-menu l'ouvre ; survoler une autre ligne le referme
    onmouseenter: () => setSub(!!r.hasSub && !r.disabled, r.id),
    onclick: () => {
      if (r.disabled) return;
      if (r.hasSub) setSub(true, r.id); else api.menuAction(r.id);
    },
  },
  icon(r.icon, 15),
  h('span', { class: 'lbl' }, r.label),
  r.hasSub ? icon(chev, 15) : null)));

  sub.hidden = !M.sub;
  if (!M.sub) return;
  sub.replaceChildren(...M.subItems.map((it) => {
    if (it.header) return h('div', { class: 'subhead' }, it.label);        // intitulé de fenêtre
    const isView = it.n !== undefined;               // « Vue N » (sinon : un groupe, « Ajouter une vue », « Nouvelle fenêtre »)
    const isAction = !isView && !!it.icon;
    let title;
    if (isView) title = it.current ? 'Vue actuelle' : `Déplacer ici (l'éventuel occupant de la vue ${it.n} prend la place laissée)`;
    else if (it.id === 'new') title = 'Sortir ce renderer dans une nouvelle fenêtre (4 renderers possibles dedans aussi)';
    else if (it.addView) title = 'Ajouter ce renderer comme nouvelle vue de cette fenêtre';
    else if (it.id.startsWith('c:')) title = it.current ? 'Couleur actuelle' : it.swatch ? `Couleur : ${it.label}` : 'Retirer la couleur';
    else title = it.current ? 'Ce compte est déjà dans ce groupe' : `Ajouter à « ${it.label} »`;
    return h('button', {
      type: 'button',
      class: 'item' + (it.current ? ' current' : '') + (it.sep ? ' sep' : ''),
      'aria-disabled': it.current ? 'true' : 'false',
      title,
      onclick: () => { if (!it.current) api.menuPick(it.id); },
    },
    isView ? h('span', { class: 'num' }, `Vue ${it.n}`) : null,
    isAction ? icon(it.icon, 15) : null,
    'swatch' in it ? h('span', { class: 'swatch' + (it.swatch ? '' : ' none'), style: it.swatch ? `background:${it.swatch}` : '' }) : null,
    isView
      ? h('span', { class: 'who' + (it.name ? '' : ' empty') }, it.name || 'vide')
      : h('span', { class: 'gname' }, it.label),
    it.current ? icon('check', 14) : null);
  }));
}

function setSub(want, rowId) {
  const row = want ? rowId || null : null;
  if (subSent === want && subRowSent === row) return;
  subSent = want;
  subRowSent = row;
  api.menuSub(want, rowId);
}

// la souris quitte le menu : fermeture après un court délai ; elle revient : annulé
document.documentElement.addEventListener('mouseleave', () => {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => api.menuClose(), CLOSE_DELAY);
});
document.documentElement.addEventListener('mouseenter', () => clearTimeout(closeTimer));

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') api.menuClose();
});
// clic droit dans le menu : pas de menu natif, et on ne ferme pas
document.addEventListener('contextmenu', (e) => e.preventDefault());

const adopt = (m) => { applyTheme(m.theme, m.accent); M = m; subSent = !!m.sub; subRowSent = m.sub ? m.subRow || null : null; render(); };
api.onMenu(adopt);
api.menuGet().then((m) => { if (m) adopt(m); });
