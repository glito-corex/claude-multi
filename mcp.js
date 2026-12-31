'use strict';

/* MCP : lance Desktop Commander (mode « remote ») avec l'app.
   Ce fichier n'est chargé (require) QUE si le réglage « Desktop Commander » est sur ON : sur OFF, il n'existe
   pour l'app ni en mémoire ni en exécution, et aucun processus n'est lancé.

   Commande lancée (la même que desktop-commander-remote.bat) :
     npx --yes @wonderwhy-er/desktop-commander@latest remote
   Le processus est caché, rattaché à l'app : il est arrêté (avec tous ses sous-processus) au passage sur OFF
   et à la fermeture de l'app. */
const { spawn, execFile, spawnSync } = require('child_process');

const IS_WIN = process.platform === 'win32';
const PKG = '@wonderwhy-er/desktop-commander@latest';
const LOG_MAX = 40;           // lignes gardées pour l'affichage
const LINE_MAX = 300;         // longueur max d'une ligne gardée
const UP_AFTER_MS = 4000;     // vivant depuis 4 s sans être mort = « en marche »
const RESTART_MAX = 3;        // relances automatiques max…
const RESTART_WINDOW_MS = 60000;   // …dans cette fenêtre de temps

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

function create(ctx) {
  const onChange = typeof ctx.onChange === 'function' ? ctx.onChange : () => {};

  let child = null;
  let state = 'stopped';      // stopped | starting | running | external | error
  let message = '';
  let since = 0;
  let wanted = false;         // l'utilisateur veut qu'il tourne (ON)
  let gen = 0;                // invalide les callbacks d'un lancement périmé
  let upTimer = null;
  let retryTimer = null;
  let restarts = [];
  const log = [];

  const set = (s, m = '') => {
    state = s;
    message = m;
    since = Date.now();
    onChange();
  };

  function pushLog(chunk) {
    const lines = String(chunk).replace(ANSI, '').split(/\r?\n/);
    let added = false;
    for (const raw of lines) {
      const l = raw.replace(/\s+$/, '');
      if (!l.trim()) continue;
      log.push(l.length > LINE_MAX ? l.slice(0, LINE_MAX) + '…' : l);
      added = true;
    }
    while (log.length > LOG_MAX) log.shift();
    if (added) onChange();
  }

  /* Une instance de Desktop Commander tourne-t-elle déjà (lancée à la main, par remote-bridge.exe…) ?
     On n'en lance pas une deuxième (deux agents pour la même machine se marcheraient dessus),
     et on ne touche JAMAIS à une instance qui n'est pas la nôtre. */
  function findExternal() {
    return new Promise((resolve) => {
      if (!IS_WIN) { resolve(false); return; }
      const mine = child && child.pid ? child.pid : 0;
      const script = "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'remote-bridge.exe' -or ($_.CommandLine -match 'desktop-commander' -and $_.CommandLine -match '\\bremote\\b') } | Select-Object -ExpandProperty ProcessId";
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { windowsHide: true, timeout: 10000 }, (err, out) => {
          if (err) { resolve(false); return; }                      // doute : on lance quand même
          const pids = String(out).split(/\s+/).map(Number).filter((n) => n > 0 && n !== mine);
          resolve(pids.length > 0);
        });
    });
  }

  function launch() {
    const my = ++gen;
    log.length = 0;
    set('starting', 'Démarrage de Desktop Commander…');
    let p;
    try {
      if (IS_WIN) {
        // même chose que remote-bridge : UTF-8, sortie d'erreur fusionnée, fenêtre cachée
        p = spawn('cmd.exe', ['/D', '/S', '/C', `"chcp 65001>nul & npx --yes ${PKG} remote 2>&1"`], {
          windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
      } else {
        p = spawn('sh', ['-c', `npx --yes ${PKG} remote 2>&1`], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      }
    } catch (e) {
      set('error', `Impossible de lancer npx : ${e && e.message ? e.message : e}`);
      return;
    }
    child = p;
    p.stdout.on('data', (d) => { if (gen === my) pushLog(d); });
    p.stderr.on('data', (d) => { if (gen === my) pushLog(d); });
    p.on('error', (e) => {
      if (gen !== my) return;
      child = null;
      set('error', `Impossible de lancer npx : ${e && e.message ? e.message : e}. Node.js est-il installé ?`);
    });
    p.on('exit', (code) => {
      if (gen !== my) return;                                       // arrêt voulu ou lancement périmé
      clearTimeout(upTimer);
      child = null;
      if (!wanted) { set('stopped', ''); return; }
      const now = Date.now();
      restarts = restarts.filter((t) => now - t < RESTART_WINDOW_MS);
      if (restarts.length >= RESTART_MAX) {
        set('error', `Desktop Commander s'arrête en boucle (code ${code}). Voir le journal ci-dessous.`);
        return;
      }
      restarts.push(now);
      set('starting', `Arrêté (code ${code}), nouvelle tentative…`);
      retryTimer = setTimeout(() => { retryTimer = null; if (wanted && gen === my && !child) launch(); }, 3000);
    });
    upTimer = setTimeout(() => { if (gen === my && child && state === 'starting') set('running', ''); }, UP_AFTER_MS);
  }

  async function start() {
    if (wanted && (child || state === 'starting')) return;
    wanted = true;
    restarts = [];
    const myGen = gen;
    set('starting', 'Vérification…');
    if (await findExternal()) {
      if (!wanted || gen !== myGen) return;
      set('external', 'Desktop Commander tourne déjà sur cette machine (lancé en dehors de l\'app) : l\'app n\'en lance pas un deuxième.');
      return;
    }
    if (!wanted || gen !== myGen) return;
    launch();
  }

  /* Arrête notre processus ET tous ses sous-processus (cmd → npx → node…). */
  function killTree(p) {
    if (!p || !p.pid) return Promise.resolve();
    return new Promise((resolve) => {
      if (IS_WIN) {
        execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }, () => resolve());
      } else {
        try { process.kill(-p.pid, 'SIGTERM'); } catch { try { p.kill('SIGTERM'); } catch { /* ignore */ } }
        resolve();
      }
    });
  }

  async function stop() {
    wanted = false;
    gen += 1;                                                       // les callbacks du lancement en cours deviennent sans effet
    clearTimeout(upTimer);
    clearTimeout(retryTimer);
    retryTimer = null;
    const p = child;
    child = null;
    await killTree(p);
    if (!wanted) set('stopped', '');                                // (remis sur ON pendant l'arrêt : on ne l'écrase pas)
  }

  /* Fermeture de l'app : synchrone, pour que rien ne reste derrière. */
  function stopSync() {
    wanted = false;
    gen += 1;
    clearTimeout(upTimer);
    clearTimeout(retryTimer);
    const p = child;
    child = null;
    if (!p || !p.pid) return;
    try {
      if (IS_WIN) spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, timeout: 4000 });
      else process.kill(-p.pid, 'SIGTERM');
    } catch { /* ignore */ }
  }

  async function restart() {
    await stop();
    return start();
  }

  const status = () => ({ state, message, since, pid: child && child.pid ? child.pid : 0, log: [...log] });

  return { start, stop, stopSync, restart, status };
}

module.exports = { create };
