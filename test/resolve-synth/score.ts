import { readFileSync } from "node:fs";
import { join } from "node:path";

const [synthDir, resolveDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!synthDir || !resolveDir) throw new Error("usage: score.ts <synth dir with truth.json> <resolve out dir>");
const truth = JSON.parse(readFileSync(join(synthDir, "truth.json"), "utf8")) as { labels: Record<string, string | null>; cases: Record<string, string>; dates: Record<string, string> };
const occ = readFileSync(join(resolveDir, "occurrences.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const dates = JSON.parse(readFileSync(join(resolveDir, "dates.json"), "utf8")) as { texts: Record<string, { day: string }> };

const predicted = new Map<string, string>();
for (const o of occ) { if (o.type === "date") continue; const key = `${o.kind === "page" ? `${o.file}#p${o.page}` : o.file}/${o.label}`; if (o.entity) predicted.set(key, o.entity); }
const labels = Object.keys(truth.labels).filter((k) => truth.labels[k] !== null && predicted.has(k));
let tp = 0, fp = 0, fn = 0;
const missedBy: Record<string, [number, number]> = {};
const wrong: string[] = [];
for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
  const a = labels[i], b = labels[j];
  const same = truth.labels[a] === truth.labels[b], pred = predicted.get(a) === predicted.get(b);
  if (same && pred) tp++;
  else if (same && !pred) { fn++; for (const k of [truth.cases[a], truth.cases[b]]) { missedBy[k] ??= [0, 0]; missedBy[k][0]++; } }
  else if (!same && pred) { fp++; wrong.push(`${truth.labels[a]} + ${truth.labels[b]} (${truth.cases[a]} / ${truth.cases[b]}) as ${predicted.get(a)}`); }
}
for (const k of labels) for (const l of labels) if (k < l && truth.labels[k] === truth.labels[l]) for (const c of [truth.cases[k], truth.cases[l]]) { missedBy[c] ??= [0, 0]; missedBy[c][1]++; }
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : "n/a");
const entitiesTrue = new Set(labels.map((k) => truth.labels[k])).size, entitiesPred = new Set(labels.map((k) => predicted.get(k))).size;
console.log(`labels scored ${labels.length} (truth entities ${entitiesTrue}, predicted ${entitiesPred}); pairs: right ${tp}, missed ${fn}, wrong ${fp}`);
console.log(`pair recall ${pct(tp, tp + fn)}   pair precision ${pct(tp, tp + fp)}`);
console.log(`missed pairs by case (missed/with that case): ${Object.entries(missedBy).sort((a, b) => b[1][0] - a[1][0]).map(([c, [m, n]]) => `${c} ${m}/${n}`).join(" · ")}`);
if (wrong.length) console.log(`wrong merges (${wrong.length} pairs):\n  ${[...new Set(wrong)].slice(0, 30).join("\n  ")}`);
let dOk = 0, dBad = 0, dMiss = 0;
for (const [text, day] of Object.entries(truth.dates)) { const got = dates.texts[text]?.day; if (!got) dMiss++; else if (got === day) dOk++; else dBad++; }
console.log(`dates: ${dOk} right, ${dBad} wrong day, ${dMiss} unparsed of ${Object.keys(truth.dates).length}`);
