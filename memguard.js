'use strict';

/* Garde-fou mémoire. Sous Windows on charge memguard.node (Rust, lit la RAM via Win32 et suit les
   fenêtres) ; ailleurs, ou si le .node est absent, une version JavaScript applique EXACTEMENT la même
   politique avec os.freemem() / app.getAppMetrics().

   Politique : aucune limite fixe (ni Go, ni nombre de fenêtres). L'app peut grossir tant qu'il reste
   une RÉSERVE de RAM libre pour le système :
     réserve = max(RAM totale × fraction, plancher)     (défaut 15 %, au moins 2 Go, au plus 50 % de la RAM)
     plafond de l'app = RAM libre + RAM déjà prise par l'app − réserve
   Une nouvelle fenêtre est refusée si, sa part estimée ajoutée, la RAM libre passerait sous la réserve.
   Seule la nouvelle fenêtre est refusée : les autres ne sont jamais fermées. */

const os = require('os');
const MB = 1024 * 1024;
const GB = 1024 * MB;
const EST_MIN = 300 * MB;
const EST_MAX = GB;

let native = null;
if (process.platform === 'win32') {
  try { native = require('./memguard.node'); } catch { native = null; }
}

const limits = { frac: 0.15, floor: 2 * GB };

/* ---- version JavaScript (même politique que policy.rs) ---- */
const tracked = [];                                   // fenêtres suivies (version JS)
const liveTracked = () => {
  for (let i = tracked.length - 1; i >= 0; i -= 1) {
    let dead = true;
    try { dead = tracked[i].isDestroyed(); } catch { /* ignore */ }
    if (dead) tracked.splice(i, 1);
  }
  return tracked.length;
};

function appPrivate() {
  try {
    const { app } = require('electron');
    return app.getAppMetrics().reduce((s, m) => s + (((m.memory && (m.memory.privateBytes || m.memory.workingSetSize)) || 0) * 1024), 0);
  } catch { return 0; }
}

const reserveOf = (total) => Math.min(Math.max(Math.floor(total / 1000) * Math.round(limits.frac * 1000), limits.floor), Math.floor(total / 2));
const estimateOf = (priv, n) => Math.min(Math.max(Math.floor(priv / Math.max(n, 1)), EST_MIN), EST_MAX);

function jsCheck() {
  const total = os.totalmem();
  const avail = os.freemem();
  const priv = appPrivate();
  const windows = liveTracked();
  const reserve = reserveOf(total);
  const estimate = estimateOf(priv, windows);
  return {
    ok: total === 0 || windows === 0 || avail >= reserve + estimate,
    totalRam: total, availRam: avail, appPrivate: priv, reserve,
    budget: Math.max(avail + priv - reserve, 0), estimate, windows,
  };
}

function jsGuard(win) {
  const n = liveTracked();
  if (tracked.includes(win)) return true;
  const total = os.totalmem();
  if (total === 0 || n === 0 || os.freemem() >= reserveOf(total)) { tracked.push(win); return true; }
  return false;
}

/* ---- API commune ---- */
function setLimits(frac, floor) {
  if (typeof frac === 'number' && frac >= 0 && frac <= 0.9) limits.frac = frac;
  if (typeof floor === 'number' && floor >= 0) limits.floor = floor;
  if (native) { try { native.setLimits(limits.frac, limits.floor); } catch { /* ignore */ } }
}

/* { ok, totalRam, availRam, appPrivate, reserve, budget, estimate, windows } */
function check() {
  if (native) { try { return native.check(); } catch { /* repli JS */ } }
  return jsCheck();
}

/* true = fenêtre acceptée (suivie). false = refusée : l'appelant ferme CETTE fenêtre seulement. */
function guard(win) {
  if (native) {
    try { return native.guard(win.getNativeWindowHandle()); } catch { /* repli JS */ }
  }
  return jsGuard(win);
}

/* Chiffres pour l'affichage : { appUsed, total, avail, reserve, budget } (octets) */
function info() {
  if (native) {
    try {
      const m = native.getMemory();
      if (m && m.totalRam) {
        return { appUsed: m.electronPrivate, total: m.totalRam, avail: m.availRam, reserve: m.reserve, budget: m.budget };
      }
    } catch { /* repli JS */ }
  }
  const c = jsCheck();
  return { appUsed: c.appPrivate, total: c.totalRam, avail: c.availRam, reserve: c.reserve, budget: c.budget };
}

module.exports = { setLimits, check, guard, info, isNative: () => !!native, MB, GB };
