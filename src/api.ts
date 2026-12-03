import { invoke } from "@tauri-apps/api/core";

export type Disk = { name: string; mount: string; total: number; free: number };
export type Root = { name: string; path: string };
export type Info = { name: string; kind: "pc" | "phone"; os: string; disks: Disk[]; roots: Root[] };
export type Entry = { name: string; path: string; dir: boolean; size: number; modified: number };
export type Listing = { path: string; parent: string | null; entries: Entry[] };
export type Peer = { name: string; addr: string; kind: "pc" | "phone" };

/** addr = null means this computer. */
export const api = {
  info: (addr: string | null) => invoke<Info>("device_info", { addr }),
  ls: (addr: string | null, path: string) => invoke<Listing>("list_dir", { addr, path }),
  fetch: (addr: string, path: string) => invoke<string>("fetch_file", { addr, path }),
  put: (addr: string, dir: string, paths: string[]) => invoke<number>("put_files", { addr, dir, paths }),
  open: (path: string) => invoke("open_local", { path }),
  reveal: (path: string) => invoke("reveal_local", { path }),
  peers: () => invoke<Peer[]>("get_peers"),
  whoami: () => invoke<string>("whoami"),
  getCode: () => invoke<string>("get_pair_code"),
  setCode: (code: string) => invoke("set_pair_code", { code }),
};

const units = ["B", "KB", "MB", "GB", "TB"];
export function size(b: number) {
  let i = 0;
  while (b >= 1024 && i < units.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i && b < 10 ? 1 : 0)} ${units[i]}`;
}

export function when(ms: number) {
  if (!ms) return "";
  const d = new Date(ms);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}

const kinds: [RegExp, string][] = [
  [/\.(png|jpe?g|gif|webp|bmp|heic|svg)$/i, "🖼️"],
  [/\.(mp4|mkv|mov|avi|webm)$/i, "🎬"],
  [/\.(mp3|wav|flac|m4a|ogg|opus)$/i, "🎵"],
  [/\.(zip|rar|7z|tar|gz|xz)$/i, "🗜️"],
  [/\.(pdf)$/i, "📕"],
  [/\.(docx?|txt|md|rtf|odt)$/i, "📝"],
  [/\.(xlsx?|csv)$/i, "📊"],
  [/\.(pptx?)$/i, "📽️"],
  [/\.(apk|exe|msi|deb|appimage)$/i, "📦"],
  [/\.(rs|ts|tsx|js|json|py|cs|html|css|sh)$/i, "🧩"],
];
export function icon(e: { name: string; dir: boolean }) {
  if (e.dir) return "📁";
  return kinds.find(([re]) => re.test(e.name))?.[1] ?? "📄";
}
