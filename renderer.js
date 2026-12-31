'use strict';

/* Page du shell : en-têtes des panneaux + séparateurs glissables.
   (le volet des comptes est dans sidebar.html, le menu clic droit dans menu.html) */
const heads = $('heads');
const splitsEl = $('splits');

let S = null;
let lastSig = '';

/* ---------------- en-têtes ---------------- */
function renderHeads() {
  const n = S.slots.length;
  heads.replaceChildren(...S.cells.map((c, i) => {
    const acc = S.accounts.find((a) => a.id === S.slots[i]);
    const asleep = !!(S.asleep && S.asleep[i]);
    const zoom = (S.zooms && S.zooms[i]) || 0;
    const pinned = !!(S.pins && S.pins[i]);
    if (!c.w) return null;                                  // mode focus : les autres panneaux sont cachés
    const el = h('div', {
      class: 'head' + (i === S.focus ? ' focus' : ''),
      onclick: () => api.focusPane(i),
      // clic droit : petit menu « Déplacer vers » posé sous le curseur
      oncontextmenu: (e) => { e.preventDefault(); api.openMenu(i, e.clientX, e.clientY); },
    },
    h('span', { class: 'dot' + (S.busy && S.busy[i] ? ' busy' : ''), style: acc && acc.color ? `--c:${acc.color}` : '',
      title: S.busy && S.busy[i] ? 'Claude est en train de répondre' : '' }),
    h('span', { class: 'hname' + (acc ? '' : ' empty') + (asleep ? ' asleep' : '') }, acc ? acc.name : 'Aucun compte – choisis-en un dans le volet'),
    asleep ? h('span', { class: 'tag', title: 'Page déchargée pour libérer la RAM — clique pour réveiller' }, 'en veille') : null,
    h('span', { class: 'sp' }),
    zoom ? h('button', { class: 'zoom', title: 'Zoom du panneau (Ctrl + molette) — clic : revenir à 100 %',
      onclick: (e) => { e.stopPropagation(); api.zoomPane(i, 'reset'); } }, `${Math.round(1.2 ** zoom * 100)} %`) : null,
    acc ? iconBtn('pin', pinned ? 'Épinglé : ne part jamais en veille — clic pour détacher · Ctrl+Maj+P' : 'Épingler : ce panneau ne part jamais en veille · Ctrl+Maj+P', () => api.pinPane(i), pinned ? 'on' : '') : null,
    n > 1 ? iconBtn(S.focusMode ? 'minimize-2' : 'maximize-2', S.focusMode ? 'Revenir à la grille · Ctrl+Maj+Entrée' : 'Agrandir ce panneau (mode focus) · Ctrl+Maj+Entrée', () => api.toggleFocus(), S.focusMode ? 'on' : '') : null,
    acc && asleep ? iconBtn('play', 'Réveiller ce panneau', () => api.wakePane(i)) : null,
    acc && !asleep ? iconBtn('moon', 'Mettre ce panneau en veille (libère la RAM) · Ctrl+Maj+M', () => api.sleepPane(i)) : null,
    acc && n > 1 ? iconBtn('external-link', 'Sortir dans une nouvelle fenêtre', () => api.detachPane(i)) : null,
    n > 1 ? iconBtn('x', 'Fermer ce panneau', () => api.closePane(i)) : null);
    Object.assign(el.style, { left: c.x + 'px', top: c.y + 'px', width: c.w + 'px', height: S.headH + 'px' });
    return el;
  }).filter(Boolean), ...emptyBodies());
}

/* Un panneau vide n'a pas de page Claude pour recevoir le focus : on pose une zone cliquable sous son en-tête. */
function emptyBodies() {
  return S.cells.map((c, i) => {
    if (S.slots[i] || !c.w) return null;
    const el = h('div', { class: 'empty-body', onclick: () => api.focusPane(i) });
    Object.assign(el.style, { left: c.x + 'px', top: (c.y + S.headH) + 'px', width: c.w + 'px', height: Math.max(0, c.h - S.headH) + 'px' });
    return el;
  }).filter(Boolean);
}

/* ---------------- séparateurs (redimensionnement) ----------------
   Les poignées sont des éléments PERSISTANTS (jamais reconstruits) : on ne fait que
   mettre à jour leur position, sinon la capture du pointeur serait perdue en plein glissement.
   Le pointeur est « capturé » : le glissement continue de fonctionner par-dessus les pages Claude. */
const splitEls = new Map();
let dragging = null;       // id du séparateur en cours de déplacement
let pending = null;        // dernière position à envoyer (au plus un envoi par image)
let raf = 0;

function flushMove() {
  raf = 0;
  if (pending) {
    api.splitMove(pending.id, pending.x, pending.y);
    pending = null;
  }
}

function makeSplit(id) {
  const el = h('div', { class: 'split' });

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    dragging = id;
    el.classList.add('drag');
    api.splitStart(id, e.altKey);
  });

  el.addEventListener('pointermove', (e) => {
    if (dragging !== id) return;
    pending = { id, x: e.clientX, y: e.clientY };
    if (!raf) raf = requestAnimationFrame(flushMove);
  });

  const end = () => {
    if (dragging !== id) return;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    flushMove();
    dragging = null;
    el.classList.remove('drag');
    api.splitEnd();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);

  el.addEventListener('dblclick', () => api.splitReset(id));
  return el;
}

function syncSplits() {
  const seen = new Set();
  for (const d of S.dividers || []) {
    seen.add(d.id);
    let el = splitEls.get(d.id);
    if (!el) {
      el = makeSplit(d.id);
      splitEls.set(d.id, el);
      splitsEl.append(el);
    }
    el.className = 'split ' + d.axis + (dragging === d.id ? ' drag' : '');
    el.title = 'Glisser pour redimensionner · double-clic : 50/50'
      + (d.axis === 'v' && S.slots.length === 4 ? ' · Alt : haut et bas séparément' : '');
    Object.assign(el.style, {
      left: d.x + 'px', top: d.y + 'px', width: d.w + 'px', height: d.h + 'px',
    });
  }
  for (const [id, el] of splitEls) {
    if (seen.has(id)) continue;
    if (dragging === id) dragging = null;
    el.remove();
    splitEls.delete(id);
  }
}

/* ---------------- barre « envoyer à plusieurs panneaux » ---------------- */
const castEl = $('cast');
const castText = $('castText');
$('castClose').append(icon('x', 15));
$('castSend').append(icon('send', 15), ' Envoyer');
let castWasOpen = false;
const CAST_LABEL = {
  wait: ['envoi…', ''], sent: ['✓ envoyé', 'sent'], draft: ['brouillon présent', 'bad'], noeditor: ['saisie introuvable', 'bad'],
  nobutton: ['texte saisi, envoi manuel', 'bad'], page: ['pas une page Claude', 'bad'], closed: ['fermé', 'bad'], error: ['échec', 'bad'],
};

function renderCast() {
  const c = S.cast;
  castEl.hidden = !c;
  if (!c) { castWasOpen = false; return; }
  Object.assign(castEl.style, { left: S.barW + 'px', height: c.h + 'px' });
  const chips = [];
  S.slots.forEach((id, i) => {
    const acc = S.accounts.find((a) => a.id === id);
    if (!acc) return;
    const st = c.status[i] ? (CAST_LABEL[c.status[i]] || [c.status[i], 'bad']) : null;
    chips.push(h('button', {
      class: 'chip' + (c.targets[i] ? ' on' : ''), title: `Panneau ${i + 1} : ${c.targets[i] ? 'inclus' : 'exclu'} — clic pour changer`,
      onclick: () => api.castTarget(i, !c.targets[i]),
    }, h('span', { class: 'cd', style: acc.color ? `--c:${acc.color}` : '' }), h('span', { class: 'nm' }, acc.name),
    st ? h('span', { class: 'st ' + st[1] }, st[0]) : null));
  });
  $('castChips').replaceChildren(...chips);
  const n = c.targets.filter(Boolean).length;
  $('castSend').disabled = c.busy || n === 0;
  if (!castWasOpen) { castWasOpen = true; setTimeout(() => castText.focus(), 0); }
}

function sendCast() {
  const t = castText.value;
  if (!t.trim() || !S.cast || S.cast.busy) return;
  api.castSend(t, $('castReplace').checked);
  castText.value = '';
}
$('castSend').addEventListener('click', sendCast);
$('castClose').addEventListener('click', () => api.castToggle());
castText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCast(); }
  if (e.key === 'Escape') api.castToggle();
});

function render() {
  if (!S) return;
  applyTheme(S.theme, S.settings && S.settings.accent);
  syncSplits();
  renderCast();
  // inutile de tout reconstruire quand seul l'état du survol du volet a changé
  const sig = JSON.stringify([S.accounts, S.slots, S.focus, S.cells, S.headH, S.asleep, S.busy, S.zooms, S.pins, S.focusMode]);
  if (sig === lastSig) return;
  lastSig = sig;
  renderHeads();
}

// si la fenêtre perd le focus en plein glissement, on le termine proprement
window.addEventListener('blur', () => {
  if (dragging === null) return;
  const el = splitEls.get(dragging);
  if (el) el.dispatchEvent(new Event('lostpointercapture'));
});

api.onState((s) => { S = s; render(); });
api.getState().then((s) => { if (s) { S = s; render(); } });
