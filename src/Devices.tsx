import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
type Peer = { name: string; addr: string };

export default function Devices() {
  const [peers, setPeers] = useState<Peer[]>([]);
  const [status, setStatus] = useState("");
    const [received, setReceived] = useState<string[]>([]);

  useEffect(() => {
    const un = listen<string>("file-received", (e) =>
      setReceived((r) => [e.payload, ...r].slice(0, 10))
    );
    return () => { un.then((f) => f()); };
  }, []);

  useEffect(() => {
    const tick = () => invoke<Peer[]>("get_peers").then(setPeers);
    tick();
    const id = setInterval(tick, 2000);
    return () => clearInterval(id);
  }, []);

  async function sendTo(p: Peer) {
    const files = await open({ multiple: true });
    if (!files) return;
    const list = Array.isArray(files) ? files : [files];
    for (const [i, f] of list.entries()) {
      setStatus(`Sending ${i + 1}/${list.length} to ${p.name}…`);
      try { await invoke("send_file", { addr: p.addr, path: f }); }
      catch (e) { setStatus(`Failed: ${e}`); return; }
    }
    setStatus(`Sent ${list.length} file(s) to ${p.name} ✓`);
  }

  return (
    <>
      <h2>Devices</h2>
      {peers.length === 0 && <p><small>Looking for other Mies devices…</small></p>}
      {peers.map((p) => (
        <div key={p.addr} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 12, marginBottom: 8, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span><strong>{p.name}</strong> <small>{p.addr}</small></span>
          <button onClick={() => sendTo(p)}>Send files</button>
        </div>
      ))}
      {status && <p><small>{status}</small></p>}
            {received.length > 0 && (
        <>
          <h3>Received</h3>
          {received.map((f) => (
            <div key={f}>
              <button onClick={() => revealItemInDir(f)}>📂</button> <small>{f}</small>
            </div>
          ))}
        </>
      )}
    </>
  );
}