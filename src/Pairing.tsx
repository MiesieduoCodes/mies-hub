import { useEffect, useState } from "react";
import { api } from "./api";

export default function Pairing({ toast }: { toast: (m: string) => void }) {
  const [code, setCode] = useState("");
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState("");

  useEffect(() => { api.getCode().then(setCode); }, []);

  async function save() {
    if (!/^\d{6}$/.test(input)) return toast("Code must be 6 digits");
    try {
      await api.setCode(input);
      setCode(input);
      setEditing(false);
      setInput("");
      toast("Pairing code saved");
    } catch (e) {
      toast(String(e));
    }
  }

  return (
    <div className="pairing">
      <small className="muted">Pairing code</small>
      {editing ? (
        <div className="pair-edit">
          <input autoFocus value={input} maxLength={6} inputMode="numeric" placeholder="6 digits"
            onChange={(e) => setInput(e.target.value.replace(/\D/g, ""))}
            onKeyDown={(e) => e.key === "Enter" && save()} />
          <button className="primary" onClick={save}>Save</button>
        </div>
      ) : (
        <button className="code" onClick={() => { setEditing(true); setInput(code); }} title="Use the same code on every device">
          {code.split("").join(" ")} <span className="muted">✎</span>
        </button>
      )}
    </div>
  );
}
