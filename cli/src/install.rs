//! `claudemlt install` : copie l'exe dans %LOCALAPPDATA%\Programs\claudemlt et l'ajoute au PATH de l'utilisateur,
//! pour pouvoir taper `claudemlt` dans n'importe quel terminal.

use crate::cdp::Res;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

pub fn run() -> Res<()> {
    let base = env::var("LOCALAPPDATA").map_err(|_| "variable LOCALAPPDATA introuvable (Windows uniquement)")?;
    let dir = PathBuf::from(base).join("Programs").join("claudemlt");
    fs::create_dir_all(&dir)?;
    let dest = dir.join("claudemlt.exe");
    let me = env::current_exe()?;
    if me != dest {
        fs::copy(&me, &dest)?;
    }
    println!("exe : {}", dest.display());

    let d = dir.display().to_string().replace('\'', "''");
    let script = format!(
        "$d = '{d}'; \
         $p = [Environment]::GetEnvironmentVariable('Path', 'User'); \
         if (-not $p) {{ $p = '' }}; \
         $parts = @($p -split ';' | Where-Object {{ $_ }}); \
         if ($parts -contains $d) {{ 'PATH : déjà configuré' }} \
         else {{ [Environment]::SetEnvironmentVariable('Path', (($parts + $d) -join ';'), 'User'); 'PATH : dossier ajouté' }}"
    );
    let out = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .output()?;
    if !out.status.success() {
        return Err(format!("modification du PATH impossible : {}", String::from_utf8_lossy(&out.stderr).trim()).into());
    }
    println!("{}", String::from_utf8_lossy(&out.stdout).trim());
    println!("Ouvre un nouveau terminal et tape : claudemlt");
    Ok(())
}
