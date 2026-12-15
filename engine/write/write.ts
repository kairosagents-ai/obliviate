import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { cpus } from "node:os";
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { inventory } from "../lib/inventory.ts";
import { loadPage, readPages } from "../lib/ocr.ts";
import { defaults as policyDefaults, policyGroups } from "../lib/policy.ts";
import { fakesOf, renamePaths } from "../lib/rename.ts";

const [folder, surveyPath, mapDir, ocrDir, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
const PY = flag("python", process.env.OCR_PY ?? ".venv/bin/python");
const LABEL = process.argv.find((a) => a.startsWith("--label="))?.slice(8) ?? "";
if (!outDir) throw new Error("usage: write.ts <folder> <survey.json> <map dir> <ocr dir> <out dir> [--python=<venv python>] [--label=<text for the summary sheet>]");
if (!existsSync(PY)) throw new Error(`no python at ${PY}: create the venv (see engine/ocr-py/README.md) or pass --python=`);
const pngSize = (png: string) => { const b = readFileSync(png); if (b.toString("ascii", 1, 4) !== "PNG") throw new Error(`${png} is not a PNG`); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

type Rep = { kind: "text" | "page"; file: string; line?: number; at?: number; page?: number; boxes?: number[][]; refs?: string[]; text: string; type: string; new: string | null; action: "replace" | "box" | "blank" | "none" };
const survey = JSON.parse(readFileSync(surveyPath, "utf8"));
const repPath = join(mapDir, "replacements.jsonl");
if (!existsSync(repPath)) throw new Error(`no ${repPath}: run map first`);
const reps: Rep[] = readFileSync(repPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const inv = inventory(folder);
const fate = new Map<string, string>(survey.groups.map((g: any) => [g.glob, g.fate]));
const unknown = inv.inventory.filter((g) => (fate.get(g.glob) ?? "unknown") === "unknown").map((g) => g.glob);
if (unknown.length) throw new Error(`these groups still have fate unknown; decide them in the survey before writing: ${unknown.join(", ")}`);
const out = join(outDir, "out");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const byFile = new Map<string, Rep[]>();
for (const r of reps) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
const log: object[] = [], flags: object[] = [];
const counts = { copied: 0, rewritten: 0, painted: 0, binary: 0, changes: 0, textChanges: 0, pageChanges: 0, boxes: 0 };
const perFile: { file: string; how: string; changes: number }[] = [];
const jobs: { format: string; out: string; pages: { png: string; out: string; boxes: { x: number; y: number; w: number; h: number; text: string | null; fill: string }[] }[] }[] = [];
rmSync(join(outDir, "pages"), { recursive: true, force: true });
const pageIndex = inv.files.some((f) => fate.get(inv.pattern(f)) === "transform" && inv.container(f) === "scan") ? readPages(ocrDir) : null;

const parses = (text: string) => { try { JSON.parse(text); return true; } catch { return false; } };
const writeText = (file: string, list: Rep[]) => {
  const input = readFileSync(join(folder, file), "utf8");
  const lines = input.split("\n");
  const byLine = new Map<number, Rep[]>();
  for (const r of list) byLine.set(r.line!, [...(byLine.get(r.line!) ?? []), r]);
  let changes = 0;
  for (const [n, rs] of byLine) {
    let line = lines[n];
    if (line === undefined) throw new Error(`${file}: line ${n} does not exist; the input changed since locate`);
    const kept: Rep[] = [];
    for (const r of [...rs].sort((a, b) => b.text.length - a.text.length || a.at! - b.at!)) {
      const hit = kept.find((k) => r.at! < k.at! + k.text.length && k.at! < r.at! + r.text.length);
      if (hit) { flags.push({ kind: "overlap", file, line: n, at: r.at, type: r.type, text: r.text, why: `overlaps the longer ${hit.type} replacement at ${hit.at}, which is applied instead` }); continue; }
      kept.push(r);
    }
    for (const r of kept.sort((a, b) => b.at! - a.at!)) {
      if (line.slice(r.at!, r.at! + r.text.length) !== r.text) throw new Error(`${file}:${n}@${r.at}: the text at the address is not the located value; the input changed since locate`);
      if (r.action === "none" || r.new === null) { if ((r as any).by !== "sentinel") flags.push({ kind: "left-in-place", file, line: n, at: r.at, type: r.type, text: r.text, why: "no replacement from map" }); continue; }
      line = line.slice(0, r.at!) + r.new + line.slice(r.at! + r.text.length);
      log.push({ kind: "text", file, line: n, at: r.at, old: r.text, new: r.new, type: r.type });
      changes++;
    }
    lines[n] = line;
  }
  const output = lines.join("\n");
  if (extname(file).toLowerCase() === ".json" && parses(input) && !parses(output)) throw new Error(`${file}: valid JSON on input, not after replacement; a fake broke the file's shape`);
  mkdirSync(dirname(join(out, file)), { recursive: true });
  writeFileSync(join(out, file), output);
  return changes;
};
const formatOf = (file: string) => { const e = extname(file).toLowerCase(); return e === ".pdf" ? "pdf" : e === ".tif" || e === ".tiff" ? "tiff" : e === ".jpg" || e === ".jpeg" ? "jpeg" : e === ".png" ? "png" : null; };
const PAD = 2;
const paintScan = (file: string, list: Rep[]) => {
  const format = formatOf(file);
  if (!format) throw new Error(`${file}: no way to write a ${extname(file)} scan back`);
  const pages = pageIndex!.pages.filter((p) => p.file === file).sort((a, b) => a.page - b.page);
  if (!pages.length) throw new Error(`${file}: OCR has no pages for it`);
  let changes = 0;
  const job = { format, src: join(folder, file), out: join(out, file), pages: pages.map((p) => {
    const boxes: { x: number; y: number; w: number; h: number; iw: number; ih: number; lh: number; text: string | null; fill: string }[] = [];
    let ocrLines: { words: { box: number[] }[] }[] | null = null;
    const lineInk = (refs: string[] | undefined): number | null => {
      const ids = [...new Set((refs ?? []).map((ref) => /^L(\d+)[.:]\d+$/.exec(String(ref).trim())?.[1]).filter((v) => v !== undefined).map(Number))];
      if (!ids.length) return null;
      ocrLines ??= loadPage(ocrDir, p).lines;
      const heights = ids.flatMap((i) => (ocrLines![i]?.words ?? []).map((w) => w.box[3]));
      return heights.length ? Math.max(...heights) : null;
    };
    const png = join(ocrDir, "pages", p.png), size = pngSize(png), sx = size.w / p.width, sy = size.h / p.height;
    const scaled = new Map<Rep, number[][]>();
    for (const r of list.filter((r) => r.page === p.page)) {
      if (r.action === "none") { if ((r as any).by !== "sentinel") flags.push({ kind: "left-in-place", file, page: p.page, type: r.type, text: r.text, why: "no replacement from map" }); continue; }
      scaled.set(r, [...(r.boxes ?? [])].map((b) => [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy]).sort((a, b) => b[2] * b[3] - a[2] * a[3]));
    }
    const isVertical = (b: number[]) => b[3] > 2.5 * b[2] && b[3] > 60;
    const padOf = (w: number, h: number) => Math.min(6, Math.max(PAD, Math.round(Math.min(w, h) * 0.2)));
    for (const [r, sorted] of scaled) {
      const vertical = sorted.length > 0 && isVertical(sorted[0]);
      const ink = lineInk(r.refs);
      sorted.forEach((b, i) => { const pad = padOf(b[2], b[3]); boxes.push({ x: Math.max(0, b[0] - pad), y: Math.max(0, b[1] - pad), w: b[2] + 2 * pad, h: b[3] + 2 * pad, iw: b[2], ih: b[3], lh: ink === null ? b[3] : Math.max(b[3], ink * sy), text: r.action === "replace" && i === 0 && !vertical ? r.new : null, fill: r.action === "box" ? "black" : "white" }); });
      if (vertical && r.action === "replace") flags.push({ kind: "blanked", file, page: p.page, type: r.type, text: r.text, why: "vertical text (a rotated stamp or margin print): patched without a fake, since the OCR box spans the whole line" });
      if (r.action === "blank") flags.push({ kind: "blanked", file, page: p.page, type: r.type, text: r.text, why: "a date resolve could not read: patched without a fake" });
      log.push({ kind: "page", file, page: p.page, boxes: r.boxes, old: r.text, new: r.action === "replace" ? r.new : null, action: r.action, type: r.type });
      changes++;
    }
    counts.boxes += boxes.length;
    return { png, out: join(outDir, "pages", p.png), index: p.page - 1, boxes };
  }) };
  jobs.push(job);
  return changes;
};

console.log(`files ${inv.files.length}: writing to ${out}`);
const scanPages = pageIndex ? inv.files.filter((f) => fate.get(inv.pattern(f)) === "transform" && inv.container(f) === "scan").reduce((a, f) => a + pageIndex.pages.filter((p) => p.file === f).length, 0) : 0;
const total = inv.files.length + scanPages + 1;
console.log(`progress 0/${total}`);
let done = 0, painted = 0;
const paint = (cmd: string, args: string[]) => new Promise<void>((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "inherit"] });
  createInterface({ input: child.stdout }).on("line", (line) => { if (line === "page") { painted++; done++; if (painted % 10 === 0 || painted === scanPages) console.log(`progress ${done}/${total}`); } else if (line.trim()) console.log(line); });
  child.on("error", reject);
  child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`painter exited with ${code}`))));
});
for (const file of inv.files) {
  const f = fate.get(inv.pattern(file));
  const list = byFile.get(file) ?? [];
  if (f !== "transform") { mkdirSync(dirname(join(out, file)), { recursive: true }); cpSync(join(folder, file), join(out, file)); counts.copied++; perFile.push({ file, how: f!, changes: 0 }); }
  else if (inv.container(file) === "binary") { counts.binary++; flags.push({ kind: "not-written", file, why: "binary file marked transform; locate cannot read it, so it is left out of the output" }); perFile.push({ file, how: "left out (binary)", changes: 0 }); }
  else if (inv.container(file) === "scan") { const c = paintScan(file, list); counts.painted++; counts.changes += c; counts.pageChanges += c; perFile.push({ file, how: "painted", changes: c }); }
  else { const c = writeText(file, list); counts.rewritten++; counts.changes += c; counts.textChanges += c; perFile.push({ file, how: "rewritten", changes: c }); }
  console.log(`progress ${++done}/${total}`);
}
if (jobs.length) {
  const pages = jobs.reduce((a, j) => a + j.pages.length, 0);
  console.log(`painting ${pages} page${pages === 1 ? "" : "s"} of ${jobs.length} scan${jobs.length === 1 ? "" : "s"} and re-assembling the files`);
  writeFileSync(join(outDir, "paint-spec.json"), JSON.stringify({ jobs }));
  const parts = Array.from({ length: Math.min(cpus().length, jobs.length) }, () => ({ pages: 0, jobs: [] as typeof jobs }));
  for (const j of jobs) { const p = parts.reduce((a, b) => (b.pages < a.pages ? b : a)); p.jobs.push(j); p.pages += j.pages.length; }
  const partsDir = join(outDir, "paint-parts");
  mkdirSync(partsDir, { recursive: true });
  const [cmd, ...args] = [PY, "engine/ocr-py/worker.py", "paint"];
  console.log(`${parts.length} painter${parts.length === 1 ? "" : "s"} side by side`);
  await Promise.all(parts.map((p, i) => { const spec = join(partsDir, `${i}.json`); writeFileSync(spec, JSON.stringify({ jobs: p.jobs })); return paint(cmd, [...args, spec]); }));
  rmSync(partsDir, { recursive: true, force: true });
} else console.log("no scans to paint");
done = inv.files.length + scanPages;
console.log(`progress ${done}/${total}`);
const SHEET = "OBLIVIATE-SUMMARY.md";
const mapDoc = existsSync(join(mapDir, "map.json")) ? JSON.parse(readFileSync(join(mapDir, "map.json"), "utf8")) : null;
if (existsSync(join(out, SHEET))) flags.push({ kind: "not-written", file: SHEET, why: "the input already has a file of this name at its root, so the summary sheet was not added" });
else {
  const byType: Record<string, number> = {};
  for (const l of log as { type: string }[]) byType[l.type] = (byType[l.type] ?? 0) + 1;
  const byFlag: Record<string, number> = {};
  for (const f of flags as { kind: string }[]) byFlag[f.kind] = (byFlag[f.kind] ?? 0) + 1;
  const kindName: Record<string, string> = { name: "names", date: "dates", id: "identifiers (record and member numbers, phones, emails)", place: "places and addresses", org: "organisations", signature: "signatures and photos covered", other: "other" };
  const flagName: Record<string, string> = { "left-in-place": "values found but left as they were, because no replacement could be written for them", blanked: "values on rotated or margin print, covered without a replacement", "not-written": "files left out of the output" };
  const n = (x: number, one: string, many: string) => `${x} ${x === 1 ? one : many}`;
  const left = Object.entries(byFlag).filter(([k]) => flagName[k]);
  const sheet = [
    "# De-identification summary",
    "",
    `${LABEL ? `${LABEL} · ` : ""}written ${new Date().toISOString().slice(0, 10)}`,
    "",
    "## What was done",
    "",
    `- ${n(counts.rewritten, "text file", "text files")} rewritten, ${n(counts.textChanges, "replacement", "replacements")}`,
    `- ${n(counts.painted, "scanned file", "scanned files")} repainted (${n(scanPages, "page", "pages")}), ${n(counts.pageChanges, "replacement", "replacements")}`,
    `- ${n(counts.copied, "file", "files")} copied as ${counts.copied === 1 ? "it was" : "they were"}`,
    ...(counts.binary ? [`- ${n(counts.binary, "binary file", "binary files")} left out`] : []),
    "",
    "## Replacements by kind",
    "",
    ...(Object.keys(byType).length ? ["| kind | count |", "|---|---|", ...Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([t, c]) => `| ${kindName[t] ?? t} | ${c} |`)] : ["Nothing was replaced: no identifying value was found in this folder."]),
    "",
    "## Rules in force",
    "",
    ...policyGroups(mapDoc?.policy ?? policyDefaults()).map(([g, t]) => `- **${g}**: ${t}`),
    "",
    `Every date moved back by the same whole number of ${mapDoc?.offset_unit === "months" ? "months, the day of the month kept; weekdays written next to a date were recomputed" : "weeks, so weekdays and the gaps between dates are unchanged"}. The same real value has the same replacement everywhere in this folder, so records still link to each other.`,
    "",
    ...(left.length ? ["## Left as it was", "", ...left.map(([k, c]) => `- ${c}: ${flagName[k]}`), ""] : []),
    "## Reading the output",
    "",
    "The folder has the structure of the input. Replaced names, places, organisations and identifiers are invented; any resemblance to a real person or place is chance. Scanned pages were repainted in place: a replaced value sits where the original stood.",
    "",
  ].join("\n");
  writeFileSync(join(out, SHEET), sheet);
}
const outFiles = readdirSync(out, { recursive: true, withFileTypes: true }).map((d) => join(d.parentPath, d.name)).filter((f) => statSync(f).isFile()).map((f) => relative(out, f));
const { renamed, apart } = renamePaths(outFiles, mapDoc ? fakesOf(mapDoc) : [], new Set([SHEET]));
const moved = [...renamed].filter(([from, to]) => from !== to).length;
console.log(`zipping the output folder: ${moved} of ${renamed.size} file paths rewritten in the zip${apart.length ? `, ${apart.length} name${apart.length === 1 ? "" : "s"} numbered to stay apart, such as ${apart.slice(0, 3).join(", ")}` : ""}`);
const stage = join(outDir, "zip");
rmSync(stage, { recursive: true, force: true });
mkdirSync(join(stage, "out"), { recursive: true });
for (const [from, to] of renamed) { mkdirSync(dirname(join(stage, "out", to)), { recursive: true }); copyFileSync(join(out, from), join(stage, "out", to), constants.COPYFILE_FICLONE); }
rmSync(join(outDir, "out.zip"), { force: true });
execFileSync("zip", ["-qr", join("..", "out.zip"), "out"], { cwd: stage });
rmSync(stage, { recursive: true, force: true });
console.log(`progress ${++done}/${total}`);
writeFileSync(join(outDir, "log.jsonl"), log.map((l) => JSON.stringify(l)).join("\n") + "\n");
writeFileSync(join(outDir, "flags.jsonl"), flags.map((f) => JSON.stringify(f)).join("\n") + (flags.length ? "\n" : ""));
writeFileSync(join(outDir, "summary.json"), JSON.stringify({ counts, files: perFile, flags: flags.length }, null, 1));
console.log(`written: ${counts.rewritten} text files with ${counts.textChanges} changes, ${counts.painted} scans repainted (${counts.pageChanges} values, ${counts.boxes} boxes), ${counts.copied} files copied as is${counts.binary ? `, ${counts.binary} binary files left out` : ""}; log ${log.length} entries, flags ${flags.length}; ${join(outDir, "out.zip")}`);
