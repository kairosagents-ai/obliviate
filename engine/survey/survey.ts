import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inventory } from "../lib/inventory.ts";
import { defaults as policyDefaults, load as loadPolicy, policyText as renderPolicy, schema as policySchema } from "../lib/policy.ts";
import { ask, estimate, type Call, type Part } from "../lib/ask.ts";

const [mode, folder, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const policyPath = process.argv.find((a) => a.startsWith("--policy="))?.slice(9);
const MODEL = process.argv.find((a) => a.startsWith("--model="))?.slice(8) ?? "anthropic:claude-opus-5-5";
const PY = process.argv.find((a) => a.startsWith("--python="))?.slice(9) ?? process.env.OCR_PY ?? ".venv/bin/python";
if (mode === "policy") { console.log(JSON.stringify({ rules: policySchema(), defaults: policyDefaults() })); process.exit(0); }
if (!outDir || !["count", "run"].includes(mode)) throw new Error("usage: survey.ts count|run <folder> <out dir> [--policy=policy.json] [--model=anthropic:claude-opus-5-5] [--python=<venv python>]  |  survey.ts policy");
const CAPS = { keyFile: 12_000, sample: 2_500, samples: 40, images: 3, total: 160_000 };

const policy = loadPolicy(policyPath);
const policyText = renderPolicy(policy.values);

const inv = inventory(folder);
const { files, size, pattern, groups, inventory: groupList } = inv;
const invList = groupList;
if (!invList.length) throw new Error(`nothing to survey: ${folder} has no files (did the upload finish?)`);

const CONTEXT = /(^|\/)(readme|instructions?|prompt|notes?|overview|about|context|conventions)[^/]*\.(md|txt|toml|json|yaml|yml)$/i;
const isText = (f: string) => ["text", "table", "tree", "code"].includes(inv.container(f));
const rootTextFiles = files.filter((f) => !f.includes("/") && isText(f)).length;
const isKey = (f: string) => isText(f) && size(f) < 400_000 && (CONTEXT.test(f) || (rootTextFiles <= 10 && !f.includes("/") && size(f) < 50_000));
const read = (f: string, max: number) => {
  const t = readFileSync(join(folder, f), "utf8");
  return t.length > max ? t.slice(0, max) + `\n...[truncated, ${t.length} chars total]` : t;
};
const keyFiles = files.filter(isKey);
const samples: string[] = [];
for (const [, fs] of groups) {
  if (!isText(fs[0])) continue;
  for (const f of [fs[0], fs[Math.floor(fs.length / 2)]].filter((x, i, a) => x && a.indexOf(x) === i)) if (!keyFiles.includes(f)) samples.push(f);
}
const tableHead = (f: string) => readFileSync(join(folder, f), "utf8").split("\n").slice(0, 4).join("\n");
const scanGroups = invList.filter((g) => g.container === "scan").slice(0, CAPS.images);

let body = ["## File inventory (complete, grouped by folder pattern and type)", invList.map((g) => `${g.glob}  ${g.container}  ${g.files} files  ${Math.round(g.bytes / 1024)} KB  e.g. ${g.example}`).join("\n")].join("\n\n");
body += "\n\n## Root-level and explanatory files\n\n" + keyFiles.map((f) => `### ${f}\n${read(f, CAPS.keyFile)}`).join("\n\n");
body += "\n\n## Samples, one or two per group\n\n" + samples.slice(0, CAPS.samples).map((f) => `### ${f}\n${inv.container(f) === "table" ? tableHead(f) + "\n...[header and first rows only]" : read(f, CAPS.sample)}`).join("\n\n");
if (body.length > CAPS.total) body = body.slice(0, CAPS.total) + "\n...[survey input truncated]";

mkdirSync(outDir, { recursive: true });
const pngDir = join(outDir, "pages");
const images: { group: string; file: string; png: string }[] = [];
for (const g of scanGroups) {
  const png = join(pngDir, `${g.example.replace(/[\/\\]/g, "__")}-p1.png`);
  if (!existsSync(png)) {
    mkdirSync(pngDir, { recursive: true });
    execFileSync(PY, ["engine/ocr-py/worker.py", "render", join(folder, g.example), "1", png], { stdio: ["ignore", "ignore", "inherit"] });
  }
  if (existsSync(png)) images.push({ group: g.glob, file: g.example, png });
}

const SYSTEM = `You survey one input folder before it is de-identified. Assume nothing about its layout or domain: it may be about one person or many; it may contain things that depend on the data and must keep working afterwards (a grader, a script, a pipeline, a human workflow), a readme or notes that explain it, or raw files with no explanation at all. Whatever explanation exists is in the files you are shown; there is no other context. The data may contain PHI; you are authorized to read it in order to de-identify it.

The de-identified output must be the same folder with the same structure and formats, identifying values replaced with consistent fakes and dates shifted, and anything that depends on it must behave exactly as before. Later stages are code and fixed prompts that read your survey as data. You do not list identifiers; a later stage finds every occurrence. You describe the folder so that stage knows what is here, what depends on it, and what to leave alone.

Report four things the code needs, then write notes in markdown for people:
- subjects: whether the data is about one person or many;
- reference_date: the date the folder is written against, if one is stated, and where;
- groups: one entry per inventory group using the inventory's glob exactly as written, with its fate ("transform" if it carries data to de-identify, "keep-working" if it is code or configuration that reads the data and must still run, "copy" if it has nothing to do with the data, "unknown" if the samples don't tell) and whether identifying values are expected in it;
- notes: the main deliverable, written for the person who will approve this survey and for the prompts of later stages: several paragraphs of markdown with "## " headings, normally 300 to 800 words, never empty. Suggested headings, use what fits and add what doesn't: Summary; Subjects and how they are separated; What must keep working, with the files involved; Time, meaning dates whose meaning must survive a shift; People and roles seen, with rough counts; Organisations seen and whether they are identifying under the policy; Policy observations, meaning anything in the folder that argues against the policy in force or that it does not cover; Derived values, meaning hashes, ids repeated in another form, keys that must match across files, patterns that must still match; Risks for a find-and-replace transform, meaning names that are ordinary words, numbers that must not change, placeholders, dates in file names.
Be concrete and cite paths and fields. Say "unknown" rather than guess when the samples don't show something.

Policy in force (source: ${policy.source}): ${policyText}.`;

const SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["subjects", "reference_date", "groups", "notes"],
  properties: {
    subjects: { type: "string", enum: ["one", "many", "unknown"] },
    reference_date: { type: "object", additionalProperties: false, required: ["value", "where"], properties: { value: { type: "string" }, where: { type: "string" } } },
    groups: { type: "array", items: { type: "object", additionalProperties: false, required: ["glob", "fate", "phi_expected"], properties: {
      glob: { type: "string", enum: invList.map((g) => g.glob) },
      fate: { type: "string", enum: ["transform", "keep-working", "copy", "unknown"] },
      phi_expected: { type: "boolean" },
    } } },
    notes: { type: "string" },
  },
};

const content: Part[] = [
  ...images.map((im) => ({ type: "image" as const, png: readFileSync(im.png) })),
  { type: "text", text: (images.length ? `The ${images.length} image(s) above are the first page of: ${images.map((im) => im.file).join(", ")}.\n\n` : "") + body },
];
const request: Call = { model: MODEL, maxTokens: 32000, thinking: true, effort: "medium", schema: SCHEMA, system: SYSTEM, cache: false, messages: [{ role: "user", content }] };

console.log(`files ${files.length}, groups ${groups.size}, root and explanatory files ${keyFiles.length}, samples ${Math.min(samples.length, CAPS.samples)}, page images ${images.length}, text chars ${body.length}`);
if (mode === "count") {
  const e = await estimate(request);
  console.log(`input tokens ${e.tokens}, input $${e.cost.toFixed(2)}; output is a few thousand tokens plus thinking`);
  process.exit(0);
}

console.log("progress 0/1");
let survey: any, u = { model: MODEL, input: 0, output: 0, cost: 0 };
for (let attempt = 1; attempt <= 2; attempt++) {
  const answer = await ask(attempt === 1 ? request : { ...request, messages: [...request.messages, { role: "assistant", content: JSON.stringify(survey) }, { role: "user", content: "The notes field came back empty. Write the full notes now, several paragraphs of markdown under the suggested headings, and return the complete object again." }] });
  survey = answer.data;
  u = { model: MODEL, input: u.input + answer.usage.input + answer.usage.cache_read + answer.usage.cache_write, output: u.output + answer.usage.output, cost: u.cost + answer.usage.cost };
  if (survey.notes.trim().length >= 200) break;
  if (attempt === 2) throw new Error("survey: notes still empty after a retry");
  console.log("notes empty, asking again");
}
console.log("progress 1/1");
writeFileSync(join(outDir, "survey.json"), JSON.stringify({ folder, approved: false, policy, inventory: invList, ...survey, usage: u }, null, 1));
console.log(`subjects ${survey.subjects}; reference date ${survey.reference_date.value ? "found" : "none"}; groups ${survey.groups.length}; notes ${survey.notes.length} chars, headings: ${(survey.notes.match(/^#+ .*/gm) ?? []).map((h: string) => h.replace(/^#+ /, "")).join(" | ")}`);
console.log(`policy source ${policy.source}`);
console.log(`in ${u.input} out ${u.output} $${u.cost.toFixed(2)}; written ${join(outDir, "survey.json")} (approved: false)`);
