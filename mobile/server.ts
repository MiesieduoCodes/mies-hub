// Tiny HTTP server so laptops can browse this phone (same routes as Mies Hub on PC).
import TcpSocket from "react-native-tcp-socket";
import { Buffer } from "buffer";
import { Platform } from "react-native";
import { Directory, File, FileMode, Paths } from "expo-file-system";

export const PORT = 48700;
const SHARED = "/storage/emulated/0";

export type Entry = { name: string; path: string; dir: boolean; size: number; modified: number };
export type Listing = { path: string; parent: string | null; entries: Entry[] };
export type Disk = { name: string; mount: string; total: number; free: number };
export type Info = { name: string; kind: "pc" | "phone"; os: string; disks: Disk[]; roots: { name: string; path: string }[] };

const stripScheme = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, "")).replace(/\/$/, "");
const toUri = (path: string) => "file://" + path.split("/").map(encodeURIComponent).join("/");

export function phoneName() {
  const c = Platform.constants as unknown as { Brand?: string; Model?: string };
  const brand = c.Brand ? c.Brand[0].toUpperCase() + c.Brand.slice(1) : "";
  return [brand, c.Model].filter(Boolean).join(" ") || "Phone";
}

/** True when the app may read all of shared storage ("All files access"). */
export function hasAllFiles() {
  try {
    new Directory(toUri(SHARED)).list();
    return true;
  } catch {
    return false;
  }
}

export function storageRoot() {
  return hasAllFiles() ? SHARED : stripScheme(Paths.document.uri);
}

export function inbox() {
  const dir = new Directory(toUri(storageRoot() + (hasAllFiles() ? "/Download/Mies" : "/Mies")));
  if (!dir.exists) dir.create({ intermediates: true });
  return stripScheme(dir.uri);
}

export function info(): Info {
  const root = storageRoot();
  return {
    name: phoneName(),
    kind: "phone",
    os: "android",
    disks: [{ name: "Phone", mount: root, total: Paths.totalDiskSpace, free: Paths.availableDiskSpace }],
    roots: [
      { name: hasAllFiles() ? "Phone storage" : "Mies app folder", path: root },
      { name: "Received (Mies)", path: inbox() },
    ],
  };
}

export function ls(path: string): Listing {
  if (!path) {
    const entries = info().roots.map((r) => ({ name: r.name, path: r.path, dir: true, size: 0, modified: 0 }));
    return { path: "", parent: null, entries };
  }
  const items = new Directory(toUri(path)).list();
  const entries: Entry[] = items.map((it) => {
    const dir = it instanceof Directory;
    let size = 0;
    let modified = 0;
    if (!dir) {
      try { size = (it as File).size ?? 0; } catch { /* unreadable */ }
      try { modified = (it as File).modificationTime ?? 0; } catch { /* unreadable */ }
    }
    return { name: it.name, path: `${path}/${it.name}`, dir, size, modified };
  });
  entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  const isRoot = info().roots.some((r) => r.path === path);
  const parent = isRoot ? "" : path.slice(0, path.lastIndexOf("/")) || "";
  return { path, parent, entries };
}

export function freeFile(dir: string, name: string) {
  const safe = name.replace(/[\\/]/g, "_");
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const ext = dot > 0 ? safe.slice(dot) : "";
  for (let i = 0; ; i++) {
    const f = new File(toUri(`${dir}/${i ? `${stem} (${i})${ext}` : safe}`));
    if (!f.exists) return f;
  }
}

// ---------- HTTP plumbing ----------
type Req = { method: string; route: string; q: Record<string, string>; headers: Record<string, string> };

function parseHead(head: string): Req {
  const [first, ...lines] = head.split("\r\n");
  const [method, target = "/"] = first.split(" ");
  const [route, qs = ""] = target.split("?");
  const q: Record<string, string> = {};
  for (const part of qs.split("&").filter(Boolean)) {
    const i = part.indexOf("=");
    const k = decodeURIComponent((i < 0 ? part : part.slice(0, i)).replace(/\+/g, " "));
    q[k] = i < 0 ? "" : decodeURIComponent(part.slice(i + 1).replace(/\+/g, " "));
  }
  const headers: Record<string, string> = {};
  for (const l of lines) {
    const i = l.indexOf(":");
    if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
  }
  return { method, route, q, headers };
}

const STATUS: Record<number, string> = { 200: "OK", 400: "Bad Request", 401: "Unauthorized", 404: "Not Found", 500: "Server Error" };

type Sock = ReturnType<typeof TcpSocket.createConnection>;

function reply(sock: Sock, code: number, body: string | Buffer, type = "text/plain; charset=utf-8") {
  const buf = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  sock.write(`HTTP/1.1 ${code} ${STATUS[code] ?? ""}\r\nContent-Type: ${type}\r\nContent-Length: ${buf.length}\r\nConnection: close\r\n\r\n`);
  sock.end(buf);
}
const json = (sock: Sock, v: unknown) => reply(sock, 200, JSON.stringify(v), "application/json");

async function sendFile(sock: Sock, path: string) {
  const file = new File(toUri(path));
  if (!file.exists) return reply(sock, 404, "file not found");
  const h = file.open(FileMode.ReadOnly);
  try {
    const len = h.size ?? 0;
    const name = path.split("/").pop()!.replace(/"/g, "");
    sock.write(`HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: ${len}\r\nContent-Disposition: attachment; filename="${name}"\r\nConnection: close\r\n\r\n`);
    while (true) {
      const chunk = await h.readBytes(256 * 1024);
      if (!chunk.length) break;
      if (!sock.write(Buffer.from(chunk))) await new Promise<void>((r) => sock.once("drain", () => r()));
    }
    sock.end();
  } finally {
    h.close();
  }
}

export type ServerHooks = { key: () => string; onReceived: (path: string, from: string) => void };

export function startServer(hooks: ServerHooks) {
  const server = TcpSocket.createServer({ noDelay: true }, (sock) => {
    let head = Buffer.alloc(0);
    let req: Req | null = null;
    // Upload state
    let out: ReturnType<File["open"]> | null = null;
    let outPath = "";
    let left = 0;

    const finishUpload = () => {
      out?.close();
      out = null;
      hooks.onReceived(outPath, sock.remoteAddress ?? "");
      reply(sock, 200, outPath);
    };

    const handle = async (r: Req, rest: Buffer) => {
      if (r.headers["x-mies-key"] !== hooks.key()) return reply(sock, 401, "wrong pairing code");
      try {
        switch (r.route) {
          case "/ping": return reply(sock, 200, phoneName());
          case "/info": return json(sock, info());
          case "/ls": return json(sock, ls(r.q.path ?? ""));
          case "/get": return await sendFile(sock, r.q.path ?? "");
          case "/files": return json(sock, ls(inbox()).entries.filter((e) => !e.dir).map((e) => ({ name: e.name, size: e.size })));
          case "/download": return await sendFile(sock, `${inbox()}/${(r.q.name ?? "").replace(/[\\/]/g, "_")}`);
          case "/put":
          case "/upload": {
            if (r.method !== "POST") return reply(sock, 400, "POST only");
            const dir = r.route === "/put" ? r.q.dir ?? "" : inbox();
            if (!new Directory(toUri(dir)).exists) return reply(sock, 404, "folder not found");
            const f = freeFile(dir, r.q.name || "file");
            f.create();
            out = f.open(FileMode.Truncate);
            outPath = stripScheme(f.uri);
            left = parseInt(r.headers["content-length"] ?? "0", 10) || 0;
            if (rest.length) { out.writeBytesSync(rest.subarray(0, left)); left -= Math.min(rest.length, left); }
            if (left <= 0) finishUpload();
            return;
          }
          default: return reply(sock, 404, "unknown route");
        }
      } catch (e) {
        reply(sock, 500, String(e));
      }
    };

    sock.on("data", (d) => {
      const data = typeof d === "string" ? Buffer.from(d) : Buffer.from(d as Uint8Array);
      if (out) {
        const part = data.subarray(0, left);
        out.writeBytesSync(part);
        left -= part.length;
        if (left <= 0) finishUpload();
        return;
      }
      if (req) return;
      head = Buffer.concat([head, data]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > 64 * 1024) sock.destroy();
        return;
      }
      req = parseHead(head.toString("latin1", 0, end));
      handle(req, Buffer.from(head.subarray(end + 4)));
    });
    sock.on("error", () => { out?.close(); out = null; });
    sock.on("close", () => { out?.close(); out = null; });
  });
  server.listen({ port: PORT, host: "0.0.0.0" });
  return server;
}
