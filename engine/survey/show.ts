import { readFileSync } from "node:fs";
import { policyText, valuesOf } from "../lib/policy.ts";

const [path] = process.argv.slice(2);
if (!path) throw new Error("usage: show.ts <survey.json>   (prints the typed facts and the notes' size; never the notes themselves)");
const doc = JSON.parse(readFileSync(path, "utf8"));
const SAFE = new Set("environment chart files workspace tests solution notes visits today seed provenance card doc front back solo case md json pdf csv toml py sh yaml yml txt png jpg tif tiff rtf xml dockerfile instruction instructions readme prompt expected rubric oracle grade run_grade test verify egress-proxy docker-compose practice era billing lines last months claim patient history intake visit answer scenario portal datasets tasks controls raw data input output src out images pages ocr letter forms form summary plan log logs config conventions results".split(" "));
const maskSegment = (seg: string) => seg.split(/([^A-Za-z0-9_]+)/).map((tok) => (/^[A-Za-z0-9_]+$/.test(tok) && !SAFE.has(tok.toLowerCase()) ? "*" : tok)).join("");
const mask = (p: string) => p.split("/").map(maskSegment).join("/");
const paths = (text: string) => [...new Set((text.match(/[A-Za-z0-9_*.\-]+(?:\/[A-Za-z0-9_*.\-]+)+|\b[A-Za-z0-9_\-]+\.(?:md|json|toml|py|sh|csv|yaml|yml|txt|pdf|png|jpg|tiff?)\b/g) ?? []).filter((p) => !/\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}/.test(p)).map(mask))];
const p = doc.policy;

console.log(`approved: ${doc.approved}   subjects: ${doc.subjects}   reference date: ${doc.reference_date?.value ? "found in " + (paths(doc.reference_date.where).join(", ") || "(described in words)") : "none"}   cost: $${doc.usage.cost.toFixed(2)}`);
console.log(`policy (${p.source}): ${policyText(valuesOf(p))}`);
console.log(`notes: ${doc.notes.length} chars, ${(doc.notes.match(/^#+ /gm) ?? []).length} headings`);
console.log("groups:");
const inv = new Map(doc.inventory.map((g: any) => [g.glob, g]));
for (const g of doc.groups) {
  const i: any = inv.get(g.glob);
  console.log(`  ${mask(g.glob).padEnd(48)} ${(i?.container ?? "?").padEnd(7)} ${String(i?.files ?? "?").padStart(4)} files  ${g.fate.padEnd(13)} phi ${g.phi_expected ? "yes" : "no "}`);
}
const unlabeled = doc.inventory.filter((g: any) => !doc.groups.some((x: any) => x.glob === g.glob));
console.log(`inventory groups: ${doc.inventory.length}, labeled: ${doc.inventory.length - unlabeled.length}`);
