import { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { api, Entry, Info, Listing, icon, size, when } from "./api";

type Props = { addr: string | null; label: string; toast: (msg: string) => void };

export default function Browser({ addr, label, toast }: Props) {
  const [info, setInfo] = useState<Info | null>(null);
  const [list, setList] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [hidden, setHidden] = useState(false);
  const remote = addr !== null;

  async function go(path: string) {
    setLoading(true);
    setError("");
    setFilter("");
    try {
      setList(await api.ls(addr, path));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setInfo(null);
    setList(null);
    api.info(addr).then(setInfo).catch((e) => setError(String(e)));
    go("");
  }, [addr]);

  // Drag files from this PC onto the window to copy them into the open folder.
  useEffect(() => {
    if (!remote) return;
    const un = getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type === "over" || e.payload.type === "enter") setDragging(true);
      else if (e.payload.type === "leave") setDragging(false);
      else if (e.payload.type === "drop") {
        setDragging(false);
        uploadHere(e.payload.paths);
      }
    });
    return () => { un.then((f) => f()); };
  }, [addr, list?.path]);

  async function uploadHere(paths?: string[]) {
    if (!addr || !list?.path) return toast("Open a folder first");
    if (!paths) {
      const picked = await open({ multiple: true });
      if (!picked) return;
      paths = Array.isArray(picked) ? picked : [picked];
    }
    if (!paths.length) return;
    setBusy(`Sending ${paths.length} file(s)…`);
    try {
      await api.put(addr, list.path, paths);
      toast(`Sent ${paths.length} file(s) to ${label}`);
      go(list.path);
    } catch (e) {
      toast(`Send failed: ${e}`);
    } finally {
      setBusy(null);
    }
  }

  async function activate(e: Entry) {
    if (e.dir) return go(e.path);
    if (!remote) return api.open(e.path).catch((err) => toast(String(err)));
    setBusy(`Copying ${e.name}…`);
    try {
      const saved = await api.fetch(addr!, e.path);
      toast(`Saved to ${saved}`);
      api.reveal(saved);
    } catch (err) {
      toast(`Copy failed: ${err}`);
    } finally {
      setBusy(null);
    }
  }

  const crumbs = useMemo(() => {
    if (!list?.path) return [];
    const sep = list.path.includes("\\") ? "\\" : "/";
    const parts = list.path.split(/[\\/]/).filter(Boolean);
    const out: { name: string; path: string }[] = [];
    let acc = list.path.startsWith("/") ? "/" : "";
    for (const p of parts) {
      if (!acc) acc = p.endsWith(":") ? `${p}${sep}` : p;
      else acc = acc.endsWith(sep) ? `${acc}${p}` : `${acc}${sep}${p}`;
      out.push({ name: p, path: acc });
    }
    return out;
  }, [list?.path]);

  const shown = (list?.entries ?? []).filter((e) =>
    (hidden || !e.name.startsWith(".")) && e.name.toLowerCase().includes(filter.toLowerCase()));
  const totals = info?.disks.reduce((a, d) => ({ total: a.total + d.total, free: a.free + d.free }), { total: 0, free: 0 });

  return (
    <section className="view">
      <header className="view-head">
        <div>
          <h1>{info?.kind === "phone" ? "📱" : "💻"} {label}</h1>
          <p className="muted">
            {info ? `${info.os === "windows" ? "Windows" : info.os === "linux" ? "Linux" : info.os === "android" ? "Android" : info.os}` : "Connecting…"}
            {totals && totals.total > 0 && ` · ${size(totals.free)} free of ${size(totals.total)}`}
            {remote && ` · ${addr}`}
          </p>
        </div>
        {remote && list?.path && (
          <button className="primary" onClick={() => uploadHere()} disabled={!!busy}>⬆ Send files here</button>
        )}
      </header>

      {info && info.disks.length > 0 && (
        <div className="disks">
          {info.disks.map((d) => {
            const pct = d.total ? ((d.total - d.free) / d.total) * 100 : 0;
            return (
              <button key={d.mount} className="disk" onClick={() => go(d.mount)}>
                <div className="disk-top"><strong>{d.mount}</strong><span className="muted">{Math.round(pct)}%</span></div>
                <div className="bar"><div style={{ width: `${pct}%` }} className={pct > 90 ? "hot" : ""} /></div>
                <small className="muted">{size(d.free)} free of {size(d.total)}</small>
              </button>
            );
          })}
        </div>
      )}

      <div className="toolbar">
        <nav className="crumbs">
          <button onClick={() => go("")} className={!list?.path ? "on" : ""}>⌂ Top</button>
          {crumbs.map((c) => (
            <span key={c.path}><span className="sep">›</span><button onClick={() => go(c.path)}>{c.name}</button></span>
          ))}
        </nav>
        <div className="tools">
          <label className="muted check"><input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Hidden files</label>
          <input className="search" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
      </div>

      <div className={`files ${dragging ? "drop" : ""}`}>
        {dragging && <div className="drop-hint">Drop to send into this folder</div>}
        {loading && <p className="empty">Loading…</p>}
        {!loading && error && <p className="empty err">{error}</p>}
        {!loading && !error && list && (
          <>
            {list.parent !== null && (
              <div className="row" onDoubleClick={() => go(list.parent!)} onClick={() => go(list.parent!)}>
                <span className="ico">↩</span><span className="name">..</span><span /><span />
              </div>
            )}
            {shown.length === 0 && <p className="empty">Nothing here.</p>}
            {shown.map((e) => (
              <div key={e.path} className="row" onDoubleClick={() => activate(e)}>
                <span className="ico">{icon(e)}</span>
                <span className="name" title={e.path}>{e.name}</span>
                <span className="muted">{e.dir ? "" : size(e.size)}</span>
                <span className="muted when">{when(e.modified)}</span>
                <span className="actions">
                  {e.dir ? (
                    <button onClick={() => go(e.path)}>Open</button>
                  ) : remote ? (
                    <button onClick={() => activate(e)} disabled={!!busy}>⬇ Copy here</button>
                  ) : (
                    <>
                      <button onClick={() => api.open(e.path)}>Open</button>
                      <button onClick={() => api.reveal(e.path)}>Show</button>
                    </>
                  )}
                </span>
              </div>
            ))}
          </>
        )}
      </div>
      {busy && <div className="busy">{busy}</div>}
    </section>
  );
}
