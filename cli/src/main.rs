mod app;
mod cdp;
mod chat;
mod install;
mod js;
mod ui;
mod win;

use cdp::{Res, Target};
use std::env;
use std::io;
use std::process::ExitCode;

const DEFAULT_PORT: u16 = 9333;

const USAGE: &str = "claudemlt — parle avec Claude depuis le terminal (via Claude Multi, en arrière-plan)

USAGE
  claudemlt                    discussion interactive
  claudemlt ask <message>      envoie un message, affiche la réponse, quitte
  claudemlt panes              liste les panneaux Claude ouverts
  claudemlt start              démarre Claude Multi en arrière-plan
  claudemlt install            installe claudemlt dans le PATH

OPTIONS
  -p, --pane N                 panneau (compte) à utiliser, 1 par défaut
  -P, --port N                 port de contrôle (défaut 9333, ou variable CLAUDEMLT_PORT)
  -h, --help                   aide

VARIABLE
  CLAUDEMLT_APP                chemin de Claude Multi.exe si l'app n'est pas installée par défaut";

struct Opts {
    port: u16,
    pane: usize,
    rest: Vec<String>,
}

fn parse_args() -> Result<Opts, String> {
    let mut port = env::var("CLAUDEMLT_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT);
    let mut pane = 1usize;
    let mut rest = Vec::new();
    let mut it = env::args().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "-h" | "--help" => rest.insert(0, "help".to_string()),
            "-V" | "--version" => rest.insert(0, "version".to_string()),
            "-p" | "--pane" => {
                pane = it.next().and_then(|v| v.parse().ok()).filter(|n| *n >= 1).ok_or("--pane attend un numéro ≥ 1")?;
            }
            "-P" | "--port" => {
                port = it.next().and_then(|v| v.parse().ok()).ok_or("--port attend un numéro de port")?;
            }
            _ => rest.push(a),
        }
    }
    Ok(Opts { port, pane, rest })
}

/// Démarre l'app si besoin et renvoie les panneaux Claude + l'index choisi.
fn open_panes(o: &Opts) -> Res<(Vec<Target>, usize)> {
    app::ensure(o.port)?;
    let mut targets = cdp::claude_targets(o.port)?;
    // l'app vient de démarrer : les pages claude.ai mettent un instant à apparaître
    for _ in 0..20 {
        if !targets.is_empty() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
        targets = cdp::claude_targets(o.port)?;
    }
    if targets.is_empty() {
        return Err("aucun panneau Claude actif : ouvre un compte dans Claude Multi (ou réveille un panneau en veille).".into());
    }
    if o.pane > targets.len() {
        return Err(format!("panneau {} inexistant ({} ouvert(s), voir `claudemlt panes`)", o.pane, targets.len()).into());
    }
    let idx = o.pane - 1;
    Ok((targets, idx))
}

fn run() -> Res<()> {
    let o = parse_args()?;
    let cmd = o.rest.first().map(String::as_str).unwrap_or("chat");
    match cmd {
        "help" => println!("{USAGE}"),
        "version" => println!("claudemlt {}", env!("CARGO_PKG_VERSION")),
        "install" => install::run()?,
        "start" => {
            app::ensure(o.port)?;
            println!("Claude Multi tourne en arrière-plan (port de contrôle {}).", o.port);
        }
        "panes" => {
            let (targets, idx) = open_panes(&o)?;
            for (i, t) in targets.iter().enumerate() {
                let mark = if i == idx { "›" } else { " " };
                println!("{mark} {}) {}  {}", i + 1, if t.title.is_empty() { "Claude" } else { &t.title }, t.url);
            }
        }
        "ask" => {
            let msg = o.rest[1..].join(" ");
            if msg.trim().is_empty() {
                return Err("usage : claudemlt ask <message>".into());
            }
            let (targets, idx) = open_panes(&o)?;
            let mut client = chat::connect_pane(&targets[idx])?;
            chat::ask(&mut client, &msg, &mut io::stdout())?;
        }
        "chat" => {
            let (targets, idx) = open_panes(&o)?;
            chat::repl(o.port, targets, idx)?;
        }
        other => return Err(format!("commande inconnue : {other}\n\n{USAGE}").into()),
    }
    Ok(())
}

fn main() -> ExitCode {
    ui::init();
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            ui::error(&format!("erreur : {e}"));
            ExitCode::FAILURE
        }
    }
}
