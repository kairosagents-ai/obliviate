import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "../../engine/lib/dates.ts";
import { Writer, monthName, writeDocs } from "./docs.ts";
import { PAGE, boxFor, boxFromOcr, ocrBoxes, renderDoc } from "./render.ts";
import { Rng, isoDay, makeWorld, type Patient } from "./world.ts";

const [outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
if (!outDir) throw new Error("usage: gen.ts <out dir> [--patients=100] [--seed=1] [--scans=0.3]   writes <out>/in/… documents, <out>/truth.json, <out>/world.json (synthetic, no PHI)");
const PATIENTS = Number(flag("patients", "100")), SEED = Number(flag("seed", "1")), SCANS = Number(flag("scans", "0.3"));
const world = makeWorld(SEED, PATIENTS);
const r = new Rng(SEED * 7919 + 13);
const w = new Writer(world, r);
const pad = (n: number, k: number) => String(n).padStart(k, "0");
const COMPLAINTS = ["chronic migraine without aura", "episodic migraine with aura", "cervical dystonia", "trigeminal neuralgia", "essential tremor", "post-stroke spasticity", "chronic low back pain", "carpal tunnel syndrome", "type 2 diabetes with neuropathy", "generalized anxiety disorder"];
const DRUGS = [["Botox", "200 units", "J0585"], ["Emgality", "120 mg/mL", "J3490"], ["Aimovig", "140 mg", "J3490"], ["Nurtec ODT", "75 mg", "N/A"], ["Topiramate", "50 mg", "N/A"], ["Gabapentin", "300 mg", "N/A"], ["Propranolol", "40 mg", "N/A"], ["Ubrelvy", "100 mg", "N/A"]];
const ICD = ["G43.709", "G43.109", "G24.3", "G50.0", "G25.0", "I69.351", "M54.50", "G56.01", "E11.42", "F41.1"];
const SENTENCES = ["Patient reports headache frequency of about 15 days per month.", "No new focal deficits on exam today.", "Reviewed prior imaging; no acute findings.", "Discussed risks, benefits and alternatives; patient wishes to proceed.", "Medication reconciliation completed with the patient.", "Blood pressure 128/82, pulse 72, weight stable.", "Will continue current regimen and follow up as scheduled.", "Patient denies chest pain, shortness of breath or syncope.", "Prior trials failed due to inadequate response or side effects.", "Labs within normal limits except mildly elevated LDL."];
const fullName = (p: Patient) => `${p.first} ${p.last}`;
const docId = () => `${pad(r.int(1, 99999999), 8)}`.replace(/./g, () => "0123456789abcdef"[r.int(0, 15)]);
const faxName = (day: string, fax: string) => { const d = fax.replace(/\D/g, ""); return `${day} ${pad(r.int(7, 17), 2)}.${pad(r.int(0, 59), 2)} ${r.pick(["AM", "PM"])} - ${r.int(1, 9)} fax pages from (${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}.txt`; };
const spouseName = (p: Patient) => p.spouse ? [{ text: p.spouse.first, type: "name", part: "first", entity: `${p.id}-spouse`, case: "spouse" }, " ", { text: p.spouse.last, type: "name", part: "last", entity: `${p.id}-spouse`, case: "spouse" }] : [];

for (const p of world.patients) {
  const dr = p.doctor, site = p.site, pr = p.practice;
  const [drug, strength, jcode] = r.pick(DRUGS), icd = r.pick(ICD), complaint = r.pick(COMPLAINTS);
  const visit = p.visits.at(-1)!, first = p.visits[0];

  w.open(`${pr.short}/notes/${p.id}-visit-${visit}.txt`);
  w.plain(`${w.keep(pr.name)} · ${w.keep(site.name)}`);
  w.line([{ text: site.street, type: "place", entity: `org-${pr.short}`, case: "site-street", role: "org" }, ", ", { text: site.town, type: "place", entity: `org-${pr.short}`, case: "site-town", role: "org" }, `, CO ${site.zip} · tel `, { text: site.phone, type: "id", entity: `org-${pr.short}`, case: "site-phone", role: "org" }, " · fax ", { text: site.fax, type: "id", entity: `org-${pr.short}`, case: "site-fax", role: "org" }]);
  w.plain("");
  w.line(["Patient: ", ...w.name(p, r.pick(["base", "middle", "last-first", "caps"])), "    MRN: ", { text: p.mrn, type: "id", entity: p.id, case: "mrn" }]);
  w.line(["DOB: ", w.date(p.dob, p.id, "dob"), "    Sex: ", p.sex, "    Visit: ", w.date(visit, p.id, "visit")]);
  w.line(["Address: ", ...w.address(p)]);
  w.line(["Phone: ", w.phone(p, r.pick(["paren", "dash", "bare"])), p.email ? "    Email: " : "", ...(p.email ? [{ text: p.email, type: "id", entity: p.id, case: "email" }] : [])]);
  w.line(["Insurance: ", w.keep(p.payer.name), "    Member ID: ", w.member(p, p.personCode && r.chance(0.5) ? "code" : "plain"), p.payer.group ? `    Group: ${w.keep(p.payer.group)}` : ""]);
  w.plain("", `Chief complaint: ${complaint}. Diagnosis ${w.keep(icd)}.`);
  w.line([...w.doctor(dr), " saw the patient with ", ...(p.spouse && r.chance(0.5) ? ["spouse ", ...spouseName(p), " present. "] : ["no one else present. "]), r.pick(SENTENCES)]);
  w.line([`Therapy: ${w.keep(drug)} ${w.keep(strength)} (${w.keep(jcode)}), started `, r.chance(0.5) ? w.monthOnly(p.therapyStart, p.id) : w.date(p.therapyStart, p.id, "therapy-start"), ". ", r.pick(SENTENCES)]);
  w.line([r.pick(SENTENCES), " Last injection ", w.noYear(first, p.id), "; next due ", w.date(isoDay(2026, Number(visit.slice(5, 7)) % 12 + 1, 15), p.id, "due"), "."]);
  if (p.aliases.some((a) => a.kind === "nickname")) w.line(["Patient prefers to be called ", ...w.name(p, "nickname").slice(0, 1), "."]);
  if (p.aliases.some((a) => a.kind === "first-only" || a.kind === "initials") || r.chance(0.3)) w.line([...w.name(p, "first-only"), " tolerated the procedure well."]);
  for (const d of p.distractors) if (d.kind === "phone-digit" || d.kind === "phone-last") w.line(["Note: callback number on file reads ", { text: d.value, type: "id", entity: `${p.id}-distractor`, case: `distractor-${d.kind}` }, ", please confirm with the patient."]);
  w.plain("");
  w.line(["Electronically signed by ", ...w.doctor(dr), `, ${w.keep(pr.name)}.`]);
  w.close();

  w.open(`${pr.short}/referrals/${p.id}-referral.txt`);
  const other = r.pick(world.practices.filter((x) => x !== pr)), odr = r.pick(other.doctors);
  w.plain(`${w.keep(other.name)}`);
  w.line([`Referral to ${w.keep(pr.name)} · Attn: `, ...w.doctor(dr)]);
  w.plain("");
  w.line(["Re: ", ...w.name(p, r.pick(["second", "nickname", "initial", "base", "middle"])), "  DOB ", w.date(p.dob, p.id, "dob")]);
  w.line(["Insurance: ", w.keep(p.payer.name), "  ID ", w.member(p, p.personCode && r.chance(0.5) ? "dashcode" : r.chance(0.3) ? "spaced" : "plain"), p.payer.bin ? `  BIN ${w.keep(p.payer.bin)} PCN ${w.keep(p.payer.pcn)}` : ""]);
  w.line(["Best contact: ", w.phone(p, r.pick(["dots", "plus", "dash"])), p.phone2 ? ", alt " : "", ...(p.phone2 ? [{ text: p.phone2, type: "id", entity: p.id, case: "phone2" }] : [])]);
  if (p.spouse) w.line(["Subscriber: ", ...spouseName(p), " (spouse), same address."]);
  w.line(["Dear ", ...w.doctor(dr), ", I am referring ", ...w.name(p, "base"), ` for evaluation of ${complaint}. `, r.pick(SENTENCES)]);
  w.line(["Seen in our office on ", w.date(first, p.id, "visit"), " and again ", w.noYear(visit, p.id), ". ", r.pick(SENTENCES)]);
  for (const d of p.distractors) if (!d.kind.startsWith("phone")) w.line(["Our records show the plan ID as ", { text: d.value, type: "id", entity: `${p.id}-distractor`, case: `distractor-${d.kind}` }, "; please verify against the card."]);
  w.plain("");
  w.line(["Sincerely, ", ...w.doctor(odr), ` · NPI ${w.keep(odr.npi)}`]);
  w.close();

  if (r.chance(SCANS)) {
    const day = r.pick(p.visits);
    w.open(`${pr.short}/faxes/${faxName(day, other.sites[0].fax)}`);
    w.plain(`FAX COVER SHEET`, `From: ${w.keep(other.name)} ${w.keep(other.sites[0].name)}  Fax ${other.sites[0].fax}`);
    w.line([`To: ${w.keep(pr.name)}  Attn `, ...w.doctor(dr)]);
    w.plain("");
    w.line(["Date: ", w.date(day, p.id, "fax-date", "MM/DD/YY"), "   Pages: ", String(r.int(2, 9))]);
    w.line(["Patient: ", ...w.name(p, r.pick(["caps", "garble", "last-first", "base"])), "   DOB ", w.date(p.dob, p.id, "dob", r.pick(["MM/DD/YYYY", "M/D/YY", "MMDDYYYY"]))]);
    w.line(["Member: ", w.member(p, p.payer.cardSuffix && r.chance(0.6) ? "card" : "plain"), "   Phone ", w.phone(p, "paren")]);
    w.line(["Address: ", ...w.address(p)]);
    w.plain("", `Enclosed: clinical notes, ${w.keep(drug)} prior authorization request, ${w.keep(icd)}.`, `Confidentiality notice: this fax contains protected health information.`);
    w.close({ pages: [], degrade: r.chance(0.5), format: r.pick(["pdf", "tiff", "pdf"]) });
  }

  if (r.chance(SCANS)) {
    w.open(`${pr.short}/faxes/${p.id}-notes-${visit}.txt`);
    const recase = (parts: any[], kase: string) => parts.map((x) => (typeof x === "string" ? x : { ...x, case: kase }));
    const stamp = (kase: string) => [...recase(w.name(p, "last-first"), kase), "   DOB ", w.date(p.dob, p.id, kase, "MM/DD/YYYY")];
    const sentences = (n: number) => w.plain(...Array.from({ length: n }, () => r.pick(SENTENCES)));
    const pageOf = (n: number, body: () => void) => {
      const start = w.count;
      w.line([`${w.keep(pr.name)} · ${w.keep(site.name)} · Fax `, { text: site.fax, type: "id", entity: `org-${pr.short}`, case: "page-header", role: "org" }]);
      w.line(["Patient: ", ...stamp("page-header"), "   MRN ", { text: p.mrn, type: "id", entity: p.id, case: "page-header" }]);
      w.plain("");
      body();
      while (w.count < start + PAGE.linesPerPage - 2) w.plain("");
      w.line([`Page ${n} of 3 · `, ...stamp("page-footer")]);
      w.plain("");
    };
    pageOf(1, () => {
      w.line(["Progress note, visit ", w.date(visit, p.id, "page-body")]);
      sentences(6);
      w.line(["Identity confirmed with ", ...recase(w.name(p, "first-only"), "page-second"), ", DOB ", w.date(p.dob, p.id, "page-second", "MM/DD/YYYY"), " matches the chart."]);
      sentences(5);
    });
    pageOf(2, () => {
      sentences(4);
      w.line(["Phone on file ", { ...w.phone(p, r.pick(["paren", "one", "dash"])), case: "page-body" }, p.spouse ? "; emergency contact " : "; no emergency contact on file", ...(p.spouse ? [...recase(spouseName(p), "page-body"), " (spouse)"] : []), "."]);
      sentences(6);
      w.line([...w.doctor(dr), " reviewed the plan with the patient."]);
    });
    pageOf(3, () => {
      w.plain(`Medications: ${w.keep(drug)} ${w.keep(strength)}; ${r.pick(DRUGS)[0]}.`);
      sentences(5);
      w.line(["Follow up ", w.date(isoDay(2026, Number(visit.slice(5, 7)) % 12 + 1, 10), p.id, "page-body"), " at ", { text: site.town, type: "place", entity: `org-${pr.short}`, case: "site-town", role: "org" }, "."]);
      w.plain("");
      w.line(["Electronically signed ", ...w.doctor(dr), "."]);
    });
    w.close({ pages: [], degrade: r.chance(0.5), format: r.pick(["pdf", "tiff"]) });
  }

  if (r.chance(0.5)) {
    w.open(`${pr.short}/portal/${p.id}-pa-${visit}.txt`);
    const key = `B${r.digits(7)}`, auth = `PA-${String.fromCharCode(65 + r.int(0, 25))}${r.digits(7)}`;
    w.plain(`Prior Authorization Request  Key ${w.keep(key)}  Status: ${r.pick(["Approved", "Pending", "Denied"])}`, `Payer: ${w.keep(p.payer.name)}  Plan group ${w.keep(p.payer.group || "N/A")}`);
    w.line(["Patient name: ", ...w.name(p, "last-first"), "   Patient DOB: ", w.date(p.dob, p.id, "dob", "MM/DD/YYYY")]);
    w.line(["Member ID: ", w.member(p, p.personCode ? "code" : "plain"), "   Prescriber: ", ...w.doctor(dr), " NPI ", w.keep(dr.npi)]);
    w.line([`Drug: ${w.keep(drug)} ${w.keep(strength)}  Dx: ${w.keep(icd)}  Therapy start: `, w.date(p.therapyStart, p.id, "therapy-start", "MMMM D, YYYY")]);
    w.line(["Request date: ", w.date(visit, p.id, "visit", "M/D/YYYY"), "  Auth valid through ", w.date(isoDay(2027, Number(visit.slice(5, 7)), Number(visit.slice(8, 10))), p.id, "auth-end", "MM/DD/YYYY"), `  Auth # ${w.keep(auth)}`]);
    w.line(["Log: submitted ", w.date(visit, p.id, "visit", "YYYY-MM-DD"), "; payer received ", w.date(visit, p.id, "visit", "MMM D, YYYY"), "; decision mailed ", w.date(visit, p.id, "visit", "MM/DD/YYYY"), "."]);
    w.plain(`Failed prior therapies: ${r.pick(DRUGS)[0]} (${r.int(2019, 2024)}), ${r.pick(DRUGS)[0]} (${monthName(p.therapyStart)} ${p.therapyStart.slice(0, 4)}).`);
    w.close();
  }
}

for (const pr of world.practices) {
  const mine = world.patients.filter((p) => p.practice === pr);
  if (!mine.length) continue;
  w.open(`${pr.short}/export/patients.json`);
  w.plain("{", `  "practice": ${JSON.stringify(pr.name)},`, `  "exported": "${world.today}",`, `  "patients": {`);
  mine.forEach((p, i) => {
    const rid = `ZZZZZ${pad(r.int(0, 99999), 5)}`.replace(/\d/g, (d) => r.pick(["0123456789", "ABCDEFGHJKLMNPQRSTUVWXYZ"])[r.int(0, 9)]);
    w.line([`    "`, { text: rid, type: "id", entity: p.id, case: "record-id-key" }, `": {`]);
    w.line([`      "name": "`, { text: p.last.toUpperCase(), type: "name", part: "last", entity: p.id, case: "json-caps" }, `, `, { text: p.first.toUpperCase(), type: "name", part: "first", entity: p.id, case: "json-caps" }, `",`]);
    w.line([`      "dob": "`, w.date(p.dob, p.id, "dob", "YYYY-MM-DD"), `",`]);
    w.line([`      "mrn": "`, { text: p.mrn, type: "id", entity: p.id, case: "mrn" }, `",`]);
    w.line([`      "member_id": "`, w.member(p, "plain"), `",`]);
    w.line([`      "phone": "`, w.phone(p, "bare"), `",`]);
    w.line([`      "note": "Seen ${monthName(p.visits[0])}.\\nCalled back by `, ...w.name(p, "first-only"), `\\nAddress on file: `, { text: p.street, type: "place", entity: p.id, case: "json-street" }, `, `, { text: p.town, type: "place", entity: p.id, case: "json-town" }, ` `, w.zip(p, "glued"), `",`]);
    w.line([`      "site": "`, { text: p.site.town.toUpperCase(), type: "place", entity: `org-${pr.short}`, case: "site-caps", role: "org" }, `",`]);
    w.line([`      "portal": "https://portal.example.net/`, { text: p.site.town.toLowerCase().replace(/\s+/g, "-"), type: "place", entity: `org-${pr.short}`, case: "site-slug", role: "org" }, `/schedule",`]);
    w.plain(`      "payer": ${JSON.stringify(p.payer.name)}`, `    }${i < mine.length - 1 ? "," : ""}`);
  });
  w.plain("  }", "}");
  w.close();

  w.open(`${pr.short}/export/roster.csv`);
  w.plain("mrn,last,first,dob,member_id,phone,zip,doctor,site");
  for (const p of mine) w.line([{ text: p.mrn, type: "id", entity: p.id, case: "mrn" }, ",", { text: p.last, type: "name", part: "last", entity: p.id, case: "csv" }, ",", { text: p.first, type: "name", part: "first", entity: p.id, case: "csv" }, ",", w.date(p.dob, p.id, "dob", "M/D/YYYY"), ",", w.member(p, "plain"), ",", w.phone(p, "dash"), ",", w.zip(p, "zip"), ",", { text: p.doctor.last, type: "name", part: "last", entity: p.doctor.id, case: "clinician-last" }, `,${pr.short} `, { text: p.site.town, type: "place", entity: `org-${pr.short}`, case: "site-town", role: "org" }]);
  w.close();

  w.open(`${pr.short}/schedule.csv`);
  w.plain("provider,site,weekday,start,end,hold_id,patient");
  for (const p of mine.slice(0, Math.min(mine.length, 40))) { const day = r.pick(p.visits); w.line([...w.doctor(p.doctor, "last-first"), `,${pr.short} `, { text: p.site.town, type: "place", entity: `org-${pr.short}`, case: "site-town", role: "org" }, `,${r.pick(["Mon", "Tue", "Wed", "Thu", "Fri"])},${r.int(8, 15)}:00,${r.int(8, 15)}:30,`, { text: `HOLD-${p.doctor.last.toUpperCase()}-${day.slice(5, 7)}${day.slice(8, 10)}`, type: "id", entity: p.doctor.id, case: "hold-id", role: "clinician" }, ",", ...w.name(p, "last-first")]); }
  w.derived.push({ pattern: "HOLD-<DOCTOR SURNAME>-<MMDD>", example: `HOLD-${pr.doctors[0].last.toUpperCase()}-0115` });
  w.close();

  w.open(`${pr.short}/lookups.json`);
  w.plain("{", `  "patient_kinds": [${pr.doctors.slice(0, 3).map((d) => JSON.stringify(`${d.first} ${r.pick(["Government Insurance", "Commercial", "Self Pay"])}`)).join(", ")}],`, `  "document_categories": [${pr.sites.map((s) => JSON.stringify(`${s.name} Faxes`)).join(", ")}, "Referrals", "Prior Auth"],`, `  "sites": [${pr.sites.map((s) => JSON.stringify(s.name)).join(", ")}]`, "}");
  w.close();
}
w.derived.push({ pattern: "<YYYY-MM-DD> <HH.MM> <AM|PM> - <N> fax pages from (<AAA>) <BBB>-<CCCC>", example: faxName("2025-01-15", "(303) 555-0100") });

rmSync(join(outDir, "in"), { recursive: true, force: true });
mkdirSync(join(outDir, "in"), { recursive: true });
const rendered = writeDocs(join(outDir, "in"), w, { render: renderDoc, boxFor, ocr: ocrBoxes, boxFromOcr, renderWidth: PAGE.w });
const entities = new Map<string, Set<string>>();
for (const t of w.truth) if (t.type === "name" || t.type === "id") entities.set(t.entity, (entities.get(t.entity) ?? new Set()).add(t.text));
const nearDuplicates = [...world.patients.flatMap((p) => p.distractors.map((d) => ({ a: d.of, b: d.value, edit: d.kind, entity: p.id }))), ...world.practices.flatMap((pr) => pr.sites.filter((s) => s.fax.slice(0, -1) === s.phone.slice(0, -1)).map((s) => ({ a: s.phone, b: s.fax, edit: "fax-last", entity: `org-${pr.short}` })))];
const personCodes = world.patients.filter((p) => p.personCode || p.payer.cardSuffix).map((p) => ({ base: p.member, forms: [p.personCode ? `${p.member}${p.personCode}` : null, p.personCode ? `${p.member}-${p.personCode}` : null, p.payer.cardSuffix ? `${p.member}${p.payer.cardSuffix}` : null].filter(Boolean) }));
const dates: Record<string, string> = {};
for (const t of w.truth) if (t.type === "date") { const p = world.patients.find((x) => x.id === t.entity); if (!p) continue; for (const day of [p.dob, ...p.visits, p.therapyStart]) for (const f of ["MM/DD/YYYY", "M/D/YYYY", "MM/DD/YY", "M/D/YY", "MMMM D, YYYY", "MMM D, YYYY", "DD-MMM-YYYY", "YYYY-MM-DD", "MM-DD-YYYY", "MMDDYYYY", "M/D", "MM/DD", "MMM D", "MMMM D", "MMMM YYYY", "MM/YYYY", "MMM YYYY"]) if (render(day, f) === t.text) dates[t.text] = day; }
writeFileSync(join(outDir, "truth.json"), JSON.stringify({ seed: SEED, patients: PATIENTS, today: world.today, occurrences: w.truth, entities: Object.fromEntries([...entities.entries()].map(([k, v]) => [k, [...v]])), near_duplicates: nearDuplicates, person_codes: personCodes, dates, kept: [...w.kept], derived: w.derived }, null, 1));
writeFileSync(join(outDir, "world.json"), JSON.stringify(world, null, 1));
const byCase: Record<string, number> = {};
for (const t of w.truth) byCase[t.case] = (byCase[t.case] ?? 0) + 1;
console.log(`${world.patients.length} patients, ${w.docs.length} documents (${w.docs.filter((d) => d.scan).length} scans, ${rendered.pages} pages, boxes from OCR ${rendered.fromOcr}, computed ${rendered.computed}), ${w.truth.length} truth occurrences, ${Object.keys(dates).length} date texts; cases ${JSON.stringify(byCase)}`);
