import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPage, readPages } from "../engine/lib/ocr.ts";

const [folder, locateDir, ocrDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!folder || !locateDir) throw new Error("usage: skipped-repeats.ts <input dir> <locate dir> [<ocr dir>]   counts only: located values whose exact text appears on a line or page no occurrence covers");
type Occ = { kind: "text" | "page"; file: string; line?: number; at?: number; page?: number; boxes?: number[][]; refs?: string[]; text: string; type: string };
const occ: Occ[] = readFileSync(join(locateDir, "occurrences.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const bounded = (t: string) => (/^[A-Za-z0-9]/.test(t) ? "(?<![A-Za-z0-9])" : "") + escapeRe(t) + (/[A-Za-z0-9]$/.test(t) ? "(?![A-Za-z0-9])" : "");
const values = new Map<string, { type: string; n: number }>();
for (const o of occ) { const t = o.text.trim(); if (!t || o.type === "signature") continue; const v = values.get(t) ?? { type: o.type, n: 0 }; v.n++; values.set(t, v); }
const bucket = (t: string) => (t.length <= 3 ? "1-3 chars" : t.length <= 5 ? "4-5 chars" : t.length <= 9 ? "6-9 chars" : "10+ chars");
const covered = new Map<string, { at: number; end: number }[]>();
for (const o of occ) if (o.kind === "text") { const k = `${o.file}\u0000${o.line}`; covered.set(k, [...(covered.get(k) ?? []), { at: o.at!, end: o.at! + o.text.length }]); }
const textFiles = [...new Set(occ.filter((o) => o.kind === "text").map((o) => o.file))];
const skipped = new Map<string, number>(), bump = (k: string) => skipped.set(k, (skipped.get(k) ?? 0) + 1);
let textRepeats = 0, textSkipped = 0;
for (const file of textFiles) {
  const lines = readFileSync(join(folder, file), "utf8").split("\n");
  lines.forEach((line, n) => {
    const cov = covered.get(`${file}\u0000${n}`) ?? [];
    for (const [t, v] of values) {
      if (!line.includes(t)) continue;
      for (const m of line.matchAll(new RegExp(bounded(t), "g"))) { textRepeats++; if (!cov.some((c) => m.index! < c.end && m.index! + t.length > c.at)) { textSkipped++; bump(`text\t${v.type}\t${bucket(t)}`); } }
    }
  });
}
let pageRepeats = 0, pageSkipped = 0, pagesRead = 0;
if (ocrDir && existsSync(join(ocrDir, "pages.json"))) {
  const idx = readPages(ocrDir);
  const byPage = new Map<string, Occ[]>();
  for (const o of occ) if (o.kind === "page") { const k = `${o.file}\u0000${o.page}`; byPage.set(k, [...(byPage.get(k) ?? []), o]); }
  const scanFiles = new Set(occ.filter((o) => o.kind === "page").map((o) => o.file));
  for (const pg of idx.pages) {
    if (!scanFiles.has(pg.file)) continue;
    pagesRead++;
    const page = loadPage(ocrDir, pg), here = byPage.get(`${pg.file}\u0000${pg.page}`) ?? [];
    const refs = new Set(here.flatMap((o) => o.refs ?? []));
    page.lines.forEach((l, li) => {
      for (const [t, v] of values) {
        if (!l.text.includes(t)) continue;
        for (const m of l.text.matchAll(new RegExp(bounded(t), "g"))) {
          pageRepeats++;
          const words = l.words.map((w, j) => ({ w, j })).filter(({ w }) => w.start < m.index! + t.length && w.end > m.index!);
          const coveredHere = words.length > 0 && words.every(({ j }) => refs.has(`L${li}.${j}`));
          if (!coveredHere) { pageSkipped++; bump(`page\t${v.type}\t${bucket(t)}`); }
        }
      }
    });
  }
}
console.log(`values ${values.size}; text: ${textRepeats} exact appearances, ${textSkipped} not covered by any occurrence; pages (${pagesRead} read): ${pageRepeats} appearances, ${pageSkipped} not covered`);
console.log("where\ttype\tlength\tskipped");
for (const [k, v] of [...skipped].sort((a, b) => b[1] - a[1])) console.log(`${k}\t${v}`);
