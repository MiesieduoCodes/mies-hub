import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import Devices, { Place } from "./Devices";
import Pairing from "./Pairing";
import Browser from "./Browser";
import Duplicates from "./Duplicates";
import { api } from "./api";
import "./styles.css";

export default function App() {
  const [place, setPlace] = useState<Place>({ kind: "device", addr: null, name: "This PC" });
  const [toasts, setToasts] = useState<{ id: number; msg: string; path?: string }[]>([]);
  const nextId = useRef(0);

  function toast(msg: string, path?: string) {
    const id = nextId.current++;
    setToasts((t) => [...t, { id, msg, path }].slice(-4));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }

  useEffect(() => { api.whoami().then((name) => setPlace((p) => p.kind === "device" && p.addr === null ? { ...p, name } : p)); }, []);

  useEffect(() => {
    const un = listen<string>("file-received", (e) => {
      const name = e.payload.split(/[\\/]/).pop();
      toast(`Received ${name}`, e.payload);
    });
    return () => { un.then((f) => f()); };
  }, []);

  return (
    <div className="app">
      <aside className="side">
        <div className="brand"><span className="logo">M</span> Mies Hub</div>
        <Devices place={place} setPlace={setPlace} />
        <Pairing toast={toast} />
      </aside>
      <main className="main">
        {place.kind === "dupes"
          ? <Duplicates toast={toast} />
          : <Browser key={place.addr ?? "local"} addr={place.addr} label={place.name} toast={toast} />}
      </main>
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <span>{t.msg}</span>
            {t.path && <button onClick={() => api.reveal(t.path!)}>Show</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
