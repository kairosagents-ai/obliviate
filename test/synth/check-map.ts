import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const [synthDir, mapDir, writeOut] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!synthDir || !mapDir) throw new Error("usage: check-map.ts <synth dir with truth.json> <map out dir> [<write out dir>]   fidelity invariants, counts only");
const truth = JSON.parse(readFileSync(join(synthDir, "truth.json"), "utf8")) as { occurrences: any[]; entities: Record<string, string[]>; near_duplicates: { a: string; b: string; edit: string }[]; person_codes: { base: string; forms: string[] }[]; dates: Record<string, string>; kept: string[] };
const reps = readFileSync(join(mapDir, "replacements.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const map = JSON.parse(readFileSync(join(mapDir, "map.json"), "utf8"));
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const core = (s: string) => s.replace(/[^0-9a-z]/gi, "").toLowerCase();
const lev = (a: string, b: string) => { const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) m[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return m[a.length][b.length]; };

const fakeOf = new Map<string, Set<string>>();
for (const r of reps) if (r.action === "replace" && r.new) { const k = `${r.type}|${r.part ?? "-"}|${core(r.text)}`; fakeOf.set(k, (fakeOf.get(k) ?? new Set()).add(core(r.new))); }
const inconsistent = [...fakeOf.values()].filter((s) => s.size > 1).length;
const lettersOf = (s: string) => s.replace(/[^A-Za-z]/g, "");
const caseLost = reps.filter((r) => r.action === "replace" && r.new && r.type !== "date" && r.type !== "signature").filter((r) => { const l = lettersOf(r.text), f = lettersOf(r.new); return (l.length > 1 && l === l.toUpperCase() && f !== f.toUpperCase()) || (l.length > 1 && l === l.toLowerCase() && f !== f.toLowerCase()); }).length;
const idFake = new Map<string, string>();
for (const r of reps) if (r.type === "id" && r.new) idFake.set(core(r.text), core(r.new));
let dupOk = 0, dupSeen = 0;
for (const d of truth.near_duplicates) { const a = idFake.get(core(d.a)), b = idFake.get(core(d.b)); if (!a || !b) continue; dupSeen++; if (lev(a, b) === lev(core(d.a), core(d.b))) dupOk++; }
let codeOk = 0, codeSeen = 0;
for (const p of truth.person_codes) { const base = idFake.get(core(p.base)); for (const f of p.forms) { const ff = idFake.get(core(f)); if (!base || !ff) continue; codeSeen++; if (ff.startsWith(base) && ff.slice(base.length) === core(f).slice(core(p.base).length)) codeOk++; } }
const offsets = new Map<number, number>();
const parseNum = (s: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null; };
let dateShifted = 0, dateSeen = 0;
for (const d of map.dates ?? []) { const day = truth.dates[d.text]; if (!day) continue; dateSeen++; const shifted = reps.find((r) => r.type === "date" && norm(r.text) === norm(d.text) && r.day); if (shifted) dateShifted++; }
const off = map.offset_unit === "months" ? `${map.offset_months} months` : `${map.offset_days} days`;
const nameFakes = new Map<string, Set<string>>();
for (const r of reps) if (r.type === "name" && r.new && (r.part === "first" || r.part === "last")) nameFakes.set(`${r.part}|${norm(r.new)}`, (nameFakes.get(`${r.part}|${norm(r.new)}`) ?? new Set()).add(norm(r.text)));
const namesakes = [...nameFakes.values()].filter((s) => s.size > 1).length;
const idOwners = new Map<string, Set<string>>();
for (const [c, f] of idFake) idOwners.set(f, (idOwners.get(f) ?? new Set()).add(c));
const mergedIds = [...idOwners.values()].filter((s) => s.size > 1).length;
const keptChanged = reps.filter((r) => r.action === "replace" && truth.kept.some((k) => norm(k) === norm(r.text))).length;
const POLICY = (process.argv.find((a) => a.startsWith("--policy=")) ?? "--policy=patients-only").split("=")[1];
const ROLES = new Set(POLICY === "default" ? ["patient", "family", "distractor", "clinician", "staff"] : ["patient", "family", "distractor"]);
let leaks = 0, filesScanned = 0;
const leakBy: Record<string, number> = {};
if (writeOut) {
  const reals = new Map<string, string>();
  for (const t of truth.occurrences) if (t.type !== "date" && ROLES.has(t.role) && t.text.replace(/\W/g, "").length >= 4) reals.set(t.text, t.case);
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const res = [...reals.entries()].map(([v, c]) => [new RegExp(`(^|[^A-Za-z0-9])${esc(v)}(?![A-Za-z0-9])`, /^[a-z]+$/i.test(v) ? "" : "i"), c] as const);
  for (const f of walk(writeOut).filter((f) => /\.(txt|json|csv|md)$/.test(f))) { filesScanned++; const body = readFileSync(f, "utf8"); for (const [re, c] of res) if (re.test(body)) { leaks++; leakBy[c] = (leakBy[c] ?? 0) + 1; } }
}
console.log(`replacements ${reps.length}; values with more than one fake ${inconsistent}; case pattern lost ${caseLost}; near-duplicate pairs keeping their edit distance ${dupOk}/${dupSeen}; person-code forms = base fake + literal code ${codeOk}/${codeSeen}; planted date texts shifted ${dateShifted}/${dateSeen} by ${off}; namesakes created (two real names, one fake) ${namesakes}; ids merged (two real ids, one fake) ${mergedIds}; kept tokens replaced ${keptChanged}${writeOut ? `; real values (4+ chars, ${POLICY} policy roles) still present in ${filesScanned} output text files: ${leaks} hits${leaks ? ` (${Object.entries(leakBy).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(", ")})` : ""}` : ""}`);
