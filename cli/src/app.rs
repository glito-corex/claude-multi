//! Lancement de Claude Multi en arrière-plan, avec le port de contrôle DevTools ouvert.
//! L'app n'est jamais modifiée : on la démarre simplement avec `--remote-debugging-port`.

use crate::cdp::{self, Res};
use std::env;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::thread::sleep;
use std::time::{Duration, Instant};

const EXE_NAME: &str = "Claude Multi.exe";

fn exe_path() -> Option<PathBuf> {
    if let Ok(p) = env::var("CLAUDEMLT_APP") {
        let p = PathBuf::from(p);
        if p.is_file() {
            return Some(p);
        }
    }
    let dirs = [env::var("LOCALAPPDATA").ok().map(|d| PathBuf::from(d).join("Programs")), env::var("ProgramFiles").ok().map(PathBuf::from)];
    dirs.into_iter()
        .flatten()
        .map(|d| d.join("Claude Multi").join(EXE_NAME))
        .find(|p| p.is_file())
}

fn is_running() -> bool {
    Command::new("tasklist")
        .args(["/FI", &format!("IMAGENAME eq {EXE_NAME}"), "/FO", "CSV", "/NH"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains(EXE_NAME))
        .unwrap_or(false)
}

fn control_port_up(port: u16) -> bool {
    cdp::http_get(port, "/json/version").is_ok()
}

/// S'assure que Claude Multi tourne avec le port de contrôle ouvert ; le démarre (caché) sinon.
pub fn ensure(port: u16) -> Res<()> {
    if control_port_up(port) {
        return Ok(());
    }
    if is_running() {
        return Err(format!(
            "Claude Multi tourne déjà, mais sans le port de contrôle ({port}).\n\
             Quitte-le (icône près de l'horloge › Quitter), puis relance claudemlt : \
             il le redémarrera tout seul en arrière-plan."
        )
        .into());
    }
    let exe = exe_path().ok_or(
        "Claude Multi introuvable. Indique son chemin avec la variable CLAUDEMLT_APP \
         (ex. set CLAUDEMLT_APP=C:\\...\\Claude Multi.exe).",
    )?;

    let mut cmd = Command::new(&exe);
    cmd.arg("--hidden")
        .arg(format!("--remote-debugging-port={port}"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP : l'app survit à la fermeture du terminal
        cmd.creation_flags(0x0000_0008 | 0x0000_0200);
    }
    let child = cmd.spawn()?;
    let pid = child.id();

    // On cache la fenêtre dès qu'elle apparaît : l'app reste en arrière-plan, sans rien d'affiché.
    let start = Instant::now();
    let mut first_hidden: Option<Instant> = None;
    let mut up = false;
    let mut tick = 0u32;
    while start.elapsed() < Duration::from_secs(40) {
        if crate::win::hide_windows(pid) > 0 && first_hidden.is_none() {
            first_hidden = Some(Instant::now());
        }
        if !up && tick % 5 == 0 {
            up = control_port_up(port);
        }
        // fini quand le port répond et que la fenêtre a été cachée (1,5 s de marge pour les fenêtres tardives)
        let settled = first_hidden.map_or(false, |t| t.elapsed() > Duration::from_millis(1500));
        if up && (settled || start.elapsed() > Duration::from_secs(15)) {
            return Ok(());
        }
        tick += 1;
        sleep(Duration::from_millis(100));
    }
    Err("Claude Multi a été lancé mais ne répond pas sur le port de contrôle.".into())
}
