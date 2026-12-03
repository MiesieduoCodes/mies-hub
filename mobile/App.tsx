import { useCallback, useEffect, useRef, useState } from "react";
import {
  View, Text, Pressable, FlatList, StyleSheet, ActivityIndicator, TextInput, ScrollView,
  RefreshControl, BackHandler, Alert, AppState,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as Network from "expo-network";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";
import * as SecureStore from "expo-secure-store";
import * as IntentLauncher from "expo-intent-launcher";
import { File, UploadType } from "expo-file-system";
import {
  PORT, Info, Listing, Entry, startServer, phoneName, hasAllFiles, inbox, freeFile,
  info as localInfo, ls as localLs,
} from "./server";

type Peer = { name: string; addr: string; kind: "pc" | "phone"; info?: Info };
type Place = { addr: string | null; name: string }; // addr null = this phone

const C = {
  bg: "#0b0d12", card: "#151924", card2: "#1b2030", line: "#242a3a",
  text: "#e8ebf3", muted: "#8b93a7", accent: "#6d7cff", accent2: "#38bdf8", danger: "#ef4461", ok: "#34d399",
};

function fmt(b: number) {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i && b < 10 ? 1 : 0)} ${u[i]}`;
}
function icon(e: { name: string; dir: boolean }) {
  if (e.dir) return "📁";
  const n = e.name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|heic|bmp)$/.test(n)) return "🖼️";
  if (/\.(mp4|mkv|mov|avi|webm)$/.test(n)) return "🎬";
  if (/\.(mp3|wav|flac|m4a|ogg|opus)$/.test(n)) return "🎵";
  if (/\.(zip|rar|7z|tar|gz)$/.test(n)) return "🗜️";
  if (/\.pdf$/.test(n)) return "📕";
  if (/\.(docx?|txt|md)$/.test(n)) return "📝";
  if (/\.(apk|exe|msi|deb)$/.test(n)) return "📦";
  return "📄";
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <Mies />
    </SafeAreaProvider>
  );
}

function Mies() {
  const [key, setKey] = useState("");
  const keyRef = useRef("");
  const [peers, setPeers] = useState<Peer[]>([]);
  const [scanning, setScanning] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const [toast, setToast] = useState("");
  const [allFiles, setAllFiles] = useState(hasAllFiles());
  const [me, setMe] = useState<Info | null>(null);

  const say = useCallback((m: string) => {
    setToast(m);
    setTimeout(() => setToast((t) => (t === m ? "" : t)), 4000);
  }, []);

  useEffect(() => {
    SecureStore.getItemAsync("mies-key").then((k) => { if (k) { setKey(k); keyRef.current = k; } });
    setMe(localInfo());
    const server = startServer({
      key: () => keyRef.current,
      onReceived: (p) => say(`Received ${p.split("/").pop()}`),
    });
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") { setAllFiles(hasAllFiles()); setMe(localInfo()); }
    });
    return () => { server.close(); sub.remove(); };
  }, []);

  function saveKey(k: string) {
    const v = k.replace(/\D/g, "").slice(0, 6);
    setKey(v);
    keyRef.current = v;
    SecureStore.setItemAsync("mies-key", v);
  }

  const scan = useCallback(async () => {
    const k = keyRef.current;
    if (k.length !== 6) return say("Enter the same 6-digit code as your PCs");
    setScanning(true);
    try {
      const ip = await Network.getIpAddressAsync();
      const base = ip.split(".").slice(0, 3).join(".");
      const found: Peer[] = [];
      const probe = async (host: string) => {
        if (host === ip) return;
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1500);
        try {
          const r = await fetch(`http://${host}:${PORT}/info`, { signal: ctrl.signal, headers: { "x-mies-key": k } });
          if (!r.ok) return;
          const inf: Info = await r.json();
          found.push({ name: inf.name, addr: `${host}:${PORT}`, kind: inf.kind, info: inf });
        } catch { /* nobody there */ } finally { clearTimeout(t); }
      };
      for (let s = 1; s <= 254; s += 64) {
        await Promise.all(Array.from({ length: Math.min(64, 255 - s) }, (_, i) => probe(`${base}.${s + i}`)));
        setPeers([...found].sort((a, b) => a.name.localeCompare(b.name)));
      }
      if (!found.length) say(`No devices on ${base}.x. Same Wi-Fi and same code?`);
    } finally {
      setScanning(false);
    }
  }, [say]);

  useEffect(() => { if (key.length === 6) scan(); }, [key.length === 6]);

  // Tell PCs we exist so they list this phone.
  useEffect(() => {
    const id = setInterval(() => {
      for (const p of peers.filter((x) => x.kind === "pc")) {
        fetch(`http://${p.addr}/hello?name=${encodeURIComponent(phoneName())}&port=${PORT}`, {
          method: "POST", headers: { "x-mies-key": keyRef.current },
        }).catch(() => {});
      }
    }, 3000);
    return () => clearInterval(id);
  }, [peers]);

  if (place) return <DeviceScreen place={place} keyCode={key} back={() => setPlace(null)} say={say} toast={toast} />;

  return (
    <SafeAreaView style={s.root}>
      <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 60 }}
        refreshControl={<RefreshControl refreshing={scanning} onRefresh={scan} tintColor={C.accent} colors={[C.accent]} />}>
        <View style={s.brandRow}>
          <View style={s.logo}><Text style={s.logoText}>M</Text></View>
          <Text style={s.h1}>Mies</Text>
        </View>

        <Text style={s.label}>PAIRING CODE</Text>
        <TextInput style={s.code} placeholder="000000" placeholderTextColor="#3a4260"
          keyboardType="number-pad" maxLength={6} value={key} onChangeText={saveKey} />

        <Text style={s.label}>THIS PHONE</Text>
        <Pressable style={s.card} onPress={() => setPlace({ addr: null, name: phoneName() })}>
          <Text style={s.devIco}>📱</Text>
          <View style={{ flex: 1 }}>
            <Text style={s.name}>{phoneName()}</Text>
            {me && <Storage info={me} />}
            <Text style={s.small}>Visible to your PCs while Mies is open</Text>
          </View>
        </Pressable>
        {!allFiles && (
          <Pressable style={[s.card, { borderColor: "#f59e0b55" }]} onPress={() =>
            IntentLauncher.startActivityAsync("android.settings.MANAGE_APP_ALL_FILES_ACCESS_PERMISSION", { data: "package:com.mies.phone" })
              .catch(() => IntentLauncher.startActivityAsync("android.settings.MANAGE_ALL_FILES_ACCESS_PERMISSION"))}>
            <Text style={s.devIco}>🔓</Text>
            <View style={{ flex: 1 }}>
              <Text style={s.name}>Allow access to all files</Text>
              <Text style={s.small}>So your PCs can see your photos, downloads and other folders. Tap, then switch Mies on.</Text>
            </View>
          </Pressable>
        )}

        <View style={s.labelRow}>
          <Text style={s.label}>NEARBY</Text>
          <Pressable onPress={scan} disabled={scanning}>
            {scanning ? <ActivityIndicator color={C.accent} /> : <Text style={s.link}>Scan</Text>}
          </Pressable>
        </View>
        {peers.length === 0 && !scanning && <Text style={s.small}>Pull down to look for your PCs.</Text>}
        {peers.map((p) => (
          <Pressable key={p.addr} style={s.card} onPress={() => setPlace({ addr: p.addr, name: p.name })}>
            <View>
              <Text style={s.devIco}>{p.kind === "phone" ? "📱" : "💻"}</Text>
              <View style={s.dot} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={s.name}>{p.name}</Text>
              {p.info && <Storage info={p.info} />}
              <Text style={s.small}>{p.info?.os === "windows" ? "Windows" : p.info?.os === "linux" ? "Linux" : p.info?.os} · {p.addr.split(":")[0]}</Text>
            </View>
            <Text style={s.chev}>›</Text>
          </Pressable>
        ))}
      </ScrollView>
      {!!toast && <View style={s.toast}><Text style={s.toastText}>{toast}</Text></View>}
    </SafeAreaView>
  );
}

function Storage({ info }: { info: Info }) {
  const total = info.disks.reduce((a, d) => a + d.total, 0);
  const free = info.disks.reduce((a, d) => a + d.free, 0);
  if (!total) return null;
  const pct = ((total - free) / total) * 100;
  return (
    <View style={{ marginVertical: 6 }}>
      <View style={s.bar}><View style={[s.barFill, { width: `${pct}%`, backgroundColor: pct > 90 ? C.danger : C.accent }]} /></View>
      <Text style={s.small}>{fmt(free)} free of {fmt(total)}</Text>
    </View>
  );
}

function DeviceScreen({ place, keyCode, back, say, toast }: {
  place: Place; keyCode: string; back: () => void; say: (m: string) => void; toast: string;
}) {
  const [list, setList] = useState<Listing | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const headers = { "x-mies-key": keyCode };
  const base = place.addr ? `http://${place.addr}` : "";

  const go = useCallback(async (path: string) => {
    setLoading(true);
    setError("");
    try {
      if (!place.addr) setList(localLs(path));
      else {
        const r = await fetch(`${base}/ls?path=${encodeURIComponent(path)}`, { headers });
        if (!r.ok) throw new Error(r.status === 401 ? "Pairing codes don't match" : await r.text());
        setList(await r.json());
      }
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setLoading(false);
    }
  }, [place.addr]);

  useEffect(() => {
    go("");
    if (!place.addr) setInfo(localInfo());
    else fetch(`${base}/info`, { headers }).then((r) => r.json()).then(setInfo).catch(() => {});
  }, [place.addr]);

  // Android back button walks up folders first.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (list && list.parent !== null) { go(list.parent); return true; }
      back();
      return true;
    });
    return () => sub.remove();
  }, [list, back, go]);

  async function open(e: Entry) {
    if (e.dir) return go(e.path);
    if (!place.addr) {
      return Sharing.shareAsync("file://" + e.path.split("/").map(encodeURIComponent).join("/")).catch((err) => say(String(err)));
    }
    setBusy(`Copying ${e.name}…`);
    try {
      const dest = freeFile(inbox(), e.name.replace(/^.*[\\/]/, ""));
      const file = await File.downloadFileAsync(`${base}/get?path=${encodeURIComponent(e.path)}`, dest, { headers });
      setBusy("");
      Alert.alert("Saved to phone", `${e.name}\n→ ${inbox()}`, [
        { text: "OK" },
        { text: "Open / share", onPress: () => Sharing.shareAsync(file.uri) },
      ]);
    } catch (err) {
      setBusy("");
      say(`Copy failed: ${err}`);
    }
  }

  async function sendHere() {
    if (!place.addr || !list?.path) return;
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (res.canceled) return;
    try {
      for (const [i, f] of res.assets.entries()) {
        setBusy(`Sending ${i + 1}/${res.assets.length}…`);
        const r = await new File(f.uri).upload(
          `${base}/put?dir=${encodeURIComponent(list.path)}&name=${encodeURIComponent(f.name)}`,
          { httpMethod: "POST", uploadType: UploadType.BINARY_CONTENT, headers },
        );
        if (r.status < 200 || r.status >= 300) throw new Error(r.body);
      }
      say(`Sent ${res.assets.length} file(s) to ${place.name}`);
      go(list.path);
    } catch (e) {
      say(`Send failed: ${e}`);
    } finally {
      setBusy("");
    }
  }

  const where = list?.path ? list.path.split(/[\\/]/).filter(Boolean).slice(-2).join(" › ") : "Top";

  return (
    <SafeAreaView style={s.root}>
      <View style={s.topbar}>
        <Pressable onPress={() => (list?.parent != null ? go(list.parent) : back())} hitSlop={12}>
          <Text style={s.backArrow}>‹</Text>
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={s.title} numberOfLines={1}>{place.addr ? "💻" : "📱"} {place.name}</Text>
          <Text style={s.small} numberOfLines={1}>{where}</Text>
        </View>
        <Pressable onPress={back} hitSlop={12}><Text style={s.link}>Done</Text></Pressable>
      </View>

      {info && !list?.path && <View style={{ paddingHorizontal: 20 }}><Storage info={info} /></View>}

      {error ? (
        <Text style={[s.empty, { color: C.danger }]}>{error}</Text>
      ) : (
        <FlatList
          data={list?.entries ?? []}
          keyExtractor={(e) => e.path}
          contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 100 }}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={() => go(list?.path ?? "")} colors={[C.accent]} />}
          ListEmptyComponent={loading ? undefined : <Text style={s.empty}>Nothing here.</Text>}
          renderItem={({ item }) => (
            <Pressable style={({ pressed }) => [s.row, pressed && { backgroundColor: C.card2 }]} onPress={() => open(item)}>
              <Text style={s.rowIco}>{icon(item)}</Text>
              <View style={{ flex: 1 }}>
                <Text style={s.rowName} numberOfLines={1}>{item.name}</Text>
                {!item.dir && <Text style={s.small}>{fmt(item.size)}{item.modified ? ` · ${new Date(item.modified).toLocaleDateString()}` : ""}</Text>}
              </View>
              {item.dir ? <Text style={s.chev}>›</Text> : place.addr ? <Text style={s.get}>⬇</Text> : null}
            </Pressable>
          )}
        />
      )}

      {place.addr && list?.path ? (
        <Pressable style={s.fab} onPress={sendHere}><Text style={s.fabText}>⬆ Send files here</Text></Pressable>
      ) : null}
      {!!busy && <View style={s.toast}><ActivityIndicator color={C.text} /><Text style={s.toastText}>{busy}</Text></View>}
      {!busy && !!toast && <View style={s.toast}><Text style={s.toastText}>{toast}</Text></View>}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 },
  logo: { width: 40, height: 40, borderRadius: 12, backgroundColor: C.accent, alignItems: "center", justifyContent: "center" },
  logoText: { color: "#fff", fontWeight: "800", fontSize: 20 },
  h1: { color: C.text, fontSize: 30, fontWeight: "700" },
  label: { color: C.muted, fontSize: 11, letterSpacing: 1.2, marginTop: 22, marginBottom: 8, fontWeight: "600" },
  labelRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  link: { color: C.accent2, fontWeight: "600", fontSize: 15 },
  code: { backgroundColor: C.card, borderColor: C.line, borderWidth: 1, borderRadius: 14, color: C.text, padding: 14, fontSize: 26, letterSpacing: 10, fontWeight: "600" },
  card: { backgroundColor: C.card, borderColor: C.line, borderWidth: 1, borderRadius: 16, padding: 14, marginBottom: 10, flexDirection: "row", alignItems: "center", gap: 12 },
  devIco: { fontSize: 30 },
  dot: { position: "absolute", right: -2, bottom: 2, width: 10, height: 10, borderRadius: 5, backgroundColor: C.ok, borderWidth: 2, borderColor: C.card },
  name: { color: C.text, fontSize: 16, fontWeight: "600" },
  small: { color: C.muted, fontSize: 12, marginTop: 2 },
  chev: { color: C.muted, fontSize: 26, paddingHorizontal: 4 },
  bar: { height: 6, backgroundColor: C.line, borderRadius: 6, overflow: "hidden" },
  barFill: { height: 6, borderRadius: 6 },
  topbar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomColor: C.line, borderBottomWidth: 1 },
  backArrow: { color: C.text, fontSize: 34, lineHeight: 36, paddingHorizontal: 4 },
  title: { color: C.text, fontSize: 18, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, paddingHorizontal: 8, borderRadius: 12 },
  rowIco: { fontSize: 24, width: 32, textAlign: "center" },
  rowName: { color: C.text, fontSize: 15 },
  get: { color: C.accent2, fontSize: 18, paddingHorizontal: 6 },
  empty: { color: C.muted, textAlign: "center", padding: 32 },
  fab: { position: "absolute", right: 20, bottom: 30, backgroundColor: C.accent, borderRadius: 28, paddingVertical: 14, paddingHorizontal: 20, elevation: 6 },
  fabText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  toast: { position: "absolute", left: 20, right: 20, bottom: 96, backgroundColor: C.card2, borderColor: C.line, borderWidth: 1, borderRadius: 12, padding: 12, flexDirection: "row", gap: 10, alignItems: "center" },
  toastText: { color: C.text, flex: 1 },
});
