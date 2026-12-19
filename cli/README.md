# claudemlt

Parle avec Claude depuis le terminal. `claudemlt` démarre **Claude Multi** en arrière-plan (caché dans la zone de notification) et pilote ses panneaux : il écrit ton message dans la zone de saisie de claude.ai, l'envoie, puis affiche la réponse en direct dans le cmd.

L'app Claude Multi n'est pas modifiée : elle est simplement lancée avec `--remote-debugging-port` (par défaut `9333`, uniquement sur `127.0.0.1`).

## Installation

1. Récupère `claudemlt.exe` (artefact du workflow GitHub *claudemlt (CLI Rust)*, ou release `claudemlt-vX.Y.Z`).
2. Lance une fois `claudemlt.exe install` : copie dans `%LOCALAPPDATA%\Programs\claudemlt` et ajout au PATH.
3. Ouvre un nouveau terminal : `claudemlt`.

## Utilisation

```
claudemlt                  discussion interactive
claudemlt ask "question"   une question, une réponse
claudemlt panes            liste les panneaux (comptes) ouverts
claudemlt start            démarre juste l'app en arrière-plan
claudemlt -p 2             utilise le 2e panneau
```

Dans la discussion : `/new` (nouvelle conversation), `/panes`, `/use N`, `/help`, `/quit`.

## À savoir

- L'app doit avoir été lancée **par claudemlt** (c'est lui qui ouvre le port de contrôle). Si elle tourne déjà normalement, quitte-la (icône près de l'horloge › Quitter) puis relance `claudemlt`.
- Il faut au moins un compte connecté dans un panneau actif (pas en veille).
- Variables : `CLAUDEMLT_PORT` (port), `CLAUDEMLT_APP` (chemin de `Claude Multi.exe` si installé ailleurs).
- Les sélecteurs de claude.ai (zone de saisie, bouton d'envoi, message de Claude) sont dans `src/js.rs` : à ajuster si l'interface change.

## Code

| Fichier | Rôle |
|---|---|
| `src/main.rs` | arguments et commandes |
| `src/app.rs` | lance / détecte Claude Multi |
| `src/cdp.rs` | client DevTools (HTTP + WebSocket) |
| `src/js.rs` | JavaScript injecté dans claude.ai |
| `src/chat.rs` | envoi, lecture de la réponse, boucle interactive |
| `src/install.rs` | `claudemlt install` |
| `src/ui.rs` | couleurs |
| `src/win.rs` | cache la fenêtre de l'app au lancement (reste en « Processus en arrière-plan ») |

Compilation locale : `cargo build --release` dans ce dossier (toolchain MSVC requise). Sur GitHub : `.github/workflows/claudemlt.yml`.
