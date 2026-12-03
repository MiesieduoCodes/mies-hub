//! Mies network layer: every device runs this HTTP server on PORT.
//! All routes need the shared 6-digit pairing code in the `x-mies-key` header.
//!
//! GET  /ping                      -> device name
//! GET  /info                      -> name, kind, os, disks, roots
//! GET  /ls?path=                  -> folder listing ("" = top level)
//! GET  /get?path=                 -> file bytes
//! POST /put?dir=&name=            -> save body as dir/name
//! POST /hello?name=&port=         -> a phone announcing itself
//! POST /upload?name=, GET /files, GET /download?name=  (old Mies folder routes)

use axum::{
    body::Body,
    extract::{ConnectInfo, Query, Request, State},
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    io::Read,
    net::{SocketAddr, UdpSocket},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

pub const PORT: u16 = 48700;
const DISC_PORT: u16 = 48701;

// ---------- Types ----------
#[derive(Serialize, Deserialize, Clone)]
pub struct DiskInfo { pub name: String, pub mount: String, pub total: u64, pub free: u64 }

#[derive(Serialize, Clone)]
pub struct Root { pub name: String, pub path: String }

#[derive(Serialize)]
pub struct Info {
    pub name: String,
    pub kind: String,
    pub os: String,
    pub disks: Vec<DiskInfo>,
    pub roots: Vec<Root>,
}

#[derive(Serialize)]
pub struct Entry { pub name: String, pub path: String, pub dir: bool, pub size: u64, pub modified: u64 }

#[derive(Serialize)]
pub struct Listing { pub path: String, pub parent: Option<String>, pub entries: Vec<Entry> }

#[derive(Serialize, Clone)]
pub struct Peer { pub name: String, pub addr: String, pub kind: String }

pub struct Seen { name: String, kind: String, port: u16, at: Instant }
pub type Peers = Arc<Mutex<HashMap<String, Seen>>>;

#[derive(Clone)]
struct AppState { app: AppHandle, peers: Peers }

// ---------- This device ----------
pub fn device_name() -> String {
    std::env::var("COMPUTERNAME").ok()
        .or_else(|| std::fs::read_to_string("/etc/hostname").ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "mies-device".into())
}

pub fn inbox() -> PathBuf {
    let dir = dirs::download_dir().unwrap_or_else(std::env::temp_dir).join("Mies");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn roots() -> Vec<Root> {
    let mut out = Vec::new();
    if let Some(h) = dirs::home_dir() {
        out.push(Root { name: "Home".into(), path: h.to_string_lossy().into_owned() });
    }
    for d in crate::disks() {
        let name = if d.mount == "/" { "System (/)".to_string() } else { format!("Disk {}", d.mount.trim_end_matches('\\')) };
        out.push(Root { name, path: d.mount });
    }
    out
}

pub fn info() -> Info {
    Info {
        name: device_name(),
        kind: "pc".into(),
        os: std::env::consts::OS.into(),
        disks: crate::disks(),
        roots: roots(),
    }
}

fn modified(m: &std::fs::Metadata) -> u64 {
    m.modified().ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn ls(path: &str) -> Result<Listing, String> {
    if path.is_empty() {
        let entries = roots().into_iter()
            .map(|r| Entry { name: r.name, path: r.path, dir: true, size: 0, modified: 0 })
            .collect();
        return Ok(Listing { path: String::new(), parent: None, entries });
    }
    let p = Path::new(path);
    let rd = std::fs::read_dir(p).map_err(|e| format!("Can't open {path}: {e}"))?;
    let mut entries: Vec<Entry> = rd.flatten().filter_map(|e| {
        let m = e.metadata().ok()?;
        Some(Entry {
            name: e.file_name().to_string_lossy().into_owned(),
            path: e.path().to_string_lossy().into_owned(),
            dir: m.is_dir(),
            size: if m.is_dir() { 0 } else { m.len() },
            modified: modified(&m),
        })
    }).collect();
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    let parent = Some(p.parent().map(|x| x.to_string_lossy().into_owned()).unwrap_or_default());
    Ok(Listing { path: path.into(), parent, entries })
}

/// Free file name in `dir` ("photo.jpg" -> "photo (1).jpg" if taken).
pub fn free_name(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() { return first; }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = p.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    (1..).map(|i| dir.join(format!("{stem} ({i}){ext}"))).find(|c| !c.exists()).unwrap()
}

// ---------- Pairing ----------
fn key_path() -> PathBuf {
    dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("mies").join("key.txt")
}

pub fn get_key() -> String {
    if let Ok(k) = std::fs::read_to_string(key_path()) {
        let k = k.trim().to_string();
        if !k.is_empty() { return k; }
    }
    let n = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH).unwrap().as_nanos() % 1_000_000;
    let k = format!("{:06}", n);
    let _ = set_key(&k);
    k
}

pub fn set_key(k: &str) -> Result<(), String> {
    let k = k.trim();
    if k.len() != 6 || !k.chars().all(|c| c.is_ascii_digit()) {
        return Err("Code must be 6 digits".into());
    }
    let p = key_path();
    std::fs::create_dir_all(p.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(p, k).map_err(|e| e.to_string())
}

async fn require_key(req: Request, next: Next) -> Response {
    let ok = req.headers().get("x-mies-key").and_then(|v| v.to_str().ok()) == Some(get_key().as_str());
    if ok { next.run(req).await } else { (StatusCode::UNAUTHORIZED, "wrong pairing code").into_response() }
}

// ---------- Server routes ----------
#[derive(Deserialize)] struct NameQ { name: String }
#[derive(Deserialize)] struct PathQ { #[serde(default)] path: String }
#[derive(Deserialize)] struct PutQ { dir: String, name: String }
#[derive(Deserialize)] struct HelloQ { name: String, port: Option<u16> }

fn safe_name(name: &str) -> Result<std::ffi::OsString, String> {
    Path::new(name).file_name().map(|s| s.to_owned()).ok_or_else(|| "bad name".into())
}

async fn save_body(path: PathBuf, body: Body) -> Result<PathBuf, String> {
    let mut file = tokio::fs::File::create(&path).await.map_err(|e| e.to_string())?;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
    }
    file.flush().await.map_err(|e| e.to_string())?;
    Ok(path)
}

async fn r_info() -> Json<Info> { Json(info()) }

async fn r_ls(Query(q): Query<PathQ>) -> Response {
    match tokio::task::spawn_blocking(move || ls(&q.path)).await {
        Ok(Ok(l)) => Json(l).into_response(),
        Ok(Err(e)) => (StatusCode::NOT_FOUND, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn stream_file(path: PathBuf) -> Response {
    let file = match tokio::fs::File::open(&path).await {
        Ok(f) => f,
        Err(e) => return (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    };
    let len = file.metadata().await.map(|m| m.len()).unwrap_or(0);
    let name = path.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut res = Response::new(Body::from_stream(tokio_util::io::ReaderStream::new(file)));
    let h = res.headers_mut();
    h.insert(header::CONTENT_LENGTH, len.into());
    h.insert(header::CONTENT_TYPE, "application/octet-stream".parse().unwrap());
    if let Ok(v) = format!("attachment; filename=\"{}\"", name.replace('"', "")).parse() {
        h.insert(header::CONTENT_DISPOSITION, v);
    }
    res
}

async fn r_get(Query(q): Query<PathQ>) -> Response { stream_file(PathBuf::from(q.path)).await }

async fn r_put(State(s): State<AppState>, Query(q): Query<PutQ>, body: Body) -> Response {
    let dir = PathBuf::from(&q.dir);
    if !dir.is_dir() { return (StatusCode::NOT_FOUND, "folder not found").into_response(); }
    let name = match safe_name(&q.name) { Ok(n) => n, Err(e) => return (StatusCode::BAD_REQUEST, e).into_response() };
    let path = free_name(&dir, &name.to_string_lossy());
    match save_body(path, body).await {
        Ok(p) => {
            let saved = p.to_string_lossy().into_owned();
            let _ = s.app.emit("file-received", saved.clone());
            saved.into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
    }
}

async fn r_upload(State(s): State<AppState>, Query(q): Query<NameQ>, body: Body) -> Response {
    let name = match safe_name(&q.name) { Ok(n) => n, Err(e) => return (StatusCode::BAD_REQUEST, e).into_response() };
    match save_body(free_name(&inbox(), &name.to_string_lossy()), body).await {
        Ok(p) => {
            let saved = p.to_string_lossy().into_owned();
            let _ = s.app.emit("file-received", saved.clone());
            saved.into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
    }
}

#[derive(Serialize)]
struct FileEntry { name: String, size: u64 }

async fn r_files() -> Json<Vec<FileEntry>> {
    let mut out: Vec<FileEntry> = std::fs::read_dir(inbox()).into_iter().flatten().flatten()
        .filter_map(|e| {
            let m = e.metadata().ok()?;
            m.is_file().then(|| FileEntry { name: e.file_name().to_string_lossy().into_owned(), size: m.len() })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Json(out)
}

async fn r_download(Query(q): Query<NameQ>) -> Response {
    match safe_name(&q.name) {
        Ok(n) => stream_file(inbox().join(n)).await,
        Err(e) => (StatusCode::BAD_REQUEST, e).into_response(),
    }
}

async fn r_hello(State(s): State<AppState>, ConnectInfo(from): ConnectInfo<SocketAddr>, Query(q): Query<HelloQ>) -> String {
    s.peers.lock().unwrap().insert(
        from.ip().to_string(),
        Seen { name: q.name, kind: "phone".into(), port: q.port.unwrap_or(PORT), at: Instant::now() },
    );
    device_name()
}

pub async fn serve(app: AppHandle, peers: Peers) {
    let state = AppState { app, peers };
    let router = Router::new()
        .route("/ping", get(|| async { device_name() }))
        .route("/info", get(r_info))
        .route("/ls", get(r_ls))
        .route("/get", get(r_get))
        .route("/put", post(r_put))
        .route("/hello", post(r_hello))
        .route("/upload", post(r_upload))
        .route("/files", get(r_files))
        .route("/download", get(r_download))
        .layer(middleware::from_fn(require_key))
        .layer(axum::extract::DefaultBodyLimit::disable())
        .with_state(state);
    let Ok(listener) = tokio::net::TcpListener::bind(("0.0.0.0", PORT)).await else {
        eprintln!("Mies: port {PORT} busy, is another copy running?");
        return;
    };
    let _ = axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).await;
}

// ---------- Client side (talking to another device) ----------
fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(4))
        .timeout_read(Duration::from_secs(60))
        .build()
}

fn fail(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(401, _) => "Pairing codes don't match".into(),
        ureq::Error::Status(code, r) => format!("{code}: {}", r.into_string().unwrap_or_default()),
        ureq::Error::Transport(t) => format!("Can't reach device: {t}"),
    }
}

pub fn remote_json(addr: &str, route: &str, path: Option<&str>) -> Result<serde_json::Value, String> {
    let mut req = agent().get(&format!("http://{addr}{route}")).set("x-mies-key", &get_key());
    if let Some(p) = path { req = req.query("path", p); }
    let body = req.call().map_err(fail)?.into_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&body).map_err(|e| e.to_string())
}

/// Download a remote file into Downloads/Mies, returns the local path.
pub fn fetch(addr: &str, path: &str) -> Result<String, String> {
    let name = Path::new(&path.replace('\\', "/")).file_name()
        .map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    let resp = agent().get(&format!("http://{addr}/get"))
        .query("path", path).set("x-mies-key", &get_key())
        .call().map_err(fail)?;
    let dest = free_name(&inbox(), &name);
    let mut out = std::fs::File::create(&dest).map_err(|e| e.to_string())?;
    let mut reader = resp.into_reader();
    std::io::copy(&mut reader, &mut out).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().into_owned())
}

/// Upload a local file into folder `dir` on another device.
pub fn put(addr: &str, dir: &str, local: &str) -> Result<String, String> {
    let p = Path::new(local);
    let name = p.file_name().ok_or("bad path")?.to_string_lossy().into_owned();
    let file = std::fs::File::open(p).map_err(|e| e.to_string())?;
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    agent().post(&format!("http://{addr}/put"))
        .query("dir", dir).query("name", &name)
        .set("x-mies-key", &get_key())
        .set("content-length", &len.to_string())
        .send(file).map_err(fail)?
        .into_string().map_err(|e| e.to_string())
}

/// Old route: drop a file into the other device's Downloads/Mies.
pub fn send(addr: &str, path: &str) -> Result<String, String> {
    let p = Path::new(path);
    let name = p.file_name().ok_or("bad path")?.to_string_lossy().into_owned();
    let mut file = std::fs::File::open(p).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    agent().post(&format!("http://{addr}/upload"))
        .query("name", &name).set("x-mies-key", &get_key())
        .send_bytes(&buf).map_err(fail)?
        .into_string().map_err(|e| e.to_string())
}

// ---------- Discovery (laptops shout on UDP, phones say hello over HTTP) ----------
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
                        Seen { name: name.to_string(), kind: "pc".into(), port: PORT, at: Instant::now() },
                    );
                }
            }
        }
    });
}

pub fn list(peers: &Peers) -> Vec<Peer> {
    let mut v: Vec<Peer> = peers.lock().unwrap().iter()
        .filter(|(_, s)| s.at.elapsed() < Duration::from_secs(8))
        .map(|(ip, s)| Peer { name: s.name.clone(), addr: format!("{}:{}", ip, s.port), kind: s.kind.clone() })
        .collect();
    v.sort_by(|a, b| a.name.cmp(&b.name));
    v
}
