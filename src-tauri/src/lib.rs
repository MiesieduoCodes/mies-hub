mod net;

use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::PathBuf;
use sysinfo::Disks;
use walkdir::WalkDir;

#[derive(Serialize)]
struct DiskInfo { name: String, mount: String, total: u64, free: u64 }

#[derive(Serialize)]
struct DupGroup { size: u64, hash: String, files: Vec<String> }

#[derive(Serialize)]
struct ScanResult { files_scanned: usize, groups: Vec<DupGroup> }

#[tauri::command]
fn get_disks() -> Vec<DiskInfo> {
    let mut out: Vec<DiskInfo> = match Disks::new_with_refreshed_list() {
        Ok(disks) => disks.iter().map(|d| DiskInfo {
            name: d.name().to_string_lossy().into_owned(),
            mount: d.mount_point().to_string_lossy().into_owned(),
            total: d.total_space(),
            free: d.available_space(),
        }).collect(),
        Err(_) => Vec::new(),
    };

    #[cfg(unix)]
    if !out.iter().any(|d| d.mount == "/") {
        if let (Ok(total), Ok(free)) = (fs2::total_space("/"), fs2::available_space("/")) {
            out.insert(0, DiskInfo { name: "System".into(), mount: "/".into(), total, free });
        }
    }

    out.retain(|d| d.total > 4 * 1024 * 1024 * 1024);
    out
}

fn hash_file(path: &PathBuf) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
    }
    Some(hasher.finalize().to_hex().to_string())
}

fn find_duplicates(root: String, min_size: u64) -> ScanResult {
    let mut by_size: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    let mut files_scanned = 0;

    for entry in WalkDir::new(&root).into_iter().filter_map(|e| e.ok()) {
        if !entry.file_type().is_file() { continue; }
        let size = match entry.metadata() { Ok(m) => m.len(), Err(_) => continue };
        files_scanned += 1;
        if size == 0 || size < min_size { continue; }
        by_size.entry(size).or_default().push(entry.into_path());
    }

    let mut groups = Vec::new();
    for (size, paths) in by_size {
        if paths.len() < 2 { continue; }
        let mut by_hash: HashMap<String, Vec<String>> = HashMap::new();
        for p in paths {
            if let Some(h) = hash_file(&p) {
                by_hash.entry(h).or_default().push(p.to_string_lossy().into_owned());
            }
        }
        for (hash, files) in by_hash {
            if files.len() > 1 { groups.push(DupGroup { size, hash, files }); }
        }
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g.size * (g.files.len() as u64 - 1)));
    ScanResult { files_scanned, groups }
}

#[tauri::command]
async fn scan_duplicates(path: String, min_size: u64) -> Result<ScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || find_duplicates(path, min_size))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_files(paths: Vec<String>) -> Result<usize, String> {
    trash::delete_all(&paths).map_err(|e| e.to_string())?;
    Ok(paths.len())
}

#[tauri::command]
fn get_peers(peers: tauri::State<net::Peers>) -> Vec<net::Peer> {
    net::list(&peers)
}

#[tauri::command]
async fn send_file(addr: String, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || net::send(&addr, &path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_pair_code() -> String { net::get_key() }

#[tauri::command]
fn set_pair_code(code: String) -> Result<(), String> { net::set_key(&code) }

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let peers: net::Peers = Default::default();
    let disc = peers.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(peers)
        .setup(move |app| {
            tauri::async_runtime::spawn(net::serve(app.handle().clone()));
            net::start_discovery(disc.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_disks, scan_duplicates, delete_files, get_peers, send_file,
            get_pair_code, set_pair_code
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}