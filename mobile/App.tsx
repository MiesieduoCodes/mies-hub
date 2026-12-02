import { useEffect, useState } from "react";
import { View, Text, Pressable, FlatList, StyleSheet, ActivityIndicator, TextInput } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as Network from "expo-network";
import * as DocumentPicker from "expo-document-picker";
import * as Sharing from "expo-sharing";
import * as SecureStore from "expo-secure-store";
import { File, Paths, UploadType } from "expo-file-system";

const PORT = 48700;
type Peer = { name: string; addr: string };
type RemoteFile = { name: string; size: number };
const mb = (b: number) => (b / 1024 ** 2).toFixed(1) + " MB";

async function ping(ip: string, key: string): Promise<Peer | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1500);
  try {
    const r = await fetch(`http://${ip}:${PORT}/ping`, { signal: ctrl.signal, headers: { "x-mies-key": key } });
    if (!r.ok) return null;
    return { name: await r.text(), addr: `${ip}:${PORT}` };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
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
  const [peers, setPeers] = useState<Peer[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [browsing, setBrowsing] = useState<Peer | null>(null);
  const [files, setFiles] = useState<RemoteFile[]>([]);

  useEffect(() => {
    SecureStore.getItemAsync("mies-key").then((k) => k && setKey(k));
  }, []);
  const saveKey = (k: string) => {
    setKey(k);
    SecureStore.setItemAsync("mies-key", k);
  };
  const headers = { "x-mies-key": key };

  async function scan() {
    if (key.length !== 6) return setStatus("Enter your 6-digit pairing code first");
    setBusy(true);
    setPeers([]);
    setStatus("Looking for laptops…");
    const ip = await Network.getIpAddressAsync();
    const base = ip.split(".").slice(0, 3).join(".");
    const found: Peer[] = [];
    for (let start = 1; start <= 254; start += 64) {
      const batch = Array.from({ length: Math.min(64, 255 - start) }, (_, i) => ping(`${base}.${start + i}`, key));
      for (const p of await Promise.all(batch)) if (p) found.push(p);
      setPeers([...found]);
    }
    setStatus(found.length ? "" : `No paired laptops on ${base}.x, check the code and Wi-Fi`);
    setBusy(false);
  }

  async function sendTo(p: Peer) {
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (res.canceled) return;
    for (const [i, f] of res.assets.entries()) {
      setStatus(`Sending ${i + 1}/${res.assets.length} to ${p.name}…`);
      try {
        const r = await new File(f.uri).upload(
          `http://${p.addr}/upload?name=${encodeURIComponent(f.name)}`,
          { httpMethod: "POST", uploadType: UploadType.BINARY_CONTENT, headers }
        );
        if (r.status < 200 || r.status >= 300) throw new Error(r.body);
      } catch (e) {
        setStatus(`Failed: ${e}`);
        return;
      }
    }
    setStatus(`Sent ${res.assets.length} file(s) to ${p.name} ✓`);
  }

  async function browse(p: Peer) {
    setBrowsing(p);
    setFiles([]);
    setStatus("Loading files…");
    try {
      const r = await fetch(`http://${p.addr}/files`, { headers });
      if (!r.ok) throw new Error(await r.text());
      setFiles(await r.json());
      setStatus("");
    } catch (e) {
      setStatus(`Failed: ${e}`);
    }
  }

  async function download(f: RemoteFile) {
    if (!browsing) return;
    setStatus(`Downloading ${f.name}…`);
    try {
      const dest = new File(Paths.cache, f.name);
      if (dest.exists) dest.delete();
      const file = await File.downloadFileAsync(
        `http://${browsing.addr}/download?name=${encodeURIComponent(f.name)}`,
        dest,
        { headers }
      );
      setStatus(`Downloaded ${f.name} ✓`);
      await Sharing.shareAsync(file.uri);
    } catch (e) {
      setStatus(`Failed: ${e}`);
    }
  }

  if (browsing) {
    return (
      <SafeAreaView style={s.root}>
        <Pressable onPress={() => setBrowsing(null)}>
          <Text style={s.back}>‹ Back</Text>
        </Pressable>
        <Text style={s.h1}>{browsing.name}</Text>
        <Text style={s.muted}>Downloads/Mies</Text>
        <FlatList
          style={{ marginTop: 12 }}
          data={files}
          keyExtractor={(f) => f.name}
          ListEmptyComponent={<Text style={s.muted}>Folder is empty.</Text>}
          renderItem={({ item }) => (
            <View style={s.card}>
              <View style={{ flex: 1, marginRight: 10 }}>
                <Text style={s.name} numberOfLines={1}>{item.name}</Text>
                <Text style={s.muted}>{mb(item.size)}</Text>
              </View>
              <Pressable style={s.btnSmall} onPress={() => download(item)}>
                <Text style={s.btnText}>Get</Text>
              </Pressable>
            </View>
          )}
        />
        {!!status && <Text style={s.muted}>{status}</Text>}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.root}>
      <Text style={s.h1}>Mies</Text>
      <TextInput
        style={s.input}
        placeholder="Pairing code"
        placeholderTextColor="#9aa3b2"
        keyboardType="number-pad"
        maxLength={6}
        value={key}
        onChangeText={saveKey}
      />
      <Pressable style={s.btn} onPress={scan} disabled={busy}>
        {busy ? <ActivityIndicator color="#fff" /> : <Text style={s.btnText}>Find laptops</Text>}
      </Pressable>
      <FlatList
        data={peers}
        keyExtractor={(p) => p.addr}
        renderItem={({ item }) => (
          <View style={s.card}>
            <View style={{ flex: 1 }}>
              <Text style={s.name}>{item.name}</Text>
              <Text style={s.muted}>{item.addr}</Text>
            </View>
            <Pressable style={[s.btnSmall, { marginRight: 8 }]} onPress={() => browse(item)}>
              <Text style={s.btnText}>Browse</Text>
            </Pressable>
            <Pressable style={s.btnSmall} onPress={() => sendTo(item)}>
              <Text style={s.btnText}>Send</Text>
            </Pressable>
          </View>
        )}
      />
      {!!status && <Text style={s.muted}>{status}</Text>}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0f1115", padding: 20 },
  h1: { color: "#e6e8ee", fontSize: 32, fontWeight: "700", marginBottom: 4 },
  back: { color: "#3b82f6", fontSize: 16, marginBottom: 12 },
  input: { backgroundColor: "#181b22", borderColor: "#2a2f3a", borderWidth: 1, borderRadius: 10, color: "#e6e8ee", padding: 12, fontSize: 20, letterSpacing: 6, marginTop: 12 },
  btn: { backgroundColor: "#3b82f6", padding: 14, borderRadius: 10, alignItems: "center", marginVertical: 16 },
  btnSmall: { backgroundColor: "#3b82f6", paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8 },
  btnText: { color: "#fff", fontWeight: "600" },
  card: { backgroundColor: "#181b22", borderColor: "#2a2f3a", borderWidth: 1, borderRadius: 10, padding: 14, marginBottom: 10, flexDirection: "row", alignItems: "center" },
  name: { color: "#e6e8ee", fontSize: 16, fontWeight: "600" },
  muted: { color: "#9aa3b2", marginTop: 4 },
});
