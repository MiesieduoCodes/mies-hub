import { useEffect, useState } from "react";
import { api, Peer } from "./api";

export type Place = { kind: "device"; addr: string | null; name: string } | { kind: "dupes" };

type Props = { place: Place; setPlace: (p: Place) => void };

export default function Devices({ place, setPlace }: Props) {
  const [me, setMe] = useState("This PC");
  const [peers, setPeers] = useState<Peer[]>([]);

  useEffect(() => { api.whoami().then(setMe); }, []);
  useEffect(() => {
    const tick = () => api.peers().then(setPeers).catch(() => {});
    tick();
    const id = setInterval(tick, 2000);
    return () => clearInterval(id);
  }, []);

  // If the device we're looking at drops off, keep the view but show it offline.
  const isOn = (addr: string | null) => place.kind === "device" && place.addr === addr;

  return (
    <nav className="devices">
      <div className="label">This device</div>
      <button className={`dev ${isOn(null) ? "on" : ""}`} onClick={() => setPlace({ kind: "device", addr: null, name: me })}>
        <span className="dev-ico">💻</span>
        <span className="dev-text"><strong>{me}</strong><small>This PC</small></span>
      </button>

      <div className="label">Nearby <span className="count">{peers.length}</span></div>
      {peers.length === 0 && <p className="hint">Looking for devices on your Wi-Fi…</p>}
      {peers.map((p) => (
        <button key={p.addr} className={`dev ${isOn(p.addr) ? "on" : ""}`}
          onClick={() => setPlace({ kind: "device", addr: p.addr, name: p.name })}>
          <span className="dev-ico">{p.kind === "phone" ? "📱" : "💻"}<i className="dot" /></span>
          <span className="dev-text"><strong>{p.name}</strong><small>{p.addr.split(":")[0]}</small></span>
        </button>
      ))}

      <div className="label">Tools</div>
      <button className={`dev ${place.kind === "dupes" ? "on" : ""}`} onClick={() => setPlace({ kind: "dupes" })}>
        <span className="dev-ico">🧹</span>
        <span className="dev-text"><strong>Duplicates</strong><small>Free up space</small></span>
      </button>
    </nav>
  );
}
