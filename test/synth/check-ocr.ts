import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPage, readPages } from "../../engine/lib/ocr.ts";

const [setDir, ocrArg] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!setDir) throw new Error("usage: check-ocr.ts <set dir from gen-scans.ts> [<ocr dir>, default <set>/ocr]   checks pages.json against expected.json and reads every page's FILE/PAGE marker");
const ocrDir = ocrArg ?? join(setDir, "ocr");
const expected: { files: { file: string; pages: number }[] } = JSON.parse(readFileSync(join(setDir, "expected.json"), "utf8"));
const index = readPages(ocrDir);

const byFile = new Map<string, number[]>();
for (const e of index.pages) byFile.set(e.file, [...(byFile.get(e.file) ?? []), e.page]);
const problems: string[] = [];
for (const f of expected.files) {
  const got = (byFile.get(f.file) ?? []).sort((a, b) => a - b);
  if (got.length !== f.pages || got.some((p, i) => p !== i + 1)) problems.push(`${f.file}: expected pages 1..${f.pages}, index has ${got.join(",") || "none"}`);
}
for (const f of byFile.keys()) if (!expected.files.some((e) => e.file === f)) problems.push(`${f}: in the index but not in the set`);

let read = 0, unreadable = 0;
const word = /FILE\D{0,4}(\d{1,3})\D{1,6}PAGE\D{0,4}(\d{1,3})\s*[O0QD]F\s*(\d{1,3})/i;
const numeric = /(?<!\d)(\d{3})\D{1,3}(\d{2})\D{1,3}(\d{2})(?!\d)/;
const fileNo = (f: string) => Number(f.match(/(\d{3})\.\w+$/)?.[1]);
for (const e of index.pages) {
  const text = loadPage(ocrDir, e).lines.map((l) => l.text).join("\n");
  const m = text.match(word) ?? text.match(numeric);
  if (!m) { unreadable++; continue; }
  const [, file, page, of] = m.map(Number);
  const want = expected.files.find((x) => x.file === e.file);
  if (file !== fileNo(e.file) || page !== e.page || (want && of !== want.pages)) problems.push(`${e.file} p${e.page}: marker says file ${file} page ${page} of ${of}`);
  else read++;
}
console.log(`files ${expected.files.length} expected, ${byFile.size} in the index; pages ${index.pages.length} indexed, ${expected.files.reduce((a, f) => a + f.pages, 0)} expected; markers right ${read}, unreadable ${unreadable}, wrong ${problems.length}`);
for (const p of problems) console.log(`  ${p}`);
if (problems.length) process.exit(1);
