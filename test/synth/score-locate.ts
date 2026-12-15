import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [synthDir, locateDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
if (!synthDir || !locateDir) throw new Error("usage: score-locate.ts <synth dir with truth.json> <locate out dir> [--policy=patients-only|default] [--ocr=<ocr dir>]");
const POLICY = flag("policy", "patients-only");
const ocrDir = flag("ocr", join(locateDir, "..", "ocr"));
const ROLES = new Set(POLICY === "default" ? ["patient", "family", "distractor", "clinician", "staff"] : ["patient", "family", "distractor"]);
const OPTIONAL = new Set(["date-month"]);
const truth = JSON.parse(readFileSync(join(synthDir, "truth.json"), "utf8")) as { occurrences: any[]; kept: string[] };
const occ = readFileSync(join(locateDir, "occurrences.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const pages = existsSync(join(ocrDir, "pages.json")) ? (JSON.parse(readFileSync(join(ocrDir, "pages.json"), "utf8")).pages as { file: string; page: number; width: number; height: number }[]) : [];
const RENDER_W = 1275;
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/\.+$/, "");
const overlap = (a: number[], b: number[]) => { const x = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])), y = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1])); return (x * y) / Math.max(1, Math.min(a[2] * a[3], b[2] * b[3])); };
const scaleOf = (file: string, page: number) => { const p = pages.find((x) => x.file === file && x.page === page); return p ? p.width / RENDER_W : 1; };

const byKey = new Map<string, any[]>();
for (const o of occ) { const k = o.kind === "page" ? `${o.file}#${o.page}` : `${o.file}:${o.line}`; byKey.set(k, [...(byKey.get(k) ?? []), o]); }
const found = new Set<any>();
const byCase: Record<string, [number, number]> = {}, byType: Record<string, [number, number]> = {};
let hit = 0, typeOk = 0, counted = 0;
const scored = truth.occurrences.filter((t) => ROLES.has(t.role) && !OPTIONAL.has(t.case));
for (const t of scored) {
  const k = t.kind === "page" ? `${t.file}#${t.page}` : `${t.file}:${t.line}`;
  const tb = t.kind === "page" ? (() => { const s = scaleOf(t.file, t.page); return t.box.map((v: number) => v * s); })() : null;
  const cands = (byKey.get(k) ?? []).filter((o) => (t.kind === "text" ? o.at <= t.at && o.at + o.text.length >= t.at + norm(t.text).length && norm(o.text).includes(norm(t.text)) : (o.boxes ?? []).some((b: number[]) => overlap(b, tb!) >= 0.3) && norm(o.text).includes(norm(t.text).split(" ")[0])));
  counted++;
  byCase[t.case] ??= [0, 0]; byCase[t.case][1]++; byType[t.type] ??= [0, 0]; byType[t.type][1]++;
  if (cands.length) { hit++; byCase[t.case][0]++; byType[t.type][0]++; for (const c of cands) found.add(c); if (cands.some((c) => c.type === t.type)) typeOk++; }
}
for (const t of truth.occurrences.filter((x) => !ROLES.has(x.role) || OPTIONAL.has(x.case))) {
  const k = t.kind === "page" ? `${t.file}#${t.page}` : `${t.file}:${t.line}`;
  for (const o of byKey.get(k) ?? []) if (t.kind === "text" ? o.at <= t.at && o.at + o.text.length >= t.at + norm(t.text).length : true) found.add(o);
}
const kept = new Set(truth.kept.map(norm));
const extra = occ.filter((o) => !found.has(o));
const extraKept = extra.filter((o) => kept.has(norm(o.text)) || [...kept].some((k) => k.includes(norm(o.text)) && norm(o.text).length >= 4));
const extraBy: Record<string, number> = {};
for (const o of extra) extraBy[o.type] = (extraBy[o.type] ?? 0) + 1;
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "n/a");
const pageTruth = scored.filter((t) => t.kind === "page").length, pageHit = scored.filter((t) => t.kind === "page").filter((t) => byCase[t.case]).length;
console.log(`policy ${POLICY}: truth ${counted} occurrences in scope (${truth.occurrences.length - counted} out of scope: other roles or optional cases), locate ${occ.length}: recall ${pct(hit, counted)} (${hit}), right type ${pct(typeOk, hit)}; located but not in truth ${extra.length} (${pct(extra.length, occ.length)} of locate's), of which on kept tokens ${extraKept.length}`);
console.log(`by type: ${Object.entries(byType).map(([t, [h, n]]) => `${t} ${pct(h, n)} (${h}/${n})`).join(" · ")}; on scan pages ${pct(scored.filter((t) => t.kind === "page").filter((t) => (byKey.get(`${t.file}#${t.page}`) ?? []).some((o) => found.has(o))).length, pageTruth)} of ${pageTruth}`);
console.log(`missed by case: ${Object.entries(byCase).filter(([, [h, n]]) => h < n).sort((a, b) => b[1][1] - b[1][0] - (a[1][1] - a[1][0])).map(([c, [h, n]]) => `${c} ${n - h}/${n}`).join(" · ") || "none"}`);
console.log(`extra by type: ${Object.entries(extraBy).map(([t, n]) => `${t} ${n}`).join(" · ") || "none"}`);
