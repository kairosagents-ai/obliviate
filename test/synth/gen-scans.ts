import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inventory } from "../../engine/lib/inventory.ts";
import { PAGE, renderDoc } from "./render.ts";
import { Rng } from "./world.ts";

const [outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
if (!outDir) throw new Error("usage: gen-scans.ts <out dir> [--files=100] [--seed=1]   writes <out>/in/… scan files with a marker on every page, <out>/survey.json (every group transform), <out>/expected.json (synthetic, no PHI)");
const FILES = Number(flag("files", "100")), SEED = Number(flag("seed", "1"));
const r = new Rng(SEED);

const BUCKETS: [number, number, number][] = [[24, 1, 1], [22, 2, 2], [14, 3, 3], [18, 4, 6], [12, 7, 12], [7, 13, 25], [3, 26, 40]];
const pageCount = () => {
  let k = r.int(1, BUCKETS.reduce((a, [w]) => a + w, 0));
  for (const [w, lo, hi] of BUCKETS) { if (k <= w) return r.int(lo, hi); k -= w; }
  return 1;
};
const WORDS = "the patient reports mild intermittent discomfort since the last visit and denies fever chills nausea or vomiting examination shows no acute distress vitals within normal limits continue current plan follow up in six weeks or sooner if symptoms worsen labs reviewed and discussed imaging ordered pending authorization medication list reconciled no changes today counseling provided on diet exercise and sleep hygiene return precautions given".split(" ");
const sentence = () => { const n = r.int(6, 13); const ws = Array.from({ length: n }, () => r.pick(WORDS)); ws[0] = ws[0][0].toUpperCase() + ws[0].slice(1); return ws.join(" ") + "."; };
const pad = (n: number, w: number) => String(n).padStart(w, "0");
const page = (file: number, p: number, of: number) => {
  const lines = [`FILE ${pad(file, 3)} PAGE ${p} OF ${of}`, ""];
  const body = r.int(18, 40);
  while (lines.length < body) {
    let l = sentence();
    while (l.length < 72 && r.chance(0.6)) l += " " + sentence();
    lines.push(l.slice(0, 88));
    if (r.chance(0.12)) lines.push("");
  }
  while (lines.length < PAGE.linesPerPage - 1) lines.push("");
  lines.push(`${pad(file, 3)}-${pad(p, 2)}-${pad(of, 2)}`);
  return lines.slice(0, PAGE.linesPerPage);
};

rmSync(join(outDir, "in"), { recursive: true, force: true });
const expected: { file: string; pages: number; degrade: boolean }[] = [];
let total = 0;
for (let i = 1; i <= FILES; i++) {
  const n = pageCount(), degrade = r.chance(0.5);
  const format = n === 1 && r.chance(0.4) ? "png" : r.chance(0.65) ? "pdf" : "tiff";
  const file = format === "png" ? `cards/card-${pad(i, 3)}.png` : format === "tiff" ? `records/rec-${pad(i, 3)}.tif` : `faxes/fax-${pad(i, 3)}.pdf`;
  const out = join(outDir, "in", file);
  mkdirSync(dirname(out), { recursive: true });
  const lines = Array.from({ length: n }, (_, p) => page(i, p + 1, n)).flat();
  const rendered = renderDoc(lines, out, format, degrade);
  if (rendered !== n) throw new Error(`${file}: rendered ${rendered} pages, wanted ${n}`);
  expected.push({ file, pages: n, degrade });
  total += n;
  if (i % 10 === 0) console.log(`progress ${i}/${FILES}, ${total} pages`);
}
const inv = inventory(join(outDir, "in"));
const survey = { subjects: [], reference_date: { value: null }, groups: inv.inventory.map((g) => ({ glob: g.glob, fate: "transform", phi_expected: false })), notes: `Synthetic scan set for the OCR stage: ${FILES} files, ${total} pages, every page carries FILE/PAGE markers (test/synth/gen-scans.ts, seed ${SEED}). No PHI.`, approved: true };
writeFileSync(join(outDir, "survey.json"), JSON.stringify(survey, null, 1));
writeFileSync(join(outDir, "expected.json"), JSON.stringify({ seed: SEED, files: expected }, null, 1));
const biggest = Math.max(...expected.map((e) => e.pages));
console.log(`${FILES} files, ${total} pages, biggest ${biggest}, ${expected.filter((e) => e.pages === 1).length} single-page, ${expected.filter((e) => e.degrade).length} degraded; groups ${inv.inventory.map((g) => `${g.glob} ${g.files}`).join(", ")}; written ${outDir}`);
