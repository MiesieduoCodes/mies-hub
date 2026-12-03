import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { api, size } from "./api";

type DupGroup = { size: number; hash: string; files: string[] };
type ScanResult = { files_scanned: number; groups: DupGroup[] };

export default function Duplicates({ toast }: { toast: (m: string) => void }) {
  const [folder, setFolder] = useState<string | null>(null);
  const [minMb, setMinMb] = useState(1);
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  async function scan(dir: string) {
    setFolder(dir);
    setResult(null);
    setSelected(new Set());
    setScanning(true);
    try {
      setResult(await invoke<ScanResult>("scan_duplicates", { path: dir, minSize: Math.round(minMb * 1024 * 1024) }));
    } catch (e) {
      toast("Scan failed: " + e);
    } finally {
      setScanning(false);
    }
  }

  async function pick() {
    const dir = await open({ directory: true });
    if (typeof dir === "string") scan(dir);
  }

  function toggle(f: string) {
    const s = new Set(selected);
    if (s.has(f)) s.delete(f); else s.add(f);
    setSelected(s);
  }

  async function remove() {
    if (!selected.size || !confirm(`Move ${selected.size} files to the Recycle Bin?`)) return;
    try {
      await invoke("delete_files", { paths: [...selected] });
      setResult((r) => r && {
        ...r,
        groups: r.groups.map((g) => ({ ...g, files: g.files.filter((f) => !selected.has(f)) })).filter((g) => g.files.length > 1),
      });
      toast(`Moved ${selected.size} files to the Recycle Bin`);
      setSelected(new Set());
    } catch (e) {
      toast("Delete failed: " + e);
    }
  }

  const wasted = result?.groups.reduce((s, g) => s + g.size * (g.files.length - 1), 0) ?? 0;
  const picked = result?.groups.reduce((s, g) => s + g.files.filter((f) => selected.has(f)).length * g.size, 0) ?? 0;

  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>🧹 Duplicates</h1>
          <p className="muted">Find identical files on this PC and bin the extra copies.</p>
        </div>
      </header>

      <div className="toolbar">
        <label className="muted">Skip files under{" "}
          <input type="number" min={0} step={0.5} value={minMb} onChange={(e) => setMinMb(Number(e.target.value))} style={{ width: 64 }} /> MB
        </label>
        <div style={{ display: "flex", gap: 8 }}>
          {folder && !scanning && <button onClick={() => scan(folder)}>Rescan</button>}
          <button className="primary" onClick={pick} disabled={scanning}>{scanning ? "Scanning…" : "Pick a folder"}</button>
        </div>
      </div>
      {folder && <p className="muted mono">{folder}</p>}

      {result && (
        <>
          <div className="stats">
            <div><strong>{result.files_scanned}</strong><small>files scanned</small></div>
            <div><strong>{result.groups.length}</strong><small>duplicate groups</small></div>
            <div><strong>{size(wasted)}</strong><small>wasted</small></div>
          </div>
          <div className="toolbar sticky">
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setSelected(new Set(result.groups.flatMap((g) => g.files.slice(1))))}>Keep 1 of each</button>
              <button onClick={() => setSelected(new Set())}>Clear</button>
            </div>
            <button className="danger" onClick={remove} disabled={!selected.size}>Delete {selected.size} ({size(picked)})</button>
          </div>
          {result.groups.map((g) => (
            <div key={g.hash} className="group">
              <strong>{g.files.length} copies · {size(g.size)} each</strong>
              {g.files.map((f) => (
                <label key={f} className="dup">
                  <input type="checkbox" checked={selected.has(f)} onChange={() => toggle(f)} />
                  <span className="mono">{f}</span>
                  <button onClick={(e) => { e.preventDefault(); api.reveal(f); }}>Show</button>
                </label>
              ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
