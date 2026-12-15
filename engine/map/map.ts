import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeAny, fakeDate, fakeDay, fakeIdIn, fakeIds, fakePlace, fakeZip, fakeZips, offsetDays, offsetMonths, ZIP, zip5Of, type DateUnit } from "../lib/fake.ts";
import { load as loadPolicy, valuesOf } from "../lib/policy.ts";

const [mode, surveyPath, resolveDir, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
if (!outDir || !["count", "run"].includes(mode)) throw new Error("usage: map.ts count|run <survey.json> <resolve dir> <out dir> [--policy=<policy.json>] [--world=<name>]");
const secret = (process.env.OBLIVIATE_SECRET ?? "").trim();
if (!secret) throw new Error("OBLIVIATE_SECRET is not set: every fake derives from it (the upload's own key, data/repos/<id>/secret.key)");
const WORLD = flag("world", "default");

type Occ = { kind: "text" | "page"; file: string; text: string; type: string; part: string | null; day?: string | null; format?: string | null; [k: string]: unknown };
const survey = JSON.parse(readFileSync(surveyPath, "utf8"));
const policyFile = flag("policy", "");
const policy = policyFile ? loadPolicy(policyFile).values : valuesOf(survey.policy);
const jsonl = <T,>(f: string): T[] => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
if (!existsSync(join(resolveDir, "occurrences.jsonl"))) throw new Error(`no occurrences in ${resolveDir}: run resolve first`);
const occ = jsonl<Occ>(join(resolveDir, "occurrences.jsonl"));
const dates: { texts: Record<string, { day: string; format: string; reads_as?: string; n: number }>; sentinels?: { text: string; day: string; n: number }[]; unparsed: { text: string; n: number; kind?: string }[] } = JSON.parse(readFileSync(join(resolveDir, "dates.json"), "utf8"));
const sentinel = new Set((dates.sentinels ?? []).map((s) => s.text));
mkdirSync(outDir, { recursive: true });

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const zip = policy["places.zip"] as "fake" | "zip3" | "hide";
const precision = policy["dates.precision"] as "shift" | "month" | "year";
const unit = policy["dates.unit"] as DateUnit;
const firstLetter = policy["people.first_letter"] !== "free";
const shape = (fake: string, original: string) => {
  const letters = original.replace(/[^A-Za-z]/g, "");
  if (letters.length > 1 && letters === letters.toUpperCase()) return fake.toUpperCase();
  if (letters.length && letters === letters.toLowerCase()) return fake.toLowerCase();
  return fake;
};

const idLike = (o: Occ) => o.type === "id" || (o.type !== "date" && /\d{3,}/.test(o.text) && o.text.replace(/[^A-Za-z]/g, "").length <= 4);
const zipsIn = (o: Occ) => (o.type === "place" ? o.text.trim().split(/\s+/).filter((w) => ZIP.test(w)) : []);
const placeZips = new Set(occ.flatMap(zipsIn).map(zip5Of));
const loneZip = (o: Occ) => o.type !== "place" && /^\d{5}(-\d{4})?$/.test(o.text.trim()) && placeZips.has(zip5Of(o.text));
const idSet = fakeIds(secret, occ.filter(idLike).map((o) => ({ text: o.text })));
const zips = fakeZips(secret, [...placeZips], new Set([...occ.map((o) => o.text.trim()), ...idSet.values()]));
const avoid = new Set(occ.filter((o) => o.type !== "date" && !idLike(o)).flatMap((o) => o.text.trim().split(/[\s,]+/)).map((w) => w.toLowerCase()).filter((w) => w.length >= 3));
const fakeValue = (o: Occ): string => (loneZip(o) ? fakeZip(secret, o.text, zip, zips) : zipsIn(o).length ? fakePlace(secret, o.text, zip, { firstLetter, avoid, zips }) : idLike(o) ? fakeIdIn(idSet, secret, o.text) : fakeAny(secret, o.type, o.part, o.text, { firstLetter, zip, avoid, zips }));
const byKey = new Map<string, { type: string; part: string | null; text: string; fake: string; n: number }>();
const asFirst = new Map<string, { type: string; part: string | null }>();
const unproven = new Set(dates.unparsed.filter((u) => u.kind === "day" || u.kind === "unanswered").map((u) => u.text));
const fakeFor = (o: Occ): { new: string | null; action: "replace" | "box" | "blank" | "none"; by: string } => {
  if (o.type === "signature") return { new: null, action: "box", by: "code" };
  if (o.type === "date") {
    if (sentinel.has(o.text.trim())) return { new: null, action: "none", by: "sentinel" };
    const d = dates.texts[o.text.trim()];
    if (!d) return { new: null, action: o.kind === "page" && unproven.has(o.text.trim()) ? "blank" : "none", by: "unparsed" };
    return { new: shape(fakeDate(secret, d.day, d.format, { world: WORLD, precision, unit }), o.text), action: "replace", by: "code" };
  }
  const key = `${o.type}|${o.part ?? "-"}|${o.text.trim()}`;
  let v = byKey.get(key);
  if (!v) {
    const first = asFirst.get(norm(o.text)) ?? { type: o.type, part: o.part };
    asFirst.set(norm(o.text), first);
    v = { type: o.type, part: o.part, text: o.text.trim(), fake: fakeValue({ ...o, type: first.type, part: first.part }), n: 0 };
    byKey.set(key, v);
  }
  v.n++;
  return { new: v.fake, action: "replace", by: "code" };
};

console.log(`occurrences ${occ.length}: ${Object.keys(dates.texts).length} date texts, world ${WORLD}, ZIPs ${zip}, dates ${precision} in whole ${unit}, first letters ${firstLetter ? "kept" : "free"}; map is code, no model`);
if (mode === "count") { console.log("input tokens 0, input $0.00; map runs no model"); process.exit(0); }
console.log("progress 0/1");
const replacements = occ.map((o) => ({ ...o, ...fakeFor(o) }));
const flags: object[] = [];
const reals = new Set(occ.filter((o) => o.type !== "date").map((o) => norm(o.text)));
const seen = new Map<string, string>();
for (const v of byKey.values()) {
  const f = norm(v.fake);
  if (reals.has(f) && v.text.trim().replace(/\W/g, "").length > 1) flags.push({ kind: "collision", type: v.type, text: v.text, fake: v.fake, why: "the fake equals a real value located in this folder" });
  const prev = seen.get(`${v.type}|${f}`);
  if (prev && prev !== norm(v.text) && v.text.trim().length > 2) flags.push({ kind: "shared-fake", type: v.type, part: v.part, text: v.text, fake: v.fake, why: `the same fake as ${JSON.stringify(prev)}` });
  seen.set(`${v.type}|${f}`, norm(v.text));
}
for (const r of replacements) if (r.by === "unparsed") flags.push({ kind: "unmapped", file: r.file, type: r.type, text: r.text, why: r.action === "blank" ? "date text was not parsed by resolve; blanked on the page" : "date text was not parsed by resolve" });
const map = {
  offset_unit: unit,
  offset_days: unit === "months" ? null : offsetDays(secret, WORLD),
  offset_months: unit === "months" ? offsetMonths(secret, WORLD) : null,
  world: WORLD,
  policy,
  values: [...byKey.values()].map((v) => ({ type: v.type, part: v.part, text: v.text, fake: v.fake, n: v.n, by: "code" })),
  dates: Object.entries(dates.texts).map(([text, d]) => ({ text, reads_as: d.reads_as ?? null, day: d.day, new_day: fakeDay(secret, d.day, { world: WORLD, unit }), new: fakeDate(secret, d.day, d.format, { world: WORLD, precision, unit }), n: d.n })),
};
const moved = unit === "months" ? `${-map.offset_months!} months back` : `${map.offset_days} days (${-map.offset_days! / 7} weeks back)`;
writeFileSync(join(outDir, "map.json"), JSON.stringify(map, null, 1));
writeFileSync(join(outDir, "replacements.jsonl"), replacements.map((r) => JSON.stringify(r)).join("\n") + "\n");
writeFileSync(join(outDir, "flags.jsonl"), flags.map((f) => JSON.stringify(f)).join("\n") + (flags.length ? "\n" : ""));
writeFileSync(join(outDir, "usage.json"), JSON.stringify({ input: 0, output: 0, cost: 0 }));
console.log("progress 1/1");
const byAction: Record<string, number> = {};
for (const r of replacements) byAction[r.action] = (byAction[r.action] ?? 0) + 1;
console.log(`map: ${map.values.length} values, ${map.dates.length} date texts shifted by ${moved}; replacements ${replacements.length} ${JSON.stringify(byAction)}; flags ${flags.length} (${["collision", "shared-fake", "unmapped"].map((k) => `${k} ${flags.filter((f: any) => f.kind === k).length}`).join(", ")}); $0.00`);
