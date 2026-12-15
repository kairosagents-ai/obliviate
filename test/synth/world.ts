import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const assets = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "engine", "assets");
const FIRST: Record<string, [number, number]> = JSON.parse(readFileSync(join(assets, "first-names.json"), "utf8"));
const SURNAMES: [string, number][] = JSON.parse(readFileSync(join(assets, "surnames.json"), "utf8"));
const FAMILIES: Record<string, string[]> = JSON.parse(readFileSync(join(assets, "nicknames.json"), "utf8"));

export class Rng {
  private s: number;
  constructor(seed: number) { this.s = seed >>> 0 || 1; }
  next() { this.s = (this.s + 0x6d2b79f5) >>> 0; let t = this.s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  pick<T>(xs: T[]): T { return xs[Math.floor(this.next() * xs.length)]; }
  chance(p: number) { return this.next() < p; }
  int(lo: number, hi: number) { return lo + Math.floor(this.next() * (hi - lo + 1)); }
  digits(n: number) { return Array.from({ length: n }, () => String(this.int(0, 9))).join(""); }
  shuffle<T>(xs: T[]) { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = this.int(0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; }
}

const title = (s: string) => s.replace(/(^|[-' ])([a-z])/g, (_, p, c) => p + c.toUpperCase());
const common = Object.entries(FIRST).slice(0, 1500);
export const FEMALE = common.filter(([, [f, m]]) => f / (f + m) >= 0.9).map(([n]) => title(n));
export const MALE = common.filter(([, [f, m]]) => m / (f + m) >= 0.9).map(([n]) => title(n));
export const LAST = SURNAMES.slice(0, 3000).map(([n]) => n);
export const WORD_SURNAMES = ["Long", "Shah", "Park", "Young", "Hill", "Bell", "Day", "Fox", "Ray", "Lane", "Snow", "Field", "Church", "Rose", "Stone", "Price", "Wood", "Green", "Brown", "White", "Short", "Little", "Moon", "Rice", "Berry", "Fish", "Bird", "Cook", "Baker", "Hunter"];
export const TWO_LETTER_SURNAMES = ["Oh", "Li", "Ng", "Wu", "Yu", "Ho", "Xu", "Lu"];
export const nicknamesOf = (first: string) => (FAMILIES[first.toLowerCase()] ?? []).filter((n) => FIRST[n] && n.length >= 3).slice(0, 4).map(title);

export type Site = { name: string; town: string; zip: string; street: string; phone: string; fax: string };
export type Practice = { id: string; name: string; short: string; kind: string; sites: Site[]; doctors: Doctor[] };
export type Doctor = { id: string; first: string; last: string; npi: string; practice: string; credentials: string };
export type Payer = { name: string; bin: string; pcn: string; group: string; prefix: string; idDigits: number; personCodes: boolean; cardSuffix: string | null; phone: string };
export type Alias = { kind: "second-surname" | "maiden" | "nickname" | "initials" | "garble" | "reversed" | "caps"; first?: string; last?: string };
export type Patient = {
  id: string; first: string; middle: string; last: string; sex: "F" | "M"; dob: string; mrn: string; payer: Payer; member: string; personCode: string | null;
  phone: string; phone2: string | null; email: string | null; street: string; town: string; zip: string; zip4: string; aliases: Alias[];
  spouse: { first: string; last: string } | null; practice: Practice; doctor: Doctor; site: Site; visits: string[]; therapyStart: string; distractors: { kind: "phone-digit" | "phone-last" | "id-swap" | "id-drop" | "id-digit" | "id-ocr"; value: string; of: string }[];
};
export type World = { seed: number; today: string; practices: Practice[]; payers: Payer[]; patients: Patient[]; towns: { town: string; zip: string }[] };

const TOWNS = [["Aurora", "80012"], ["Lakewood", "80226"], ["Boulder", "80302"], ["Greeley", "80631"], ["Loveland", "80537"], ["Pueblo", "81003"], ["Castle Rock", "80104"], ["Parker", "80134"], ["Longmont", "80501"], ["Arvada", "80002"], ["Thornton", "80229"], ["Golden", "80401"], ["Littleton", "80120"], ["Broomfield", "80020"], ["Englewood", "80110"], ["Westminster", "80030"]];
const STREETS = ["Maple Ave", "Oak St", "Cedar Ln", "Pine Dr", "Birch Ct", "Elm Way", "Spruce Blvd", "Willow Rd", "Aspen Cir", "Juniper Pl", "Hawthorne Dr", "Chestnut St", "Sycamore Ln", "Poplar Ave", "Walnut St", "Hickory Ct"];
const PRACTICES: [string, string, string][] = [["Larchmere Neurology Associates", "LNA", "neurology"], ["Ostler Creek Family Medicine", "OCFM", "family medicine"], ["Tamberlake Imaging Partners", "TIP", "imaging"], ["Quillridge Physical Therapy Group", "QPTG", "physical therapy"]];
const PAYERS: Omit<Payer, "phone">[] = [
  { name: "Blue Cross Blue Shield of Colorado", bin: "610014", pcn: "BCBSCO", group: "COBC1234", prefix: "ZXA", idDigits: 9, personCodes: true, cardSuffix: null },
  { name: "UnitedHealthcare", bin: "610279", pcn: "9999", group: "UHC77821", prefix: "", idDigits: 9, personCodes: true, cardSuffix: "-00" },
  { name: "Aetna", bin: "610502", pcn: "AETNA", group: "AET55019", prefix: "W", idDigits: 9, personCodes: false, cardSuffix: null },
  { name: "Medicare", bin: "", pcn: "", group: "", prefix: "", idDigits: 0, personCodes: false, cardSuffix: null },
];
const pad2 = (n: number) => String(n).padStart(2, "0");
export const isoDay = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`;
const mbi = (r: Rng) => { const L = "ACDEFGHJKMNPQRTUVWXY", A = "0123456789ACDEFGHJKMNPQRTUVWXY"; const c = (s: string) => s[r.int(0, s.length - 1)]; return `${r.int(1, 9)}${c(L)}${c(A)}${r.int(0, 9)}${c(L)}${c(A)}${r.int(0, 9)}${c(L)}${c(L)}${r.int(0, 9)}${r.int(0, 9)}`; };

export const makeWorld = (seed: number, patients: number): World => {
  const r = new Rng(seed);
  const towns = TOWNS.map(([town, zip]) => ({ town, zip }));
  const phone = () => `(${r.pick(["303", "720", "970"])}) ${r.int(200, 999)}-${r.digits(4)}`;
  const practices: Practice[] = PRACTICES.map(([name, short, kind], i) => {
    const sites = r.shuffle(towns).slice(0, r.int(2, 3)).map((t) => { const ph = phone(); return { name: `${short} ${t.town}`, town: t.town, zip: t.zip, street: `${r.int(100, 9900)} ${r.pick(STREETS)}`, phone: ph, fax: r.chance(0.5) ? ph.slice(0, -1) + String((Number(ph.at(-1)) + 1) % 10) : phone() }; });
    const doctors: Doctor[] = Array.from({ length: r.int(5, 8) }, (_, k) => { const sex = r.chance(0.5); return { id: `dr${i + 1}-${k + 1}`, first: r.pick(sex ? FEMALE : MALE), last: r.pick(LAST), npi: `${r.pick([1, 2])}${r.digits(9)}`, practice: short, credentials: r.pick(["MD", "DO", "MD, PhD", "NP", "PA-C"]) }; });
    return { id: short, name, short, kind, sites, doctors };
  });
  const payers: Payer[] = PAYERS.map((p) => ({ ...p, phone: `(800) ${r.int(200, 999)}-${r.digits(4)}` }));
  const today = isoDay(2026, 3, r.int(2, 28));
  const usedNames = new Set<string>();
  const out: Patient[] = [];
  for (let i = 0; i < patients; i++) {
    const sex: "F" | "M" = r.chance(0.52) ? "F" : "M";
    const practice = practices[i % 2 === 0 ? 0 : r.int(0, practices.length - 1)];
    const site = r.pick(practice.sites), doctor = r.pick(practice.doctors);
    let first = r.pick(sex === "F" ? FEMALE : MALE), last = r.chance(0.05) ? r.pick(WORD_SURNAMES) : r.chance(0.03) ? r.pick(TWO_LETTER_SURNAMES) : r.pick(LAST);
    while (usedNames.has(`${first} ${last}`)) { first = r.pick(sex === "F" ? FEMALE : MALE); last = r.pick(LAST); }
    usedNames.add(`${first} ${last}`);
    const payer = r.pick(payers);
    const member = payer.name === "Medicare" ? mbi(r) : `${payer.prefix}${r.digits(payer.idDigits)}`;
    const personCode = payer.personCodes && r.chance(0.6) ? r.pick(["01", "01", "02", "03"]) : null;
    const t = r.pick(towns);
    const birthYear = r.int(1940, 2012), dob = isoDay(birthYear, r.int(1, 12), r.int(1, 28));
    const visits = Array.from({ length: r.int(2, 5) }, () => isoDay(2025, r.int(1, 12), r.int(1, 28))).sort();
    const aliases: Alias[] = [];
    const nicks = nicknamesOf(first);
    if (nicks.length && r.chance(0.3)) aliases.push({ kind: "nickname", first: nicks[0] });
    if (r.chance(0.12)) aliases.push({ kind: "second-surname", last: `${last}-${r.pick(LAST)}` });
    else if (sex === "F" && r.chance(0.1)) aliases.push({ kind: "maiden", last: r.pick(LAST) });
    if (r.chance(0.1)) aliases.push({ kind: "initials" });
    if (r.chance(0.35)) aliases.push({ kind: "garble", last: garble(r, last) });
    aliases.push({ kind: "reversed" });
    if (r.chance(0.5)) aliases.push({ kind: "caps" });
    const spouse = r.chance(0.25) ? { first: r.pick(sex === "F" ? MALE : FEMALE), last } : null;
    const phoneMain = phone();
    const distractors: Patient["distractors"] = [];
    if (r.chance(0.1)) distractors.push({ kind: "phone-digit", value: flipDigit(r, phoneMain), of: phoneMain });
    if (r.chance(0.1)) distractors.push({ kind: "phone-last", value: phoneMain.slice(0, -1) + String((Number(phoneMain.at(-1)) + r.int(1, 9)) % 10), of: phoneMain });
    if (r.chance(0.06) && member.length >= 9) distractors.push({ kind: "id-ocr", value: ocrGarble(r, member), of: member });
    if (r.chance(0.06) && member.length >= 9) distractors.push({ kind: "id-swap", value: swapDigits(r, member), of: member });
    if (r.chance(0.05) && member.length >= 9) distractors.push({ kind: "id-drop", value: dropDigit(r, member), of: member });
    if (r.chance(0.05)) distractors.push({ kind: "id-digit", value: flipDigit(r, member), of: member });
    out.push({ id: `pt${i + 1}`, first, middle: String.fromCharCode(65 + r.int(0, 25)), last, sex, dob, mrn: String(r.int(1000000, 9999999)), payer, member, personCode, phone: phoneMain, phone2: r.chance(0.3) ? phone() : null, email: r.chance(0.4) ? `${first.toLowerCase()}.${last.toLowerCase().replace(/[^a-z]/g, "")}${r.int(1, 99)}@${r.pick(["gmail.com", "yahoo.com", "outlook.com", "comcast.net"])}` : null, street: `${r.int(100, 9900)} ${r.pick(STREETS)}${r.chance(0.2) ? ` Apt ${r.int(1, 40)}` : ""}`, town: t.town, zip: t.zip, zip4: r.digits(4), aliases, spouse, practice, doctor, site, visits, therapyStart: isoDay(r.int(2019, 2025), r.int(1, 12), r.int(1, 28)), distractors });
  }
  return { seed, today, practices, payers, patients: out, towns };
};

const flipDigit = (r: Rng, s: string) => { const idx = [...s].map((c, i) => (/\d/.test(c) ? i : -1)).filter((i) => i > 2); const i = r.pick(idx); const d = (Number(s[i]) + r.int(1, 9)) % 10; return s.slice(0, i) + d + s.slice(i + 1); };
const swapDigits = (r: Rng, s: string) => { const idx = [...s].map((c, i) => (/\d/.test(c) && /\d/.test(s[i + 1] ?? "") && s[i] !== s[i + 1] ? i : -1)).filter((i) => i >= 0); if (!idx.length) return flipDigit(r, s); const i = r.pick(idx); return s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2); };
const dropDigit = (r: Rng, s: string) => { const idx = [...s].map((c, i) => (/\d/.test(c) ? i : -1)).filter((i) => i > 2); const i = r.pick(idx); return s.slice(0, i) + s.slice(i + 1); };
const LOOKALIKE: Record<string, string> = { "0": "O", "1": "l", "2": "Z", "5": "S", "6": "G", "8": "B" };
const ocrGarble = (r: Rng, s: string) => { const dropped = dropDigit(r, s); const idx = [...dropped].map((c, i) => (LOOKALIKE[c] && i > 2 ? i : -1)).filter((i) => i >= 0); if (!idx.length) return dropped; const i = r.pick(idx); return dropped.slice(0, i) + LOOKALIKE[dropped[i]] + dropped.slice(i + 1); };
export const garble = (r: Rng, s: string) => { const swaps: [RegExp, string][] = [[/m/, "rn"], [/rn/, "m"], [/i/, "l"], [/l/, "1"], [/o/, "0"], [/e/, "c"], [/a/, "u"], [/h/, "b"], [/u/, "n"]]; for (const [re, to] of r.shuffle(swaps)) if (re.test(s.slice(1))) return s[0] + s.slice(1).replace(re, to); return s.slice(0, -1) + (s.at(-1) === "n" ? "m" : "n"); };
