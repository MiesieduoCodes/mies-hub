import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import Devices from "./Devices";

type Disk = { name: string; mount: string; total: number; free: number };
type DupGroup = { size: number; hash: string; files: string[] };
type ScanResult = { files_scanned: number; groups: DupGroup[] };

const gb = (b: number) => (b / 1024 ** 3).toFixed(1) + " GB";
const mb = (b: number) => (b / 1024 ** 2).toFixed(1) + " MB";

export default function App() {

const css = `
:root { --bg:#0f1115; --card:#181b22; --text:#e6e8ee; --muted:#9aa3b2; --border:#2a2f3a; color-scheme: dark; }
html, body { margin:0; background:var(--bg); color:var(--text); }
small { color:var(--muted); }
button, input { background:var(--card); color:var(--text); border:1px solid var(--border); border-radius:6px; padding:6px 10px; cursor:pointer; }
button:disabled { opacity:.5; cursor:default; }
input[type=checkbox] { padding:0; accent-color:#3b82f6; }
`;
  const [disks, setDisks] = useState<Disk[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [minMb, setMinMb] = useState(1);
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const loadDisks = () => invoke<Disk[]>("get_disks").then(setDisks);
  useEffect(() => { loadDisks(); }, []);

  async function scan(dir: string) {
    setFolder(dir);
    setResult(null);
    setSelected(new Set());
    setScanning(true);
    try {
      const r = await invoke<ScanResult>("scan_duplicates", {
        path: dir,
        minSize: Math.round(minMb * 1024 * 1024),
      });
      setResult(r);
    } catch (e) {
      alert("Scan failed: " + e);
    } finally {
      setScanning(false);
    }
  }

  async function pickAndScan() {
    const dir = await open({ directory: true });
    if (typeof dir === "string") scan(dir);
  }

  function toggle(f: string) {
    const s = new Set(selected);
    s.has(f) ? s.delete(f) : s.add(f);
    setSelected(s);
  }

  // Keep the first copy in each group, select the rest
  function selectExtras() {
    if (!result) return;
    setSelected(new Set(result.groups.flatMap((g) => g.files.slice(1))));
  }

  async function deleteSelected() {
    if (!selected.size) return;
    if (!confirm(`Move ${selected.size} files to the Recycle Bin?`)) return;
    try {
      await invoke("delete_files", { paths: [...selected] });
      setResult((r) =>
        r && {
          ...r,
          groups: r.groups
            .map((g) => ({ ...g, files: g.files.filter((f) => !selected.has(f)) }))
            .filter((g) => g.files.length > 1),
        }
      );
      setSelected(new Set());
      loadDisks();
    } catch (e) {
      alert("Delete failed: " + e);
    }
  }

  const wasted = result
    ? result.groups.reduce((sum, g) => sum + g.size * (g.files.length - 1), 0)
    : 0;
  const selectedBytes = result
    ? result.groups.reduce((sum, g) => sum + g.files.filter((f) => selected.has(f)).length * g.size, 0)
    : 0;

  return (
    <main style={{ fontFamily: "system-ui", padding: 24 }}>
            <style>{css}</style>
      <h1>Mies Hub</h1>

      <h2>Storage</h2>
      {disks.map((d) => {
        const used = d.total - d.free;
        const pct = d.total ? (used / d.total) * 100 : 0;
        return (
          <div key={d.mount} style={{ marginBottom: 16 }}>
            <strong>{d.mount}</strong> {d.name}
            <div style={{ background: "#ddd", height: 10, borderRadius: 5 }}>
              <div style={{ width: `${pct}%`, background: "#3b82f6", height: 10, borderRadius: 5 }} />
            </div>
            <small>{gb(used)} used of {gb(d.total)} · {gb(d.free)} free</small>
          </div>
        );
      })}
            <Devices />
            
      <h2>Duplicates</h2>
      <label>
        Ignore files smaller than{" "}
        <input type="number" min={0} step={0.5} value={minMb}
          onChange={(e) => setMinMb(Number(e.target.value))} style={{ width: 60 }} /> MB
      </label>{" "}
      <button onClick={pickAndScan} disabled={scanning}>
        {scanning ? "Scanning…" : "Pick a folder to scan"}
      </button>
      {folder && !scanning && <button onClick={() => scan(folder)}>Rescan</button>}
      {folder && <p><small>{folder}</small></p>}

      {result && (
        <>
          <p>
            Scanned {result.files_scanned} files · {result.groups.length} groups ·{" "}
            <strong>{mb(wasted)} wasted</strong>
          </p>
          <div style={{ position: "sticky", top: 0, background: "white", padding: "8px 0" }}>
            <button onClick={selectExtras}>Keep 1 of each, select the rest</button>{" "}
            <button onClick={() => setSelected(new Set())}>Clear</button>{" "}
            <button onClick={deleteSelected} disabled={!selected.size}
              style={{ background: selected.size ? "#ef4444" : undefined, color: selected.size ? "white" : undefined }}>
              Delete {selected.size} ({mb(selectedBytes)})
            </button>
          </div>
          {result.groups.map((g) => (
            <div key={g.hash} style={{ border: "1px solid #ccc", borderRadius: 8, padding: 12, marginBottom: 12 }}>
              <strong>{g.files.length} copies · {mb(g.size)} each</strong>
              {g.files.map((f) => (
                <div key={f}>
                  <label>
                    <input type="checkbox" checked={selected.has(f)} onChange={() => toggle(f)} />{" "}
                    <small>{f}</small>
                  </label>
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </main>
    
  );
}