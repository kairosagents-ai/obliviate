import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [babyNames, censusSurnames, nicknames] = process.argv.slice(2);
if (!babyNames || !censusSurnames || !nicknames) throw new Error("usage: build-name-assets.ts <baby-names.csv (hadley/data-baby-names)> <Names_2010Census.csv> <names.csv (carltonnorthern/nicknames)>   writes engine/assets/{first-names,surnames,nicknames}.json");
const out = "engine/assets";
mkdirSync(out, { recursive: true });
const title = (s: string) => s.toLowerCase().replace(/(^|[-' ])([a-z])/g, (_, p, c) => p + c.toUpperCase());

const first = new Map<string, { f: number; m: number }>();
for (const line of readFileSync(babyNames, "utf8").split("\n").slice(1)) {
  const m = /^(\d+),"([^"]+)",([0-9.e-]+),"(boy|girl)"$/.exec(line.trim());
  if (!m) continue;
  const name = m[2].toLowerCase(), v = first.get(name) ?? { f: 0, m: 0 };
  if (m[4] === "girl") v.f += Number(m[3]); else v.m += Number(m[3]);
  first.set(name, v);
}
const firstNames: Record<string, [number, number]> = {};
for (const [name, v] of [...first.entries()].sort((a, b) => b[1].f + b[1].m - (a[1].f + a[1].m))) firstNames[name] = [Number(v.f.toFixed(5)), Number(v.m.toFixed(5))];
writeFileSync(join(out, "first-names.json"), JSON.stringify(firstNames));

const surnames: [string, number][] = [];
for (const line of readFileSync(censusSurnames, "utf8").split("\n").slice(1)) {
  const [name, , count] = line.split(",");
  if (!name || !/^[A-Z]+$/.test(name) || !Number(count)) continue;
  surnames.push([title(name), Number(count)]);
}
surnames.sort((a, b) => b[1] - a[1]);
writeFileSync(join(out, "surnames.json"), JSON.stringify(surnames.slice(0, 50000)));

const heads = new Map<string, Set<string>>();
for (const line of readFileSync(nicknames, "utf8").split("\n").slice(1)) {
  const [a, rel, b] = line.trim().split(",");
  if (rel !== "has_nickname" || !a || !b || a === b) continue;
  heads.set(a, (heads.get(a) ?? new Set()).add(b));
}
const weight = (n: string) => { const w = firstNames[n]; return w ? w[0] + w[1] : 0; };
const families: Record<string, string[]> = {};
for (const [head, nicks] of heads) families[head] = [...nicks].sort((x, y) => weight(y) - weight(x) || x.localeCompare(y));
writeFileSync(join(out, "nicknames.json"), JSON.stringify(families));
console.log(`first names ${Object.keys(firstNames).length}, surnames ${Math.min(surnames.length, 50000)} of ${surnames.length}, nickname families ${Object.keys(families).length} with ${Object.values(families).reduce((a, v) => a + v.length, 0)} nicknames`);
