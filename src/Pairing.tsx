import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export default function Pairing() {
  const [code, setCode] = useState("");
  const [input, setInput] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => { invoke<string>("get_pair_code").then(setCode); }, []);

  async function save() {
    if (!/^\d{6}$/.test(input)) return setMsg("Code must be 6 digits");
    await invoke("set_pair_code", { code: input });
    setCode(input);
    setInput("");
    setMsg("Saved ✓");
  }

  return (
    <>
      <h2>Pairing</h2>
      <p>This device's code: <strong style={{ fontSize: 22, letterSpacing: 4 }}>{code}</strong></p>
      <input placeholder="Enter code from another device" value={input}
        onChange={(e) => setInput(e.target.value)} maxLength={6} />{" "}
      <button onClick={save}>Use this code</button>
      {msg && <small> {msg}</small>}
    </>
  );
}
