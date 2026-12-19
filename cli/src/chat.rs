//! Envoi d'un message à un panneau Claude, lecture de la réponse en direct, boucle interactive.

use crate::cdp::{self, Client, Res, Target};
use crate::js;
use crate::ui::{self, paint};
use serde_json::json;
use std::io::{self, BufRead, Write};
use std::thread::sleep;
use std::time::{Duration, Instant};

struct PageState {
    count: u64,
    text: String,
    busy: bool,
}

fn read_state(c: &mut Client) -> Res<PageState> {
    let v = c.eval(js::STATE)?;
    Ok(PageState {
        count: v["count"].as_u64().unwrap_or(0),
        text: v["text"].as_str().unwrap_or("").to_string(),
        busy: v["busy"].as_bool().unwrap_or(false),
    })
}

/// Longueur (en octets) du début commun de deux textes, toujours sur une frontière de caractère.
fn common_prefix(a: &str, b: &str) -> usize {
    let mut n = 0;
    for ((i, ca), cb) in a.char_indices().zip(b.chars()) {
        if ca != cb {
            return i;
        }
        n = i + ca.len_utf8();
    }
    n
}

pub fn connect_pane(t: &Target) -> Res<Client> {
    let mut c = Client::connect(&t.ws_url)?;
    // la fenêtre est cachée / sans focus : on fait croire à la page qu'elle est active
    let _ = c.call("Emulation.setFocusEmulationEnabled", json!({ "enabled": true }));
    Ok(c)
}

fn send(c: &mut Client, text: &str) -> Res<()> {
    let script = js::send_script(text);
    for attempt in 0..10 {
        let r = c.eval(&script)?;
        match r.as_str().unwrap_or("error") {
            "sent" => return Ok(()),
            "noeditor" | "nobutton" if attempt < 9 => sleep(Duration::from_secs(1)),
            "noeditor" => return Err("zone de saisie introuvable (page pas chargée, ou compte non connecté ?)".into()),
            "nobutton" => return Err("bouton d'envoi introuvable".into()),
            other => return Err(format!("envoi impossible ({other})").into()),
        }
    }
    Err("envoi impossible".into())
}

/// Envoie `text` puis écrit la réponse de Claude dans `out` au fur et à mesure.
pub fn ask(c: &mut Client, text: &str, out: &mut impl Write) -> Res<()> {
    let before = read_state(c)?;
    send(c, text)?;

    let t0 = Instant::now();
    let mut printed = String::new();
    let mut last_text = String::new();
    let mut started = false;
    let mut stable = 0u32;

    loop {
        sleep(Duration::from_millis(300));
        let st = read_state(c)?;
        let is_new = st.count > before.count || (st.count == before.count && !st.text.is_empty() && st.text != before.text);
        if is_new || st.busy {
            started = true;
        }
        if started && is_new && st.text != printed {
            let i = common_prefix(&printed, &st.text);
            write!(out, "{}", &st.text[i..])?;
            out.flush()?;
            printed = st.text.clone();
        }
        if started && is_new && !st.busy && !st.text.is_empty() {
            stable = if st.text == last_text { stable + 1 } else { 0 };
            if stable >= 4 {
                break; // ~1,2 s sans changement et plus de « Arrêter » : la réponse est finie
            }
        } else {
            stable = 0;
        }
        last_text = st.text;

        if !started && t0.elapsed() > Duration::from_secs(30) {
            return Err("Claude n'a pas commencé à répondre (message envoyé ?)".into());
        }
        if t0.elapsed() > Duration::from_secs(900) {
            return Err("délai dépassé (15 min)".into());
        }
    }
    writeln!(out)?;
    Ok(())
}

fn print_panes(targets: &[Target], current: usize) {
    for (i, t) in targets.iter().enumerate() {
        let mark = if i == current { "›" } else { " " };
        let title = if t.title.is_empty() { "Claude" } else { &t.title };
        println!("  {mark} {}) {title}  {}", i + 1, paint("2", &t.url));
    }
}

fn new_chat(c: &mut Client) -> Res<()> {
    c.call("Page.navigate", json!({ "url": "https://claude.ai/new" }))?;
    sleep(Duration::from_millis(2500));
    Ok(())
}

const HELP: &str = "  /new       nouvelle conversation\n  /panes     liste des panneaux Claude\n  /use N     changer de panneau (compte)\n  /help      cette aide\n  /quit      quitter";

/// Boucle interactive : tu tapes, Claude répond.
pub fn repl(port: u16, mut targets: Vec<Target>, mut idx: usize) -> Res<()> {
    let mut client = connect_pane(&targets[idx])?;
    println!("{}", paint("1", "claudemlt — Claude Multi dans ton terminal"));
    println!("Panneau {}/{} — {}   {}", idx + 1, targets.len(), targets[idx].url, paint("2", "(/help pour les commandes)"));

    let stdin = io::stdin();
    let mut out = io::stdout();
    loop {
        print!("\n{} ", paint("36;1", "toi ›"));
        out.flush()?;
        let mut line = String::new();
        if stdin.lock().read_line(&mut line)? == 0 {
            break;
        }
        let line = line.trim();
        if line.is_empty() {
            continue;
        }

        if let Some(cmd) = line.strip_prefix('/') {
            let mut it = cmd.split_whitespace();
            match it.next().unwrap_or("") {
                "quit" | "exit" | "q" => break,
                "help" | "h" | "?" => println!("{HELP}"),
                "new" | "n" => match new_chat(&mut client) {
                    Ok(()) => println!("{}", paint("2", "nouvelle conversation")),
                    Err(e) => ui::error(&e.to_string()),
                },
                "panes" | "p" => {
                    if let Ok(t) = cdp::claude_targets(port) {
                        if !t.is_empty() {
                            targets = t;
                            idx = idx.min(targets.len() - 1);
                        }
                    }
                    print_panes(&targets, idx);
                }
                "use" | "u" => match it.next().and_then(|n| n.parse::<usize>().ok()) {
                    Some(n) if n >= 1 && n <= targets.len() => match connect_pane(&targets[n - 1]) {
                        Ok(c) => {
                            client = c;
                            idx = n - 1;
                            println!("{}", paint("2", &format!("panneau {n} : {}", targets[idx].url)));
                        }
                        Err(e) => ui::error(&e.to_string()),
                    },
                    _ => ui::error("usage : /use N   (voir /panes)"),
                },
                other => ui::error(&format!("commande inconnue : /{other}  (/help)")),
            }
            continue;
        }

        print!("\n{} ", paint("33;1", "claude ›"));
        out.flush()?;
        if let Err(e) = ask(&mut client, line, &mut out) {
            println!();
            ui::error(&e.to_string());
            // la page a pu être rechargée : on se reconnecte pour le prochain message
            if let Ok(t) = cdp::claude_targets(port) {
                if !t.is_empty() {
                    targets = t;
                    idx = idx.min(targets.len() - 1);
                    if let Ok(c) = connect_pane(&targets[idx]) {
                        client = c;
                    }
                }
            }
        }
    }
    Ok(())
}
