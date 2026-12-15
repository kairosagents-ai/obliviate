import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";

export type Container = "text" | "table" | "tree" | "code" | "scan" | "binary";
export type Group = { glob: string; container: Container; files: number; bytes: number; example: string };

export const container = (f: string): Container => {
  const e = extname(f).toLowerCase();
  if ([".md", ".txt", ".rtf"].includes(e)) return "text";
  if ([".csv", ".tsv"].includes(e)) return "table";
  if ([".json", ".yaml", ".yml", ".toml", ".xml"].includes(e)) return "tree";
  if ([".py", ".sh", ".js", ".ts", ".mjs", ".sql"].includes(e) || basename(f) === "Dockerfile") return "code";
  if ([".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".gif"].includes(e)) return "scan";
  return "binary";
};

const readsAsText = (abs: string) => {
  const fd = openSync(abs, "r"), buf = Buffer.alloc(8192);
  const n = readSync(fd, buf, 0, buf.length, 0);
  closeSync(fd);
  const head = buf.subarray(0, n);
  if (n === 0) return true;
  if (head.includes(0)) return false;
  try { new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: n === buf.length }); return true; } catch { return false; }
};
export const containerOf = (abs: string): Container => {
  const byName = container(abs);
  return byName === "binary" && readsAsText(abs) ? "text" : byName;
};

export const inventory = (folder: string) => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  const files = walk(folder).map((p) => relative(folder, p)).sort();
  const size = (f: string) => statSync(join(folder, f)).size;
  const kinds = new Map(files.map((f) => [f, containerOf(join(folder, f))]));
  const kind = (f: string) => kinds.get(f) ?? containerOf(join(folder, f));

  const signature = new Map<string, string>();
  for (const f of files) {
    const d = dirname(f);
    signature.set(d, [...(signature.get(d) ?? "").split("|").filter(Boolean), extname(f) || basename(f)].sort().join("|"));
  }
  const variable = new Set<string>();
  const byParent = new Map<string, Map<string, string[]>>();
  for (const d of signature.keys()) {
    if (d === ".") continue;
    const parent = dirname(d), sig = signature.get(d)!;
    const m = byParent.get(parent) ?? new Map<string, string[]>();
    m.set(sig, [...(m.get(sig) ?? []), d]);
    byParent.set(parent, m);
  }
  for (const m of byParent.values()) for (const dirs of m.values()) if (dirs.length >= 2) dirs.forEach((d) => variable.add(d));
  const normalizeDir = (d: string) => {
    const parts = d.split("/");
    return parts.map((_, i) => (variable.has(parts.slice(0, i + 1).join("/")) ? "*" : parts[i])).join("/").replace(/\d{4}-\d{2}-\d{2}[^/]*/g, "<date>").replace(/\d+/g, "<n>");
  };
  const pattern = (f: string) => normalizeDir(dirname(f)) + "/*" + (extname(f) || `(${basename(f)})`);

  const groups = new Map<string, string[]>();
  for (const f of files) groups.set(pattern(f), [...(groups.get(pattern(f)) ?? []), f]);
  const list: Group[] = [...groups.entries()].map(([glob, fs]) => ({ glob, container: kind(fs[0]), files: fs.length, bytes: fs.reduce((a, f) => a + size(f), 0), example: fs[0] }));
  return { files, size, pattern, groups, inventory: list, container: kind };
};
