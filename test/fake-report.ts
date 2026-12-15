import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeDate, fakeFirst, fakeIdIn, fakeIds, fakeLast, phonetic } from "../engine/lib/fake.ts";

const [runDir, ...prefixes] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!runDir || !prefixes.length) throw new Error("usage: fake-report.ts <run dir with resolve/> <patient folder prefix ...>   prints counts only, never values");
const secret = (process.env.OBLIVIATE_SECRET ?? "").trim();
if (!secret) throw new Error("OBLIVIATE_SECRET is not set");
const occ = readFileSync(join(runDir, "resolve", "occurrences.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const entities = readFileSync(join(runDir, "resolve", "entities.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const lev = (a: string, b: string) => { const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) m[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return m[a.length][b.length]; };

for (const p of prefixes) {
  const mine = occ.filter((o) => o.file.startsWith(p + "/"));
  const names = mine.filter((o) => o.type === "name"), ids = mine.filter((o) => o.type === "id"), dates = mine.filter((o) => o.type === "date");
  const fakeOf = (o: any) => (o.part === "last" ? fakeLast(secret, o.text) : fakeFirst(secret, o.text));
  const byValue = new Map<string, string>();
  for (const o of names) byValue.set(`${o.part}|${norm(o.text)}`, fakeOf(o));
  const fakesSeen = new Map<string, Set<string>>();
  for (const [k, f] of byValue) { const part = k.split("|")[0]; fakesSeen.set(`${part}|${f.toLowerCase()}`, (fakesSeen.get(`${part}|${f.toLowerCase()}`) ?? new Set()).add(k)); }
  const nameCollisions = [...fakesSeen.values()].filter((s) => s.size > 1).length;
  const firstLetterKept = names.filter((o) => o.part !== "last" && /^[a-z]/i.test(o.text.trim())).filter((o) => fakeOf(o)[0].toLowerCase() === o.text.trim()[0].toLowerCase()).length;
  const firstTotal = names.filter((o) => o.part !== "last" && /^[a-z]/i.test(o.text.trim())).length;
  const persons = entities.filter((e) => e.kind === "person" && e.files.every((f: string) => f.startsWith(p + "/")));
  let variantPairs = 0, variantNear = 0, variantSameKey = 0, sameKeyNear = 0, multiSpelling = 0;
  for (const e of persons) for (const part of ["first", "last"]) {
    const vals = [...new Set<string>(e.values.filter((v: any) => v.type === "name" && v.part === part && /^[a-z]/i.test(v.text.trim())).map((v: any) => norm(v.text)))];
    if (vals.length > 1) multiSpelling++;
    for (let i = 0; i < vals.length; i++) for (let j = i + 1; j < vals.length; j++) {
      variantPairs++;
      const fa = (part === "last" ? fakeLast(secret, vals[i]) : fakeFirst(secret, vals[i])).toLowerCase(), fb = (part === "last" ? fakeLast(secret, vals[j]) : fakeFirst(secret, vals[j])).toLowerCase();
      const sameKey = phonetic(vals[i]) === phonetic(vals[j]), near = lev(fa, fb) <= 2;
      if (sameKey) variantSameKey++;
      if (near) variantNear++;
      if (sameKey && near) sameKeyNear++;
    }
  }
  const idSet = fakeIds(secret, ids.map((o) => ({ text: o.text })));
  const idCores = new Map<string, string>();
  for (const o of ids) idCores.set(o.text.replace(/[^0-9a-z]/gi, "").toLowerCase(), fakeIdIn(idSet, secret, o.text).replace(/[^0-9a-z]/gi, "").toLowerCase());
  const idFakes = new Set(idCores.values());
  const paired = [...idSet.keys()].filter((c) => { const f = idSet.get(c)!.replace(/[^0-9a-z]/gi, "").toLowerCase(); return [...idSet.keys()].some((o) => o !== c && o.length > 6 && c.startsWith(o) && c.length - o.length === 2 && f.startsWith(idSet.get(o)!.replace(/[^0-9a-z]/gi, "").toLowerCase())); }).length;
  const dated = dates.filter((o) => o.day && o.format), shifted = dated.filter((o) => { try { return fakeDate(secret, o.day, o.format) !== o.text; } catch { return false; } });
  console.log(`${p}: ${mine.length} occurrences`);
  console.log(`  names ${names.length}: ${byValue.size} distinct values → ${new Set(byValue.values()).size} distinct fakes, ${nameCollisions} fakes shared by different real values; first letter kept ${firstLetterKept}/${firstTotal}`);
  console.log(`  within-person spellings (${persons.length} person entities of this patient only, ${multiSpelling} parts with more than one spelling): ${variantPairs} pairs of distinct spellings, ${variantSameKey} share a phonetic key, ${variantNear} get fakes within edit distance 2 (${sameKeyNear} of the same-key pairs)`);
  console.log(`  ids ${ids.length}: ${idCores.size} distinct cores → ${idFakes.size} distinct fakes (${idCores.size - idFakes.size} collisions); ${paired} ids are another id plus a two-digit code and keep it`);
  console.log(`  dates ${dates.length}: ${dated.length} parsed, ${shifted.length} render shifted and different, ${dates.length - dated.length} unparsed left as is`);
}
