import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { basename, join } from "node:path";
import { chunk, makeDoc, resolveLabel, type Doc } from "../lib/chunks.ts";
import { inventory } from "../lib/inventory.ts";
import type { OcrDoc } from "../lib/ocr.ts";
import { load as loadPolicy, policyText as renderPolicy, valuesOf } from "../lib/policy.ts";
import { ask, estimate, type Call, type Part } from "../lib/ask.ts";

const [mode, folder, surveyPath, mapDir, writeDir, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
if (!outDir || !["count", "run"].includes(mode)) throw new Error("usage: verify.ts count|run <folder> <survey.json> <map dir> <write dir> <out dir> [--model=anthropic:claude-sonnet-5-5] [--judge-model=anthropic:claude-opus-5-5] [--effort=high] [--sample=1] [--seed=1] [--concurrency=16] [--workers=<n, default cpus/4>] [--policy=<policy.json>]");
const MODEL = flag("model", "anthropic:claude-sonnet-5-5");
const JUDGE = flag("judge-model", "anthropic:claude-opus-5-5");
const EFFORT = flag("effort", "high");
const SAMPLE = Number(flag("sample", "1"));
const SEED = flag("seed", "1");
const CONCURRENCY = Number(flag("concurrency", "16"));
const PY = flag("python", process.env.OCR_PY ?? ".venv/bin/python");
if (!existsSync(PY)) throw new Error(`no python at ${PY}: create the venv (see engine/ocr-py/README.md) or pass --python=`);
const LIMIT = 8000;

const survey = JSON.parse(readFileSync(surveyPath, "utf8"));
const policyFile = flag("policy", "");
const policyLine = renderPolicy(policyFile ? loadPolicy(policyFile).values : valuesOf(survey.policy));
const map = JSON.parse(readFileSync(join(mapDir, "map.json"), "utf8")) as { offset_days: number; values: { type: string; part: string | null; text: string; fake: string; n: number }[]; dates: { text: string; day: string; new: string; n: number }[] };
const jsonl = <T,>(f: string): T[] => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const logPath = join(writeDir, "log.jsonl");
if (!existsSync(logPath)) throw new Error(`no ${logPath}: run write first`);
const log = jsonl<any>(logPath);
const out = join(writeDir, "out");
const inv = inventory(folder);
const fate = new Map<string, string>(survey.groups.map((g: any) => [g.glob, g.fate]));
const textFiles = inv.files.filter((f) => fate.get(inv.pattern(f)) === "transform" && !["scan", "binary"].includes(inv.container(f)));
const copyFiles = inv.files.filter((f) => fate.get(inv.pattern(f)) !== "transform");
mkdirSync(outDir, { recursive: true });

type Finding = { check: string; by: "code" | "adversary" | "diff" | "sample"; file: string; line?: number; at?: number; page?: number; boxes?: number[][]; text?: string; kind?: string; why: string };
const findings: Finding[] = [];
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const fakes = new Set<string>([...map.values.map((v) => norm(v.fake)), ...map.dates.map((d) => norm(d.new))]);
const reals = [...map.values.map((v) => ({ text: v.text, type: v.type })), ...map.dates.map((d) => ({ text: d.text, type: "date" }))];

const afterDocs: Doc[] = textFiles.map((file, id) => makeDoc(id, file, readFileSync(join(out, file), "utf8")));
const beforeText = new Map(textFiles.map((f) => [f, readFileSync(join(folder, f), "utf8")]));

const roundtrip = () => {
  let ok = 0;
  for (const file of textFiles) {
    const lines = readFileSync(join(out, file), "utf8").split("\n");
    const byLine = new Map<number, any[]>();
    for (const e of log) if (e.kind === "text" && e.file === file) byLine.set(e.line, [...(byLine.get(e.line) ?? []), e]);
    for (const [n, es] of byLine) {
      let delta = 0;
      const positions = es.sort((a, b) => a.at - b.at).map((e) => { const p = { at: e.at + delta, e }; delta += e.new.length - e.old.length; return p; });
      let line = lines[n];
      for (const { at, e } of positions.reverse()) {
        if (line.slice(at, at + e.new.length) !== e.new) { findings.push({ check: "roundtrip", by: "code", file, line: n, at, why: "the output does not contain the logged replacement at its position" }); continue; }
        line = line.slice(0, at) + e.old + line.slice(at + e.new.length);
      }
      lines[n] = line;
    }
    if (Buffer.from(lines.join("\n")).equals(readFileSync(join(folder, file)))) ok++;
    else { const orig = beforeText.get(file)!.split("\n"); const first = lines.findIndex((l, i) => l !== orig[i]); findings.push({ check: "roundtrip", by: "code", file, line: first < 0 ? undefined : first, why: "replaying the log does not restore the original file" }); }
  }
  return { files: textFiles.length, ok };
};
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const searchable = reals.filter((r) => r.text.trim().length >= (/^\d+$/.test(r.text.trim()) ? 5 : 4));
const bounded = (t: string) => (/^[A-Za-z][A-Za-z .'-]*$/.test(t) ? `\\b${escapeRe(t)}\\b` : /[\/.-]/.test(t) ? `(?<![0-9A-Za-z\\/.-])${escapeRe(t)}(?![0-9A-Za-z\\/.-])` : `(?<![0-9A-Za-z])${escapeRe(t)}(?![0-9A-Za-z])`);
const patterns = searchable.map((r) => ({ ...r, re: new RegExp(bounded(r.text), /^[A-Za-z]/.test(r.text) && r.type !== "id" ? "g" : "gi") }));
const leakText = () => {
  let hits = 0;
  for (const d of afterDocs) d.lines.forEach((line, n) => { for (const p of patterns) for (const m of line.matchAll(p.re)) { hits++; findings.push({ check: "leak", by: "code", file: d.file, line: n, at: m.index, text: m[0], kind: p.type, why: `real ${p.type} still present` }); } });
  return hits;
};
const outPages = existsSync(join(writeDir, "pages")) ? readdirSync(join(writeDir, "pages")).filter((f) => f.endsWith(".png")).sort() : [];
const ocrDir = join(outDir, "ocr");
const pageOcr = new Map<string, OcrDoc["pages"][number]>();
const WORKERS = Number(flag("workers", String(Math.max(1, Math.floor(cpus().length / 4)))));
const run = (cmd: string, args: string[]) => new Promise<void>((ok, fail) => { const c = spawn(cmd, args, { stdio: ["ignore", "ignore", "inherit"] }); c.on("close", (code) => (code === 0 ? ok() : fail(new Error(`${basename(cmd)} ${args[0] ?? ""} exited ${code}`)))); });
const ocrOutputPages = async () => {
  mkdirSync(ocrDir, { recursive: true });
  const todo = outPages.filter((png) => !existsSync(join(ocrDir, `${png}.json`)));
  const workers = Math.min(WORKERS, Math.max(1, todo.length));
  if (todo.length) console.log(`re-reading ${todo.length} repainted pages, ${workers} worker${workers === 1 ? "" : "s"}`);
  const groups = Array.from({ length: workers }, (_, i) => todo.filter((_, j) => j % workers === i)).filter((g) => g.length);
  await Promise.all(groups.map((g, i) => { const spec = join(ocrDir, `jobs-${i}.json`); writeFileSync(spec, JSON.stringify(g.map((png) => ({ file: join(writeDir, "pages", png), json: join(ocrDir, `${png}.json`) })))); return run(PY, ["engine/ocr-py/worker.py", "ocr-batch", spec]); }));
  for (const png of outPages) pageOcr.set(png, (JSON.parse(readFileSync(join(ocrDir, `${png}.json`), "utf8")) as OcrDoc).pages[0]);
};
const pageMeta = (png: string) => { const m = /^(.*)-p(\d+)\.png$/.exec(png)!; return { file: m[1].replace(/__/g, "/"), page: +m[2] }; };
const leakPages = () => {
  let hits = 0;
  for (const [png, page] of pageOcr) for (const l of page.lines) for (const p of patterns) if (p.re.test(l.text)) { p.re.lastIndex = 0; hits++; findings.push({ check: "leak", by: "code", ...pageMeta(png), boxes: [l.box.map(Math.round)], text: l.text, kind: p.type, why: `real ${p.type} read back from the repainted page` }); }
  return hits;
};
const accepted = new Set(jsonl<any>(join(mapDir, "flags.jsonl")).filter((f) => f.kind === "shared-fake").map((f) => norm(f.fake)));
const collisions = () => {
  const realSet = new Set(reals.map((r) => norm(r.text))), seen = new Map<string, string>();
  let n = 0;
  for (const v of map.values) {
    if (accepted.has(norm(v.fake)) || v.text.trim().length <= 2) { seen.set(norm(v.fake), norm(v.text)); continue; }
    if (realSet.has(norm(v.fake))) { n++; findings.push({ check: "collision", by: "code", file: "map", text: v.fake, kind: v.type, why: "a fake equals a real value" }); }
    const prev = seen.get(norm(v.fake)); if (prev && prev !== norm(v.text)) { n++; findings.push({ check: "collision", by: "code", file: "map", text: v.fake, kind: v.type, why: "two real values share this fake" }); }
    seen.set(norm(v.fake), norm(v.text));
  }
  return n;
};
const copies = () => {
  let ok = 0;
  for (const f of copyFiles) { if (existsSync(join(out, f)) && readFileSync(join(out, f)).equals(readFileSync(join(folder, f)))) ok++; else findings.push({ check: "copy", by: "code", file: f, why: existsSync(join(out, f)) ? "a file that must stay as is differs from the input" : "a file that must stay as is is missing from the output" }); }
  return { files: copyFiles.length, ok };
};
for (const f of jsonl<any>(join(writeDir, "flags.jsonl"))) findings.push({ check: "write", by: "code", file: f.file, line: f.line, at: f.at, page: f.page, text: f.text, kind: f.type, why: `${f.kind}: ${f.why}` });

const COMMON = `The folder was de-identified under this policy: ${policyLine}. Whatever the policy keeps (people in exempt roles, exempt kinds of organisation and, when it says so, their identifiers and contact details) is kept on purpose and is not a finding. Every date that carries a day was shifted by the same number of weeks, so a date being specific is not a finding either; only an identifier, name, place or organisation that the policy does not exempt is. The data may still contain PHI if something was missed; you are authorized to read it in order to check the de-identification. A survey of the original folder is below.\n\n<survey>\n${survey.notes}\n</survey>`;
const FAKE_LIST = `These values are the deliberate synthetic replacements and shifted dates; they are not leaks, do not report them:\n${[...new Set([...map.values.map((v) => v.fake), ...map.dates.map((d) => d.new)])].map((f) => JSON.stringify(f)).join(", ")}`;
const ADVERSARY_TEXT = `You are the adversary. Your job is to re-identify the person, the place or the practice from these labeled lines of the de-identified output. Report every identifying value that is still there that belongs to a person or to a person's record: a real-looking name or name part, identifier, phone, email, address. An organisation the policy keeps (an insurer, a payer, a clearinghouse, a benefit program, a vendor) and its own ids, phone numbers, hotlines and web addresses are not findings. Clinical content (diagnoses, treatments, benefits, amounts) is not a finding. Dates were all shifted; do not report dates. Be exhaustive on identifiers; a borderline report is cheap, a miss is not.

Every line starts with a label and a |. Return only a JSON object with "items", one per place:
{"line": <label copied exactly>, "text": <exact characters as written>, "nth": <1 for the first time that text appears on that line, 2 for the second, ...>, "kind": "name" | "id" | "contact" | "date" | "place" | "org" | "other", "why": <a few words>}

${FAKE_LIST}

${COMMON}`;
const ADVERSARY_PAGE = `You are the adversary. Your job is to re-identify the person, the place or the practice from this page of the de-identified output, given the page image and its OCR. Report every identifying value that is still there: a real-looking name or name part, identifier, phone, address, organisation, signature, handwriting that reads as a name, a date that reads as unshifted. Clinical content is not a finding. Trust the image over the OCR.

Return only a JSON object with "items", one per place:
{"refs": <OCR word references like "L12.3" for line 12 word 3, every word of the value, or an empty list>, "region": <[x, y, w, h] as fractions of the page from the top-left when no OCR word fits, else an empty list>, "text": <the value as you read it>, "kind": "name" | "id" | "contact" | "date" | "place" | "org" | "signature" | "other", "why": <a few words>}

${FAKE_LIST}

${COMMON}`;
const DIFF_SYSTEM = `You review replacements made by a de-identification run, one item at a time. Each item shows the text before and after, with the replaced span wrapped in « ». The replacement is correct when the span was an identifier (a person's name part, an id, a date, a place finer than a state, an organisation) and the new text keeps the same role. It is a problem only when the span was not an identifier (a drug, a dose, a diagnosis, a procedure or billing code, an amount, a clinical word, a column header, a segment tag or markup token, an ordinary word) or when the replacement breaks the structure or the meaning around it (a number that is no longer a number, a link between two fields that no longer holds, a tag that changed). Cosmetic differences are not problems: a fake id with other digits or letters, a different mix of case or characters, a different length, a name of another origin, as long as the role and the surrounding structure survive.

Return only a JSON object {"problems": [{"ref": <item ref>, "why": <a few words>}]}, listing only the items that are problems. An empty list means all items are fine.

${COMMON}`;
const SAMPLE_SYSTEM = `You review one whole file of a de-identification run: the original and the output. Report two things, each as an address in the OUTPUT (every output line starts with a label and a |):
1. leaks: anything in the output that still identifies the person, the place or the practice, or any real value from the original that survived;
2. damage: places where the output changed meaning beyond identity: clinical content, amounts, codes, dates that moved differently from the others, structure or markup broken, a replacement of the wrong kind.

Return only a JSON object with "items": {"line": <output label copied exactly>, "text": <exact characters as written in the output>, "nth": <1, 2, ...>, "kind": "leak" | "damage", "why": <a few words>}

${FAKE_LIST}

${COMMON}`;
const itemsSchema = (props: Record<string, unknown>, required: string[]) => ({ type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required, properties: props } } } });
const TEXT_SCHEMA = itemsSchema({ line: { type: "string" }, text: { type: "string" }, nth: { type: "integer" }, kind: { type: "string" }, why: { type: "string" } }, ["line", "text", "nth", "kind", "why"]);
const PAGE_SCHEMA = itemsSchema({ refs: { type: "array", items: { type: "string" } }, region: { type: "array", items: { type: "number" } }, text: { type: "string" }, kind: { type: "string" }, why: { type: "string" } }, ["refs", "region", "text", "kind", "why"]);
const DIFF_SCHEMA = { type: "object", additionalProperties: false, required: ["problems"], properties: { problems: { type: "array", items: { type: "object", additionalProperties: false, required: ["ref", "why"], properties: { ref: { type: "string" }, why: { type: "string" } } } } } };
const req = (model: string, effort: string, system: string, schema: object, content: string | Part[]): Call => ({ model, maxTokens: 16000, thinking: true, effort, schema, system, messages: [{ role: "user", content }] });

const chunks = chunk(afterDocs, LIMIT);
const describe = (page: any) => page.lines.map((l: any, i: number) => `L${i} ${l.words.map((w: any, j: number) => `${j}:${/[\s"]/.test(w.text) ? JSON.stringify(w.text) : w.text}`).join(" ")}`).join("\n");
const pageRequest = (png: string) => req(MODEL, EFFORT, ADVERSARY_PAGE, PAGE_SCHEMA, [
  { type: "image", png: readFileSync(join(writeDir, "pages", png)) },
  { type: "text", text: `OCR of this page, top to bottom (line id, then word index:word):\n<ocr>\n${describe(pageOcr.get(png))}\n</ocr>` },
]);

const context = (s: string, at: number, len: number, mark: boolean) => { const a = Math.max(0, at - 120), b = Math.min(s.length, at + len + 120); return (a > 0 ? "…" : "") + s.slice(a, at) + (mark ? "«" : "") + s.slice(at, at + len) + (mark ? "»" : "") + s.slice(at + len, b) + (b < s.length ? "…" : ""); };
const diffItems = log.map((e, i) => {
  if (e.kind === "text") {
    const before = beforeText.get(e.file)!.split("\n")[e.line];
    const afterLine = afterDocs.find((d) => d.file === e.file)!.lines[e.line];
    const newAt = (() => { let delta = 0; for (const x of log.filter((x) => x.kind === "text" && x.file === e.file && x.line === e.line).sort((a, b) => a.at - b.at)) { if (x === e) return e.at + delta; delta += x.new.length - x.old.length; } return e.at; })();
    return { ref: `t${i}`, e, newAt, text: `t${i} [${e.type}]\n  before: ${context(before, e.at, e.old.length, true)}\n  after:  ${context(afterLine, newAt, e.new.length, true)}` };
  }
  return { ref: `p${i}`, e, newAt: null, text: `p${i} [${e.type}, scanned page ${e.page}]\n  before: «${e.old}»\n  after:  «${e.new ?? "(black bar)"}»` };
});
const diffBatches: { name: string; items: typeof diffItems }[] = [];
for (let i = 0; i < diffItems.length; i += 60) diffBatches.push({ name: `diff${String(diffBatches.length).padStart(3, "0")}`, items: diffItems.slice(i, i + 60) });
const diffRequest = (b: (typeof diffBatches)[number]) => req(JUDGE, "medium", DIFF_SYSTEM, DIFF_SCHEMA, b.items.map((it) => it.text).join("\n\n"));

const rank = (f: string) => createHash("sha256").update(`${SEED}\u0000${f}`).digest("hex");
const sampleFiles = [...textFiles].sort((a, b) => rank(a).localeCompare(rank(b))).slice(0, Math.max(1, Math.ceil((textFiles.length * SAMPLE) / 100)));
const sampleRequest = (file: string) => { const d = afterDocs.find((x) => x.file === file)!; return req(JUDGE, "medium", SAMPLE_SYSTEM, TEXT_SCHEMA, `<original file="${file}">\n${beforeText.get(file)}\n</original>\n\n<output file="${file}">\n${d.units.map((u) => `${u.label}| ${u.text}`).join("\n")}\n</output>`); };

const pool = async <T,>(items: T[], work: (item: T) => Promise<void>) => { let next = 0; await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => { while (next < items.length) await work(items[next++]); })); };
console.log(`output: ${textFiles.length} text files in ${chunks.length} chunks, ${outPages.length} repainted pages, ${log.length} replacements in ${diffBatches.length} review batches, ${sampleFiles.length} file${sampleFiles.length === 1 ? "" : "s"} sampled whole (seed ${SEED}); adversary ${MODEL} at ${EFFORT}, judge ${JUDGE}`);
if (mode === "count") {
  await ocrOutputPages();
  let tokens = 0, cost = 0;
  const count = async (r: Call) => { const e = await estimate(r); tokens += e.tokens; cost += e.cost; };
  await pool(chunks, (c) => count(req(MODEL, EFFORT, ADVERSARY_TEXT, TEXT_SCHEMA, c.text)));
  await pool(outPages, (p) => count(pageRequest(p)));
  await pool(diffBatches, (b) => count(diffRequest(b)));
  await pool(sampleFiles, (f) => count(sampleRequest(f)));
  console.log(`input tokens ${tokens}, input $${cost.toFixed(2)} before caching; output is small (findings only)`);
  process.exit(0);
}

let usage = { models: { adversary: MODEL, judge: JUDGE }, input: 0, cached: 0, output: 0, cost: 0, replayed: 0 };
const call = async (name: string, request: Call) => {
  const tag = createHash("sha256").update(JSON.stringify(request)).digest("hex").slice(0, 8);
  const itemsPath = join(outDir, `${name}.${tag}.items.json`), usagePath = join(outDir, `${name}.${tag}.usage.json`);
  const cached = existsSync(itemsPath);
  if (!cached) {
    let answer: Awaited<ReturnType<typeof ask>>;
    try { answer = await ask(request); } catch (e) { throw new Error(`${name}: ${(e as Error).message}`, { cause: e }); }
    writeFileSync(itemsPath, JSON.stringify(answer.data));
    writeFileSync(usagePath, JSON.stringify(answer.usage));
  }
  const u = JSON.parse(readFileSync(usagePath, "utf8"));
  if (cached) usage.replayed += u.cost;
  else usage = { ...usage, input: usage.input + u.input, cached: usage.cached + u.cache_read + u.cache_write, output: usage.output + u.output, cost: usage.cost + u.cost };
  return JSON.parse(readFileSync(itemsPath, "utf8"));
};
const total = 1 + chunks.length + outPages.length + diffBatches.length + sampleFiles.length;
let done = 0;
console.log(`progress 0/${total}`);
const checks: { name: string; by: string; detail: string; findings: number }[] = [];
const count = (check: string) => findings.filter((f) => f.check === check).length;
const rt = roundtrip(); checks.push({ name: "roundtrip", by: "code", detail: `${rt.ok} of ${rt.files} text files restore byte for byte`, findings: count("roundtrip") });
await ocrOutputPages();
const lt = leakText(), lp = leakPages(); checks.push({ name: "leak", by: "code", detail: `${searchable.length} real values searched in ${textFiles.length} text files and ${outPages.length} repainted pages (${reals.length - searchable.length} values under 4 characters skipped); ${lt + lp} hits`, findings: count("leak") });
checks.push({ name: "collision", by: "code", detail: `${map.values.length} fakes checked against ${reals.length} reals`, findings: collisions() });
const cp = copies(); checks.push({ name: "copy", by: "code", detail: `${cp.ok} of ${cp.files} files that must stay as is are identical`, findings: count("copy") });
checks.push({ name: "write", by: "code", detail: "values left in place or files left out by write", findings: count("write") });
console.log(`progress ${++done}/${total}`);

await pool(chunks, async (c) => {
  const { items } = await call(`adversary-${c.name}`, req(MODEL, EFFORT, ADVERSARY_TEXT, TEXT_SCHEMA, c.text));
  const realDates = new Set(map.dates.map((d) => norm(d.text)));
  for (const it of items) {
    if (fakes.has(norm(it.text)) || it.kind === "rare-fact" || (it.kind === "date" && !realDates.has(norm(it.text)))) continue;
    const { doc, line, at } = resolveLabel(afterDocs, it.line, it.text, it.nth || 1);
    findings.push({ check: "adversary", by: "adversary", file: doc?.file ?? String(it.line), line: line ?? undefined, at: at < 0 ? undefined : at, text: it.text, kind: it.kind, why: it.why + (at < 0 ? " (address did not resolve)" : "") });
  }
  console.log(`progress ${++done}/${total}`);
});
await pool(outPages, async (png) => {
  const { items } = await call(`adversary-${png.replace(/\.png$/, "")}`, pageRequest(png));
  const page = pageOcr.get(png)!, words = page.lines.map((l) => l.words);
  for (const it of items) {
    if (fakes.has(norm(it.text)) || it.kind === "rare-fact") continue;
    const boxes: number[][] = [];
    const byLine = new Map<number, any[]>();
    for (const r of it.refs ?? []) { const m = /^L(\d+)\.(\d+)$/.exec(r); if (m && words[+m[1]]?.[+m[2]]) byLine.set(+m[1], [...(byLine.get(+m[1]) ?? []), words[+m[1]][+m[2]]]); }
    for (const hits of byLine.values()) { const x = Math.min(...hits.map((w) => w.box[0])), y = Math.min(...hits.map((w) => w.box[1])); boxes.push([x, y, Math.max(...hits.map((w) => w.box[0] + w.box[2])) - x, Math.max(...hits.map((w) => w.box[1] + w.box[3])) - y]); }
    if (it.region?.length === 4) boxes.push([it.region[0] * page.width, it.region[1] * page.height, it.region[2] * page.width, it.region[3] * page.height]);
    findings.push({ check: "adversary", by: "adversary", ...pageMeta(png), boxes: boxes.map((b) => b.map(Math.round)), text: it.text, kind: it.kind, why: it.why });
  }
  console.log(`progress ${++done}/${total}`);
});
checks.push({ name: "adversary", by: MODEL, detail: `${chunks.length} chunks and ${outPages.length} pages read as an attacker; known fakes subtracted`, findings: count("adversary") });
await pool(diffBatches, async (b) => {
  const { problems } = await call(b.name, diffRequest(b));
  for (const p of problems) {
    const it = b.items.find((x) => x.ref === p.ref);
    if (!it) continue;
    const e = it.e;
    findings.push({ check: "diff", by: "diff", file: e.file, line: e.kind === "text" ? e.line : undefined, at: it.newAt ?? undefined, page: e.page, boxes: e.boxes, text: e.new ?? e.old, kind: e.type, why: `${p.why} (was ${JSON.stringify(e.old)})` });
  }
  console.log(`progress ${++done}/${total}`);
});
checks.push({ name: "diff", by: JUDGE, detail: `${log.length} replacements reviewed before/after in ${diffBatches.length} batches`, findings: count("diff") });
await pool(sampleFiles, async (file) => {
  const { items } = await call(`sample-${basename(file)}`, sampleRequest(file));
  for (const it of items) {
    if (it.kind === "leak" && fakes.has(norm(it.text))) continue;
    const { line, at } = resolveLabel(afterDocs, it.line, it.text, it.nth || 1);
    findings.push({ check: "sample", by: "sample", file, line: line ?? undefined, at: at < 0 ? undefined : at, text: it.text, kind: it.kind, why: it.why + (at < 0 ? " (address did not resolve)" : "") });
  }
  console.log(`progress ${++done}/${total}`);
});
checks.push({ name: "sample", by: JUDGE, detail: `${sampleFiles.length} whole file${sampleFiles.length === 1 ? "" : "s"} compared original vs output (${SAMPLE}% of ${textFiles.length}, seed ${SEED})`, findings: count("sample") });

const verdict = findings.length ? "findings" : "pass";
writeFileSync(join(outDir, "findings.jsonl"), findings.map((f) => JSON.stringify(f)).join("\n") + (findings.length ? "\n" : ""));
writeFileSync(join(outDir, "checks.json"), JSON.stringify({ verdict, checks, sample: sampleFiles, seed: SEED, usage }, null, 1));
writeFileSync(join(outDir, "usage.json"), JSON.stringify(usage));
console.log(`verdict ${verdict}: ${findings.length} findings (${checks.map((c) => `${c.name} ${c.findings}`).join(", ")}); in ${usage.input} (+${usage.cached} cached) out ${usage.output} $${usage.cost.toFixed(2)}`);
