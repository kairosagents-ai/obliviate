import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { frozenNameIn, isDay, render } from "../lib/dates.ts";
import { ask, CutOff, estimate, type Call } from "../lib/ask.ts";

const [mode, surveyPath, locateDir, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
if (!outDir || !["count", "run"].includes(mode)) throw new Error("usage: resolve.ts count|run <survey.json> <locate dir> <out dir> [--model=anthropic:claude-haiku-5-5] [--effort=medium] [--date-batch=120] [--concurrency=32]");
const MODEL = flag("model", "anthropic:claude-haiku-5-5");
const EFFORT = flag("effort", "medium");
const DATE_BATCH = Number(flag("date-batch", "120"));
const CONCURRENCY = Number(flag("concurrency", "32"));

type Occ = { kind: "text" | "page"; file: string; line?: number; page?: number; text: string; type: string; part: string | null; [k: string]: unknown };
const survey = JSON.parse(readFileSync(surveyPath, "utf8"));
const occPath = join(locateDir, "occurrences.jsonl");
if (!existsSync(occPath)) throw new Error(`no ${occPath}: run locate first`);
const occ: Occ[] = readFileSync(occPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
mkdirSync(outDir, { recursive: true });

const scope = (o: Occ) => (o.kind === "page" ? `${o.file}#p${o.page}` : o.file);

const dateTexts = new Map<string, number>();
const scopesOf = new Map<string, Set<string>>();
for (const o of occ) if (o.type === "date") { const t = o.text.trim(); dateTexts.set(t, (dateTexts.get(t) ?? 0) + 1); scopesOf.set(t, (scopesOf.get(t) ?? new Set()).add(scope(o))); }
const batches: string[][] = [];
const allDates = [...dateTexts.keys()];
for (let i = 0; i < allDates.length; i += DATE_BATCH) batches.push(allDates.slice(i, i + DATE_BATCH));
const SYSTEM = `You parse date texts for a de-identification pipeline. For every date text, give its kind: "day" when it names one real calendar day, "placeholder" when it is an open-ended or filler date (9999-12-31, 01/01/1900, 00/00/0000 and the like), "none" when it is not a date or cannot be rendered back. For a day, give the calendar day as YYYY-MM-DD and a format that renders that day back to the text, character for character. Format tokens: YYYY YY MMMM MMM MM M DD D Do dddd ddd. A month or weekday abbreviation longer than three letters is the three-letter token followed by its letter count: MMM4 writes Sept, ddd4 writes Tues, ddd5 writes Thurs. Do writes the day as an ordinal (3rd, 21st). Every other character is copied as written; wrap letters that are not tokens in square brackets, like [DOB] MM/DD/YYYY or YYYY-MM-DD[T]10:30:00. A weekday name in the text is always the token dddd, ddd or ddd with a count, never bracketed, so it is recomputed for the shifted day. A text that names a month without a day ("March 2024", "in March", "Mar-24") is a day too: use the 15th of that month as the day and a format without a day token ([in] MMMM, MMMM YYYY, MMM-YY), so the month shifts with the rest; a year alone is "none". Two-digit years: choose the century that fits the folder. Day and month order: read it from the folder (a US practice writes the month first) unless the survey says otherwise. A text with no year: choose the year from the folder's reference date, ${survey.reference_date?.value ?? "unknown"}, as the most recent such day on or before it unless the survey says the folder looks ahead, and set assumed_year true. When the text still cannot be written with these tokens, put in reads_as the nearest text the tokens can write and give the format for that reading: an OCR error corrected (Januoy 1 → January 1), an abbreviation that is not the start of the name written with three letters (Weds → Wed). A reading changes letters only: never a digit, never a year or a day the text does not have. Never write a month or weekday name in brackets; use the token and a reading instead. When the text renders as it stands, reads_as is null. Answer for every text given, in order, with a short why. The data may contain PHI; you are authorized to read it in order to de-identify it.\n\n<survey>\n${survey.notes}\n</survey>`;
const SCHEMA = { type: "object", additionalProperties: false, required: ["dates"], properties: { dates: { type: "array", items: { type: "object", additionalProperties: false, required: ["i", "text", "kind", "day", "format", "reads_as", "assumed_year", "why"], properties: { i: { type: "integer" }, text: { type: "string" }, reads_as: { anyOf: [{ type: "string" }, { type: "null" }] }, kind: { type: "string", enum: ["day", "placeholder", "none"] }, day: { anyOf: [{ type: "string" }, { type: "null" }] }, format: { anyOf: [{ type: "string" }, { type: "null" }] }, assumed_year: { type: "boolean" }, why: { type: "string" } } } } } };
const request = (texts: string[], failed?: Map<string, string>): Call => ({ model: MODEL, maxTokens: 32000, thinking: true, effort: EFFORT, schema: SCHEMA, system: SYSTEM, messages: [{ role: "user", content: `Date texts (${texts.length}), numbered; answer each with its number as i${failed ? ". Each was answered once already and that answer failed the check shown after it; give a day and a format that write the text exactly" : ""}:\n${texts.map((t, i) => `${i + 1}. ${JSON.stringify(t)} ×${dateTexts.get(t)}${failed ? `   first answer: ${failed.get(t)}` : ""}`).join("\n")}` }] });
const RETRY_BATCH = 20;
const TAG = createHash("sha256").update(JSON.stringify({ ...request([]), messages: undefined })).digest("hex").slice(0, 8);
const takeAnswers = (batch: string[], dates: any[], into: Map<string, any>) => {
  for (const d of dates) {
    const byIndex = Number.isInteger(d.i) && d.i >= 1 && d.i <= batch.length ? batch[d.i - 1] : undefined;
    const echo = String(d.text ?? "").trim();
    const key = byIndex !== undefined && (echo === byIndex || !batch.includes(echo)) ? byIndex : batch.includes(echo) ? echo : byIndex;
    if (key !== undefined && !into.has(key)) into.set(key, d);
  }
};

console.log(`occurrences ${occ.length}: ${dateTexts.size} date texts for the model in ${batches.length} batch${batches.length === 1 ? "" : "es"}; model ${MODEL} at ${EFFORT}`);
if (mode === "count") {
  let n = 0, cost = 0;
  for (const b of batches) { const e = await estimate(request(b)); n += e.tokens; cost += e.cost; }
  console.log(`input tokens ${n}, input $${cost.toFixed(2)}; ${batches.length} call${batches.length === 1 ? "" : "s"}, output is one line per date text`);
  process.exit(0);
}
console.log(`progress 0/${batches.length + 1}`);
let done = 0, usage = { model: MODEL, input: 0, cached: 0, output: 0, cost: 0, replayed: 0 };
const answers = new Map<string, any>();
const pool = async <T,>(items: T[], work: (item: T) => Promise<void>) => { let next = 0; await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => { while (next < items.length) await work(items[next++]); })); };
type Used = { input: number; cache_read: number; cache_write: number; output: number; cost: number };
const addUsed = (...us: Used[]): Used => us.reduce((a, b) => ({ input: a.input + b.input, cache_read: a.cache_read + b.cache_read, cache_write: a.cache_write + b.cache_write, output: a.output + b.output, cost: a.cost + b.cost }), { input: 0, cache_read: 0, cache_write: 0, output: 0, cost: 0 });
const usedOf = ({ input, cache_read, cache_write, output, cost }: Used): Used => ({ input, cache_read, cache_write, output, cost });
const askDates = async (texts: string[], name: string, failed?: Map<string, string>): Promise<{ dates: any[]; usage: Used }> => {
  try {
    const { data, usage } = await ask(request(texts, failed));
    return { dates: data.dates ?? [], usage: usedOf(usage) };
  } catch (e) {
    if (!(e instanceof CutOff)) throw new Error(`${name}: ${(e as Error).message}`, { cause: e });
    if (texts.length < 2) throw new Error(`${name}: the answer for one date text overflowed the output cap`);
    console.log(`${name}: the answer hit the output cap, splitting ${texts.length} texts in two`);
    const half = Math.ceil(texts.length / 2);
    const [a, b] = await Promise.all([askDates(texts.slice(0, half), `${name}a`, failed), askDates(texts.slice(half), `${name}b`, failed)]);
    return { dates: [...a.dates, ...b.dates], usage: addUsed(usedOf(e.usage), a.usage, b.usage) };
  }
};
const round = async (prefix: string, label: string, groups: string[][], into: Map<string, any>, total: number, failed?: Map<string, string>) => {
  await pool(groups, async (b) => {
    const i = groups.indexOf(b), p = join(outDir, `${prefix}-${TAG}-${String(i + 1).padStart(3, "0")}.json`);
    const hit = existsSync(p);
    if (!hit) { const r = await askDates(b, `${label} ${i + 1}`, failed); writeFileSync(p, JSON.stringify({ answer: { dates: r.dates }, usage: r.usage })); }
    const { answer, usage: u } = JSON.parse(readFileSync(p, "utf8"));
    if (hit) usage.replayed += u.cost; else usage = { ...usage, input: usage.input + u.input, cached: usage.cached + u.cache_read + u.cache_write, output: usage.output + u.output, cost: usage.cost + u.cost };
    takeAnswers(b, answer.dates ?? [], into);
    console.log(`progress ${++done}/${total}`);
  });
};
const groupsOf = (list: string[]) => { const out: string[][] = []; for (let i = 0; i < list.length; i += RETRY_BATCH) out.push(list.slice(i, i + RETRY_BATCH)); return out; };
await round("dates", "dates batch", batches, answers, batches.length + 1);
const missing = allDates.filter((t) => !answers.has(t));
const retries = groupsOf(missing);
if (retries.length) {
  console.log(`${missing.length} date text${missing.length === 1 ? "" : "s"} got no answer in the first round; asking again in ${retries.length} batch${retries.length === 1 ? "" : "es"} of up to ${RETRY_BATCH}`);
  await round("dates-retry", "dates retry", retries, answers, batches.length + retries.length + 1);
  const still = allDates.filter((t) => !answers.has(t)).length;
  console.log(`after the second round ${still} date text${still === 1 ? "" : "s"} still unanswered${still ? ", flagged unparsed" : ""}`);
}

const digitsOf = (s: string) => s.replace(/\D/g, "");
type Reading = { day: string; format: string; reads_as?: string };
const check = (text: string, a: any): { given: { day: string | null; format: string | null; reads_as?: string }; reading?: Reading; why?: string } => {
  const reads = typeof a.reads_as === "string" && a.reads_as.trim() && a.reads_as.trim() !== text ? a.reads_as.trim() : null;
  const given = { day: a.day ?? null, format: a.format ?? null, ...(reads ? { reads_as: reads } : {}) };
  if (a.kind !== "day") return { given, why: a.why || "not a date" };
  if (!isDay(a.day)) return { given, why: "not a calendar day" };
  if (typeof a.format !== "string") return { given, why: "no format" };
  const frozen = frozenNameIn(a.format);
  if (frozen) return { given, why: `the format copies ${JSON.stringify(frozen)} as written, so the month or weekday would not shift` };
  if (reads && digitsOf(reads) !== digitsOf(text)) return { given, why: "the reading changes the digits of the text" };
  let wrote: string;
  try { wrote = render(a.day, a.format); } catch (e) { return { given, why: (e as Error).message }; }
  if (wrote.toLowerCase() !== (reads ?? text).toLowerCase()) return { given, why: `day ${a.day} in format ${a.format} writes ${JSON.stringify(wrote)}, not ${JSON.stringify(reads ?? text)}` };
  return { given, reading: { day: a.day, format: a.format, ...(reads ? { reads_as: reads } : {}) } };
};
const failedOnce = new Map<string, string>();
for (const t of allDates) { const a = answers.get(t); if (a?.kind === "day") { const c = check(t, a); if (!c.reading) failedOnce.set(t, `day ${a.day}, format ${a.format}: ${c.why}`); } }
const fixes = groupsOf([...failedOnce.keys()]);
let fixed = 0;
if (fixes.length) {
  console.log(`${failedOnce.size} date text${failedOnce.size === 1 ? "" : "s"} got a day that failed the check; asking again with the failure in ${fixes.length} batch${fixes.length === 1 ? "" : "es"} of up to ${RETRY_BATCH}`);
  const second = new Map<string, any>();
  await round("dates-fix", "dates fix", fixes, second, batches.length + retries.length + fixes.length + 1, failedOnce);
  for (const [t, a] of second) if (failedOnce.has(t) && check(t, a).reading) { answers.set(t, a); fixed++; }
  console.log(`after asking again ${fixed} of ${failedOnce.size} pass the check`);
}
writeFileSync(join(outDir, "usage.json"), JSON.stringify(usage));

const flags: object[] = [];
const texts: Record<string, Reading & { n: number }> = {};
const unparsed: object[] = [];
const sentinels: { text: string; day: string; n: number }[] = [];
for (const [text, n] of dateTexts) {
  const a = answers.get(text);
  if (!a) { unparsed.push({ text, n, kind: "unanswered", day: null, format: null, why: "no answer from the model" }); continue; }
  if (a.kind === "placeholder") { sentinels.push({ text, day: isDay(a.day) ? a.day : "", n }); continue; }
  const c = check(text, a);
  if (c.reading) {
    texts[text] = { ...c.reading, n };
    if (a.assumed_year) flags.push({ kind: "assumed-year", text, day: a.day, n, why: "no year in the text; the model chose it from the folder's reference date" });
    continue;
  }
  unparsed.push({ text, n, kind: a.kind === "day" ? "day" : "none", ...c.given, why: failedOnce.has(text) ? `asked twice: ${c.why}` : c.why });
}
for (const u of unparsed) flags.push({ kind: "unparsed-date", ...u });
for (const s of sentinels) flags.push({ kind: "sentinel-date", ...s, why: "open-ended or placeholder date, kept as is" });

const out = occ.map((o) => {
  if (o.type !== "date") return o;
  const d = texts[o.text.trim()];
  return { ...o, day: d?.day ?? null, format: d?.format ?? null };
});
writeFileSync(join(outDir, "dates.json"), JSON.stringify({ texts, sentinels, unparsed }, null, 1));
writeFileSync(join(outDir, "flags.jsonl"), flags.map((f) => JSON.stringify(f)).join("\n") + (flags.length ? "\n" : ""));
writeFileSync(join(outDir, "occurrences.jsonl"), out.map((o) => JSON.stringify(o)).join("\n") + "\n");
console.log(`progress ${batches.length + retries.length + fixes.length + 1}/${batches.length + retries.length + fixes.length + 1}`);
console.log(`dates ${Object.keys(texts).length} parsed by the model (${Object.values(texts).filter((t) => t.reads_as).length} written in the reading's form), ${sentinels.length} placeholder, ${unparsed.length} unparsed${fixed ? `, ${fixed} proved on the second ask` : ""}; in ${usage.input} (+${usage.cached} cached) out ${usage.output} $${usage.cost.toFixed(2)}`);
