//! Code JavaScript injecté dans les pages claude.ai.
//! Mêmes repères que main.js de l'app (zone de saisie, bouton d'envoi, état « en train de répondre ») :
//! à ajuster ici si claude.ai change son interface.

const FINDERS: &str = r##"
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
    text.split('\n').forEach((line, i) => { if (i) document.execCommand('insertLineBreak'); if (line) document.execCommand('insertText', false, line); });
  };
"##;

const SEND_BODY: &str = r##"
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ed = pickEditor();
  if (!ed) return 'noeditor';
  const had = editorText(ed).trim();
  typeInto(ed, TEXT, !!had);
  const sel = 'button[aria-label="Send message"], button[aria-label="Send Message"], button[aria-label="Envoyer le message"], button[aria-label="Envoyer un message"], button[data-testid="send-button"]';
  for (let k = 0; k < 25; k++) {
    await wait(120);
    const b = document.querySelector(sel);
    if (b && !b.disabled && b.getAttribute('aria-disabled') !== 'true') { b.click(); return 'sent'; }
  }
  return 'nobutton';
"##;

/// Écrit `text` dans la zone de saisie (en remplaçant un éventuel brouillon) et clique sur « Envoyer ».
/// Renvoie 'sent', 'noeditor', 'nobutton' ou 'error'.
pub fn send_script(text: &str) -> String {
    let t = serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
    format!(
        "(async () => {{ try {{ {FINDERS}\n const TEXT = {t};\n {SEND_BODY} }} catch (e) {{ return 'error'; }} }})()"
    )
}

/// Lit la conversation : nombre de messages de Claude, texte du dernier, et s'il est encore en train d'écrire.
pub const STATE: &str = r##"(() => { try {
  let els = [...document.querySelectorAll('[data-is-streaming]')];
  if (!els.length) els = [...document.querySelectorAll('.font-claude-response, [data-testid="assistant-message"]')];
  const last = els[els.length - 1];
  let text = '';
  if (last) { const r = last.querySelector('.font-claude-response') || last; text = r.innerText || ''; }
  const busy = !!document.querySelector('[data-is-streaming="true"], button[aria-label="Stop response"], button[aria-label="Arrêter la réponse"], button[aria-label^="Stop"], button[aria-label^="Arrêter"]');
  return { count: els.length, text, busy };
} catch (e) { return { count: 0, text: '', busy: false }; } })()"##;
