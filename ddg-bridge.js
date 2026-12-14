'use strict';
/* Pont « extension DuckDuckGo » pour la fenêtre de connexion (et elle seule).
   La page duckduckgo.com/email refuse de fonctionner sans l'extension : elle attend que celle-ci lui parle par
   window.postMessage. Ce script reproduit la même poignée de main que l'extension officielle :
     app  → page : { isApp:false } puis { signMeIn:true }
     page → app  : { addUserData:{ token, userName, cohort } }   (après la connexion de l'utilisateur)
     app  → page : { deviceSignedIn:{ value:true, … } }
   Le jeton est transmis au processus principal ; il n'est jamais écrit dans la page. */
const { ipcRenderer } = require('electron');

const ok = () => {
  try { return window.location.origin === 'https://duckduckgo.com' && window.location.pathname.startsWith('/email'); } catch { return false; }
};

if (ok()) {
  const post = (m) => { try { window.postMessage(m, window.origin); } catch { /* ignore */ } };
  const CAPS = { addUserData: true, getUserData: true, removeUserData: true };
  let adopted = false;
  let timer = null;

  const signedIn = (userName, shouldLog) => post({
    deviceSignedIn: { value: true, shouldLog: !!shouldLog, userData: { userName, nextAlias: '' }, capabilities: CAPS },
  });

  const start = async () => {
    post({ isApp: false });
    let st = null;
    try { st = await ipcRenderer.invoke('duckbridge:state'); } catch { /* ignore */ }
    if (st && st.signedIn) { adopted = true; signedIn(st.userName, false); return; }
    let tries = 0;
    timer = setInterval(() => {
      if (adopted || tries++ > 200) { clearInterval(timer); return; }
      post({ signMeIn: true });
    }, 1500);
    post({ signMeIn: true });
  };

  window.addEventListener('message', async (e) => {
    if (e.origin !== window.origin || !e.data || typeof e.data !== 'object') return;
    const d = e.data;
    if (d.addUserData && typeof d.addUserData === 'object' && !adopted) {
      const { token, userName } = d.addUserData;
      if (typeof token !== 'string' || typeof userName !== 'string') return;
      let r = null;
      try { r = await ipcRenderer.invoke('duckbridge:user', { token, userName }); } catch { /* ignore */ }
      if (r && r.ok) { adopted = true; clearInterval(timer); signedIn(userName, true); }
    }
    if (d.removeUserData) {
      try { await ipcRenderer.invoke('duckbridge:logout'); } catch { /* ignore */ }
      adopted = false;
      post({ deviceSignedIn: { value: false } });
    }
  });

  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start);
}
