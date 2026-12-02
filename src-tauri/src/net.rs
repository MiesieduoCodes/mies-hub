use axum::{body::Body, extract::{Query, State}, routing::post, Router};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::UdpSocket,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

pub const PORT: u16 = 48700;
const DISC_PORT: u16 = 48701;

#[derive(Serialize)]
pub struct Peer { pub name: String, pub addr: String }

pub struct Seen { name: String, at: Instant }
pub type Peers = Arc<Mutex<HashMap<String, Seen>>>;

pub fn device_name() -> String {
    std::env::var("COMPUTERNAME").ok()                        // Windows
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok()) // Linux
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "mies-device".into())
}

fn inbox() -> PathBuf {
    let dir = dirs::download_dir().unwrap_or_else(std::env::temp_dir).join("Mies");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

// ---------- Receiving ----------
#[derive(Deserialize)]
struct UploadQuery { name: String }

async fn upload(
    State(app): State<AppHandle>,
    Query(q): Query<UploadQuery>,
    body: Body,
) -> Result<String, String> {
    let safe = Path::new(&q.name).file_name().ok_or("bad name")?.to_owned();
    let path = inbox().join(safe);
    let mut file = tokio::fs::File::create(&path).await.map_err(|e| e.to_string())?;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    let saved = path.to_string_lossy().into_owned();
    let _ = app.emit("file-received", saved.clone());
    Ok(saved)
}

pub async fn serve(app: AppHandle) {
    let router = Router::new()
        .route("/upload", post(upload))
        .layer(axum::extract::DefaultBodyLimit::disable())
        .with_state(app);
    let Ok(listener) = tokio::net::TcpListener::bind(("0.0.0.0", PORT)).await else {
        eprintln!("Mies: port {PORT} busy, is another copy running?");
        return;
    };
    axum::serve(listener, router).await.unwrap();
}

// ---------- Sending ----------
pub fn send(addr: &str, path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let name = p.file_name().ok_or("bad path")?.to_string_lossy().into_owned();
    let file = std::fs::File::open(p).map_err(|e| e.to_string())?;
    let resp = ureq::post(&format!("http://{}/upload", addr))
        .query("name", &name)
        .send(file)
        .map_err(|e| e.to_string())?;
    resp.into_string().map_err(|e| e.to_string())
}

// ---------- Discovery ----------
pub fn start_discovery(peers: Peers) {
    let me = device_name();
    let tx_name = me.clone();

    std::thread::spawn(move || {
        let Ok(sock) = UdpSocket::bind("0.0.0.0:0") else { return };
        let _ = sock.set_broadcast(true);
        loop {
            let _ = sock.send_to(format!("MIES|{}", tx_name).as_bytes(), ("255.255.255.255", DISC_PORT));
            std::thread::sleep(Duration::from_secs(2));
        }
    });

    std::thread::spawn(move || {
        let Ok(sock) = UdpSocket::bind(("0.0.0.0", DISC_PORT)) else {
            eprintln!("Mies: discovery port {DISC_PORT} busy");
            return;
        };
        let mut buf = [0u8; 256];
        loop {
            if let Ok((n, src)) = sock.recv_from(&mut buf) {
                let msg = String::from_utf8_lossy(&buf[..n]).to_string();
                if let Some(name) = msg.strip_prefix("MIES|") {
                    if name == me { continue; }
                    peers.lock().unwrap().insert(
                        src.ip().to_string(),
                        Seen { name: name.to_string(), at: Instant::now() },
                    );
                }
            }
        }
    });
}

pub fn list(peers: &Peers) -> Vec<Peer> {
    peers.lock().unwrap().iter()
        .filter(|(_, s)| s.at.elapsed() < Duration::from_secs(6))
        .map(|(ip, s)| Peer { name: s.name.clone(), addr: format!("{}:{}", ip, PORT) })
        .collect()
}