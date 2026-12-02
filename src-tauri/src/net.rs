use axum::{body::Body, extract::Query, routing::post, Router};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    net::UdpSocket,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::io::AsyncWriteExt;

pub const PORT: u16 = 47800;
const DISC_PORT: u16 = 47801;

#[derive(Serialize)]
pub struct Peer { pub name: String, pub addr: String }

pub struct Seen { name: String, at: Instant }
pub type Peers = Arc<Mutex<HashMap<String, Seen>>>;

pub fn device_name() -> String {
    sysinfo::System::host_name().unwrap_or_else(|_| "mies-device".into())
}

fn inbox() -> PathBuf {
    let dir = dirs::download_dir().unwrap_or_else(std::env::temp_dir).join("Mies");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

// ---------- Receiving files ----------
#[derive(Deserialize)]
struct UploadQuery { name: String }

async fn upload(Query(q): Query<UploadQuery>, body: Body) -> Result<String, String> {
    let safe = Path::new(&q.name).file_name().ok_or("bad name")?.to_owned();
    let path = inbox().join(safe);
    let mut file = tokio::fs::File::create(&path).await.map_err(|e| e.to_string())?;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    Ok(path.to_string_lossy().into_owned())
}

pub async fn serve() {
    let app = Router::new()
        .route("/upload", post(upload))
        .layer(axum::extract::DefaultBodyLimit::disable());
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", PORT)).await.expect("port busy");
    axum::serve(listener, app).await.unwrap();
}

// ---------- Sending files ----------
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

// ---------- Finding each other ----------
pub fn start_discovery(peers: Peers) {
    let me = device_name();
    let tx_name = me.clone();

    std::thread::spawn(move || {
        let sock = UdpSocket::bind("0.0.0.0:0").unwrap();
        sock.set_broadcast(true).unwrap();
        loop {
            let _ = sock.send_to(format!("MIES|{}", tx_name).as_bytes(), ("255.255.255.255", DISC_PORT));
            std::thread::sleep(Duration::from_secs(2));
        }
    });

    std::thread::spawn(move || {
        let sock = UdpSocket::bind(("0.0.0.0", DISC_PORT)).unwrap();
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