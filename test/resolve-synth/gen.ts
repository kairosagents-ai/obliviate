import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "../../engine/lib/dates.ts";

const [outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
if (!outDir) throw new Error("usage: gen.ts <out dir> [--patients=100] [--seed=1]   writes locate-shaped occurrences.jsonl, survey.json and truth.json (synthetic, no PHI)");
const PATIENTS = Number(flag("patients", "100"));
let seed = Number(flag("seed", "1")) >>> 0;
const rnd = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
const chance = (p: number) => rnd() < p;
const digits = (n: number) => Array.from({ length: n }, () => String(Math.floor(rnd() * 10))).join("");

const NICK: Record<string, string[]> = { William: ["Bill", "Will"], Robert: ["Bob", "Rob"], Elizabeth: ["Liz", "Beth"], Margaret: ["Peggy", "Meg"], Richard: ["Rick", "Dick"], James: ["Jim"], Katherine: ["Kate", "Kathy"], Michael: ["Mike"], Thomas: ["Tom"], Jennifer: ["Jen"], Joseph: ["Joe"], Charles: ["Chuck", "Charlie"], Patricia: ["Pat", "Trish"], Daniel: ["Dan"], Edward: ["Ed", "Ted"], Anthony: ["Tony"], Christopher: ["Chris"], Nicholas: ["Nick"], Alexander: ["Alex"], Samuel: ["Sam"] };
const FIRST = [...Object.keys(NICK), "Olivia", "Noah", "Emma", "Liam", "Ava", "Lucas", "Sophia", "Mason", "Isabella", "Ethan", "Mia", "Logan", "Amelia", "Jacob", "Harper", "Aiden", "Evelyn", "Henry", "Abigail", "Sebastian", "Emily", "Owen", "Ella", "Caleb", "Grace", "Wyatt", "Chloe", "Isaac", "Lily", "Gabriel", "Zoe", "Julian", "Nora", "Levi", "Hazel", "Elijah", "Aurora", "Carter", "Violet", "Jayden"];
const LAST = ["Abernathy", "Birkland", "Castellano", "Dunmore", "Eldridge", "Fairweather", "Galloway", "Hartigan", "Iverson", "Jablonski", "Kessler", "Lindqvist", "Marchetti", "Norwood", "Okafor", "Pemberton", "Quintero", "Rasmussen", "Stroud", "Thackeray", "Underhill", "Villanueva", "Whitlock", "Yates", "Zimmerman", "Ashworth", "Beaumont", "Calloway", "Delacroix", "Everly", "Fontaine", "Grimsby", "Holloway", "Ingram", "Jennings", "Kowalczyk", "Lockhart", "Mercado", "Nakamura", "Oduya", "Prescott", "Radcliffe", "Sandoval", "Tremblay", "Vasquez", "Winslow"];
const CITIES = [["Aurora", "CO", "80012"], ["Lakewood", "CO", "80226"], ["Boulder", "CO", "80302"], ["Greeley", "CO", "80631"], ["Loveland", "CO", "80537"], ["Pueblo", "CO", "81003"], ["Castle Rock", "CO", "80104"], ["Parker", "CO", "80134"]];
const STREETS = ["Maple Ave", "Oak St", "Cedar Ln", "Pine Dr", "Birch Ct", "Elm Way", "Spruce Blvd", "Willow Rd"];
const ORGS = [["Wrenfield Neurology Associates", "WNA", "Wrenfield Neuro"], ["Tamberlake Imaging Center", "TIC", "Tamberlake Imaging"], ["Ostler Creek Family Medicine", "OCFM", "Ostler Creek Family Med"], ["Quillridge Physical Therapy Group", "QPTG", "Quillridge PT"], ["Brightwater Mesa Pharmacy Services", "BMPS", "Brightwater Pharmacy"]];
const PAYER_PREFIX = ["ZXA", "QWB", "KLM", "UVT"];
const FORMATS = ["MM/DD/YYYY", "M/D/YYYY", "MM/DD/YY", "MMMM D, YYYY", "MMM D, YYYY", "DD-MMM-YYYY", "YYYY-MM-DD", "MM.DD.YYYY", "D MMMM YYYY"];

type Person = { id: string; first: string; last: string; middle: string; nick: string | null };
const people = new Set<string>();
const mkPerson = (id: string, lastPool: string[]): Person => {
  for (;;) {
    const first = pick(FIRST), last = pick(lastPool);
    if (people.has(`${first} ${last}`)) continue;
    people.add(`${first} ${last}`);
    return { id, first, last, middle: String.fromCharCode(65 + Math.floor(rnd() * 26)), nick: NICK[first] ? pick(NICK[first]) : null };
  }
};
const garble = (s: string) => { const swaps: [RegExp, string][] = [[/m/, "rn"], [/i/, "1"], [/l/, "1"], [/o/, "0"], [/e/, "c"], [/a/, "u"]]; for (const [re, to] of swaps) if (re.test(s.slice(1))) return s[0] + s.slice(1).replace(re, to); return s.slice(0, -1) + (s.at(-1) === "n" ? "m" : "n"); };
const randomDay = () => { const y = 1940 + Math.floor(rnd() * 70), m = 1 + Math.floor(rnd() * 12), d = 1 + Math.floor(rnd() * 28); return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`; };
const visitDay = () => { const m = 1 + Math.floor(rnd() * 10), d = 1 + Math.floor(rnd() * 28); return `2025-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`; };

const providers = Array.from({ length: 12 }, (_, i) => mkPerson(`dr${i + 1}`, LAST));
const sharedSurnames = LAST.slice(0, 10);
const patients = Array.from({ length: PATIENTS }, (_, i) => ({ ...mkPerson(`pt${i + 1}`, i % 10 === 0 ? sharedSurnames : LAST), dob: randomDay(), mrn: digits(8), member: `${pick(PAYER_PREFIX)}${digits(9)}`, phone: `(${pick(["303", "720", "970"])}) ${digits(3)}-${digits(4)}`, street: `${100 + Math.floor(rnd() * 9800)} ${pick(STREETS)}`, city: pick(CITIES) }));

type Occ = Record<string, unknown>;
const occ: Occ[] = [];
const truth: Record<string, string | null> = {};
const cases: Record<string, string> = {};
const dateTruth: Record<string, string> = {};
let line = 0;
const emit = (scope: { file: string; page?: number }, label: string, type: string, part: string | null, text: string, entity: string | null, kase: string) => {
  const key = `${scope.page ? `${scope.file}#p${scope.page}` : scope.file}/${label}`;
  if (!(key in truth)) { truth[key] = entity; cases[key] = kase; }
  occ.push({ kind: scope.page ? "page" : "text", file: scope.file, ...(scope.page ? { page: scope.page, boxes: [[40, 40 + (line % 50) * 22, 180, 18]] } : { line: line % 60, at: Math.floor(rnd() * 40) }), text, nth: 1, type, part, entity: label });
  line++;
};
const date = (scope: { file: string; page?: number }, label: string, day: string) => { const f = pick(FORMATS); const text = render(day, f); dateTruth[text] = day; emit(scope, label, "date", null, text, null, "date"); };

const nameForms = (p: Person) => ({
  base: [["first", p.first], ["last", p.last]],
  middle: [["first", p.first], ["middle", p.middle], ["last", p.last]],
  reversed: [["last", p.last], ["first", p.first]],
  initial: [["first", `${p.first[0]}.`], ["last", p.last]],
  nickname: p.nick ? [["first", p.nick], ["last", p.last]] : null,
  garble: [["first", p.first], ["last", garble(p.last)]],
  lastonly: [["last", p.last]],
  firstonly: [["first", p.first]],
} as Record<string, [string, string][] | null>);

const surnameCount = new Map<string, number>();
for (const p of [...patients, ...providers]) surnameCount.set(p.last, (surnameCount.get(p.last) ?? 0) + 1);
const firstCount = new Map<string, number>();
for (const p of [...patients, ...providers]) firstCount.set(p.first, (firstCount.get(p.first) ?? 0) + 1);

const emitName = (scope: { file: string; page?: number }, label: string, p: Person, form: string) => {
  const parts = nameForms(p)[form] ?? nameForms(p).base;
  const unique = form === "lastonly" ? surnameCount.get(p.last) === 1 : form === "firstonly" ? firstCount.get(p.first) === 1 : true;
  for (const [part, text] of parts) emit(scope, label, "name", part, text, unique ? p.id : null, form);
};

for (const [i, p] of patients.entries()) {
  const n = String(i + 1).padStart(3, "0");
  const dr = pick(providers), dr2 = pick(providers), org = pick(ORGS), org2 = pick(ORGS);
  const note = { file: `notes/${n}-visit.txt` };
  emitName(note, "p1", p, pick(["base", "middle", "base", "reversed"]));
  emit(note, "p1", "id", null, p.mrn, p.id, "id");
  date(note, "p1", p.dob);
  date(note, "v1", visitDay());
  emit(note, "p1", "place", null, p.street, p.id, "street");
  emit(note, "p1", "place", null, `${p.city[0]}, ${p.city[1]} ${p.city[2]}`, `city${CITIES.indexOf(p.city)}`, "city");
  emitName(note, "d1", dr, pick(["base", "initial", "middle"]));
  emit(note, "o1", "org", null, org[0], `org${ORGS.indexOf(org)}`, "orgfull");
  if (chance(0.4)) emitName(note, "p2", p, "firstonly");

  const ref = { file: `referrals/${n}-referral.txt` };
  emitName(ref, "p1", p, pick(["base", "nickname", "initial", "middle"]));
  emit(ref, "p1", "id", null, p.member, p.id, "id");
  date(ref, "p1", p.dob);
  emit(ref, "p1", "id", null, p.phone, p.id, "phone");
  emitName(ref, "d1", dr2, pick(["base", "lastonly"]));
  emit(ref, "o1", "org", null, pick(org2.slice(1)), `org${ORGS.indexOf(org2)}`, "orgabbrev");
  emit(ref, "l1", "place", null, `${p.city[0]} ${p.city[2]}`, `city${CITIES.indexOf(p.city)}`, "cityzip");

  if (chance(0.7)) {
    const claim = { file: `claims/${n}-claim.pdf`, page: 1 };
    emitName(claim, "p1", p, pick(["garble", "base", "reversed", "garble"]));
    emit(claim, "p1", "id", null, chance(0.5) ? p.member : p.mrn, p.id, "id");
    date(claim, "p1", p.dob);
    date(claim, "v1", visitDay());
    emit(claim, "o1", "org", null, pick(org), `org${ORGS.indexOf(org)}`, "organy");
    if (chance(0.5)) emit(claim, "r1", "id", null, `${p.member.slice(0, 3)}${digits(9)}`, null, "idonly-unknown");
  }
  if (chance(0.5)) {
    const fax = { file: `faxes/${n}-fax.pdf`, page: 1 };
    emitName(fax, "p1", p, pick(["base", "initial", "nickname", "garble"]));
    emit(fax, "r1", "id", null, chance(0.6) ? p.mrn : p.member, p.id, "idonly-known");
    date(fax, "f1", visitDay());
    emitName(fax, "d1", dr, pick(["base", "initial"]));
  }
}

const notes = `## Summary\nSynthetic export of a Colorado neurology practice: ${PATIENTS} patients, each with a visit note, a referral letter and often a scanned claim form and a fax cover. Twelve referring and treating physicians and five organisations (the practice, an imaging centre, a family medicine group, a physical therapy group, a pharmacy) recur across patients, written in full or by abbreviation.\n\n## Subjects and how they are separated\nOne patient per file; the patient number is the file name prefix. Physicians and organisations are shared across files.\n\n## Time\nUS date order. Dates of birth from the 1940s to 2000s; visits in 2025.\n\n## People and roles seen\nPatients (first, middle initial, last; nicknames and initials in letters; OCR errors on scanned forms), physicians (Dr., MD), no family members.\n\n## Risks for a find-and-replace transform\nSeveral patients share a surname with another patient or with a physician. Member ids share a three-letter payer prefix.`;
mkdirSync(join(outDir, "locate"), { recursive: true });
writeFileSync(join(outDir, "locate", "occurrences.jsonl"), occ.map((o) => JSON.stringify(o)).join("\n") + "\n");
writeFileSync(join(outDir, "locate", "unresolved.jsonl"), "");
writeFileSync(join(outDir, "survey.json"), JSON.stringify({ subjects: "many", reference_date: { value: "2025", where: "visit dates" }, groups: [], notes, approved: true, policy: { source: "default" } }, null, 1));
writeFileSync(join(outDir, "truth.json"), JSON.stringify({ labels: truth, cases, dates: dateTruth, entities: { patients: patients.map((p) => p.id), providers: providers.map((p) => p.id), orgs: ORGS.map((_, i) => `org${i}`), cities: CITIES.map((_, i) => `city${i}`) } }, null, 1));
const byCase: Record<string, number> = {};
for (const k of Object.keys(truth)) byCase[cases[k]] = (byCase[cases[k]] ?? 0) + 1;
console.log(`${occ.length} occurrences, ${Object.keys(truth).length} label groups (${Object.values(truth).filter((v) => v === null).length} unlinkable by design), ${Object.keys(dateTruth).length} distinct date texts; cases ${JSON.stringify(byCase)}`);
