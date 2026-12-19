//! Client minimal du protocole DevTools (CDP) : HTTP pour lister les pages,
//! WebSocket pour leur envoyer des commandes.

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;
use tungstenite::{stream::MaybeTlsStream, Message, WebSocket};

pub type Res<T> = Result<T, Box<dyn std::error::Error>>;

/// GET HTTP brut sur 127.0.0.1. Le serveur DevTools de Chromium exige HTTP/1.1 et répond avec Content-Length :
/// on lit donc exactement ce nombre d'octets (sans attendre que la connexion se ferme).
pub fn http_get(port: u16, path: &str) -> Res<String> {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(800))?;
    s.set_read_timeout(Some(Duration::from_secs(5)))?;
    s.set_write_timeout(Some(Duration::from_secs(5)))?;
    write!(
        s,
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    )?;

    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut head_end: Option<usize> = None;
    let mut want: Option<usize> = None;
    loop {
        if head_end.is_none() {
            if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                head_end = Some(p + 4);
                let head = String::from_utf8_lossy(&buf[..p]).to_lowercase();
                let status = head.lines().next().unwrap_or("").to_string();
                if !status.contains(" 200") {
                    return Err(format!("HTTP : {status}").into());
                }
                want = head
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length:"))
                    .and_then(|v| v.trim().parse::<usize>().ok());
            }
        }
        if let (Some(h), Some(n)) = (head_end, want) {
            if buf.len() >= h + n {
                break;
            }
        }
        let n = s.read(&mut chunk)?;
        if n == 0 {
            break; // fin de connexion
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let h = head_end.ok_or("réponse HTTP invalide")?;
    Ok(String::from_utf8_lossy(&buf[h..]).into_owned())
}

#[derive(Clone, Debug)]
pub struct Target {
    pub title: String,
    pub url: String,
    pub ws_url: String,
}

/// Toutes les pages exposées par l'app.
pub fn targets(port: u16) -> Res<Vec<Target>> {
    let v: Value = serde_json::from_str(&http_get(port, "/json")?)?;
    let arr = v.as_array().ok_or("liste de pages invalide")?;
    Ok(arr
        .iter()
        .filter(|t| t["type"] == "page")
        .filter_map(|t| {
            Some(Target {
                title: t["title"].as_str().unwrap_or("").to_string(),
                url: t["url"].as_str()?.to_string(),
                ws_url: t["webSocketDebuggerUrl"].as_str()?.to_string(),
            })
        })
        .collect())
}

/// Les panneaux Claude (pages claude.ai) : c'est eux qui reçoivent les messages.
pub fn claude_targets(port: u16) -> Res<Vec<Target>> {
    Ok(targets(port)?
        .into_iter()
        .filter(|t| t.url.starts_with("https://claude.ai/") || t.url == "https://claude.ai")
        .collect())
}

pub struct Client {
    ws: WebSocket<MaybeTlsStream<TcpStream>>,
    next: u64,
}

impl Client {
    pub fn connect(ws_url: &str) -> Res<Client> {
        let (mut ws, _) = tungstenite::connect(ws_url)?;
        if let MaybeTlsStream::Plain(s) = ws.get_mut() {
            s.set_read_timeout(Some(Duration::from_secs(45)))?;
        }
        Ok(Client { ws, next: 1 })
    }

    pub fn call(&mut self, method: &str, params: Value) -> Res<Value> {
        let id = self.next;
        self.next += 1;
        let msg = json!({ "id": id, "method": method, "params": params }).to_string();
        self.ws.send(Message::Text(msg.into()))?;
        loop {
            match self.ws.read()? {
                Message::Text(t) => {
                    let v: Value = serde_json::from_str(t.as_str())?;
                    if v["id"].as_u64() == Some(id) {
                        if let Some(e) = v.get("error") {
                            let m = e["message"].as_str().unwrap_or("erreur inconnue");
                            return Err(format!("{method} : {m}").into());
                        }
                        return Ok(v["result"].clone());
                    }
                }
                Message::Close(_) => return Err("connexion DevTools fermée".into()),
                _ => {}
            }
        }
    }

    /// Exécute du JavaScript dans la page et renvoie sa valeur (les promesses sont attendues).
    pub fn eval(&mut self, expr: &str) -> Res<Value> {
        let r = self.call(
            "Runtime.evaluate",
            json!({
                "expression": expr,
                "returnByValue": true,
                "awaitPromise": true,
                "userGesture": true,
            }),
        )?;
        if let Some(ex) = r.get("exceptionDetails") {
            let desc = ex["exception"]["description"]
                .as_str()
                .or_else(|| ex["text"].as_str())
                .unwrap_or("exception");
            return Err(format!("erreur JavaScript : {desc}").into());
        }
        Ok(r["result"]["value"].clone())
    }
}
