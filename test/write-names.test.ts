import assert from "node:assert/strict";
import { after, test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { inventory } from "../engine/lib/inventory.ts";

type Tag = { text: string; type: string; part?: string; format?: string };
const TAGS: Tag[] = [
  { text: "Smith", type: "name", part: "last" },
  { text: "John", type: "name", part: "first" },
  { text: "0012345", type: "id" },
  { text: "2024-03-01", type: "date", format: "YYYY-MM-DD" },
];

const node = (args: string[], env: Record<string, string> = {}) => execFileSync(process.execPath, args, { env: { ...process.env, ...env }, stdio: "pipe" }).toString();

type Opts = { policy?: Record<string, unknown>; fate?: (glob: string) => string; extra?: (inDir: string) => void };
const made: string[] = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const setUp = (files: Record<string, string>, tags: Tag[], opts: Opts = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "obliviate-names-"));
  made.push(dir);
  const IN = join(dir, "in");
  for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(IN, f)), { recursive: true }); writeFileSync(join(IN, f), body); }
  opts.extra?.(IN);
  const occ: object[] = [];
  for (const f of Object.keys(files)) files[f].split("\n").forEach((line, n) => {
    for (const t of tags) for (let at = line.indexOf(t.text); at >= 0; at = line.indexOf(t.text, at + 1)) {
      occ.push({ kind: "text", file: f, line: n, at, text: t.text, type: t.type, part: t.part ?? null, ...(t.format ? { day: t.text, format: t.format } : {}) });
    }
  });
  mkdirSync(join(dir, "resolve"));
  writeFileSync(join(dir, "resolve", "occurrences.jsonl"), occ.map((o) => JSON.stringify(o)).join("\n") + "\n");
  const texts = Object.fromEntries(tags.filter((t) => t.format).map((t) => [t.text, { day: t.text, format: t.format, n: 1 }]));
  writeFileSync(join(dir, "resolve", "dates.json"), JSON.stringify({ texts, sentinels: [], unparsed: [] }));
  writeSurvey(dir, opts);
  node(["engine/map/map.ts", "run", join(dir, "survey.json"), join(dir, "resolve"), join(dir, "map"), "--world=test"], { OBLIVIATE_SECRET: "names-test-secret" });
  return dir;
};
const writeSurvey = (dir: string, opts: Opts = {}) => {
  const inv = inventory(join(dir, "in"));
  writeFileSync(join(dir, "survey.json"), JSON.stringify({ groups: inv.inventory.map((g) => ({ glob: g.glob, fate: opts.fate?.(g.glob) ?? "transform", phi_expected: true })), policy: { source: "default", values: opts.policy ?? {} } }));
};
const listOut = (dir: string) => readdirSync(join(dir, "write", "out"), { recursive: true, withFileTypes: true }).map((d) => join(d.parentPath, d.name)).filter((f) => statSync(f).isFile()).map((f) => relative(join(dir, "write", "out"), f)).sort();
const write = (dir: string) => node(["engine/write/write.ts", join(dir, "in"), join(dir, "survey.json"), join(dir, "map"), join(dir, "ocr"), join(dir, "write"), `--python=${process.execPath}`]);
const entries = (dir: string) => execFileSync("unzip", ["-Z1", join(dir, "write", "out.zip")]).toString().trim().split("\n").filter((e) => !e.endsWith("/"));
const unzipped = (dir: string, entry: string) => execFileSync("unzip", ["-p", join(dir, "write", "out.zip"), entry]);
const fakeOf = (dir: string, text: string) => JSON.parse(readFileSync(join(dir, "map", "map.json"), "utf8")).values.find((v: any) => v.text === text).fake as string;

const NOTE = "Smith_John/2024-03-01 visit Smith.txt";
const FILES = {
  [NOTE]: "Pt John Smith seen 2024-03-01, MRN 0012345.\nLabs: Smith_John/labs/0012345 Smith.csv\nThis note: Smith_John/2024-03-01 visit Smith.txt\nOld chart: Smith_John/Smith_John/John.txt\n",
  "Smith_John/labs/0012345 Smith.csv": "name,mrn\nJohn Smith,0012345\n",
  "Smith_John/Smith_John/John.txt": "nested, John Smith\n",
  "readme.txt": "no names here\n",
};

test("the zip carries fake names at every level; write/out keeps the real ones", () => {
  const dir = setUp({ ...FILES }, TAGS);
  const log = write(dir);
  const list = entries(dir);
  assert.equal(list.length, 5);
  for (const e of list) for (const t of TAGS) assert.ok(!e.toLowerCase().includes(t.text.toLowerCase()), `${e} still holds ${t.text}`);
  const L = fakeOf(dir, "Smith"), F = fakeOf(dir, "John"), M = fakeOf(dir, "0012345");
  const day = JSON.parse(readFileSync(join(dir, "map", "map.json"), "utf8")).dates[0].new;
  assert.deepEqual([...list].sort(), [
    `out/${L}_${F}/${day} visit ${L}.txt`,
    `out/${L}_${F}/${L}_${F}/${F}.txt`,
    `out/${L}_${F}/labs/${M} ${L}.csv`,
    "out/OBLIVIATE-SUMMARY.md",
    "out/readme.txt",
  ].sort());
  for (const f of Object.keys(FILES)) assert.ok(existsSync(join(dir, "write", "out", f)), `write/out lost ${f}`);
  assert.match(log, /3 of 5 file paths rewritten in the zip/);
});

test("references in the faked content point at files in the zip", () => {
  const dir = setUp({ ...FILES }, TAGS);
  write(dir);
  const list = new Set(entries(dir));
  const note = readFileSync(join(dir, "write", "out", NOTE), "utf8");
  const refs = [...note.matchAll(/^(?:Labs|This note|Old chart): (.+)$/gm)].map((m) => m[1]);
  assert.equal(refs.length, 3);
  for (const r of refs) assert.ok(list.has(`out/${r}`), `${r} is not in the zip`);
});

test("each zip entry holds the bytes of its write/out file", () => {
  const dir = setUp({ ...FILES }, TAGS);
  write(dir);
  const L = fakeOf(dir, "Smith"), F = fakeOf(dir, "John");
  assert.deepEqual(unzipped(dir, `out/${L}_${F}/${L}_${F}/${F}.txt`), readFileSync(join(dir, "write", "out", "Smith_John/Smith_John/John.txt")));
  assert.deepEqual(unzipped(dir, "out/readme.txt"), readFileSync(join(dir, "write", "out", "readme.txt")));
  assert.ok(!existsSync(join(dir, "write", "zip")), "the staging folder was left behind");
});

test("a renamed folder that lands on an existing name gets -2, and its files follow", () => {
  const dir = setUp({ ...FILES }, TAGS);
  const L = fakeOf(dir, "Smith"), F = fakeOf(dir, "John");
  mkdirSync(join(dir, "in", `${L}_${F}`));
  writeFileSync(join(dir, "in", `${L}_${F}`, "other.txt"), "nothing to see\n");
  writeSurvey(dir);
  const log = write(dir);
  const list = entries(dir);
  assert.ok(list.includes(`out/${L}_${F}/other.txt`));
  assert.ok(list.includes(`out/${L}_${F}-2/labs/${fakeOf(dir, "0012345")} ${L}.csv`));
  assert.ok(list.includes(`out/${L}_${F}-2/${L}_${F}/${F}.txt`));
  assert.equal(list.length, 6);
  assert.match(log, new RegExp(`1 name numbered to stay apart, such as ${L}_${F}-2`));
});

test("write's other outputs do not mention the rename", () => {
  const dir = setUp({ ...FILES }, TAGS);
  write(dir);
  assert.equal(readFileSync(join(dir, "write", "flags.jsonl"), "utf8"), "");
  const logLines = readFileSync(join(dir, "write", "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(logLines.every((l) => l.kind === "text"));
  assert.ok(logLines.every((l) => l.file in FILES), "log.jsonl names a path that is not the input's");
  const summary = JSON.parse(readFileSync(join(dir, "write", "summary.json"), "utf8"));
  assert.deepEqual(Object.keys(summary.counts), ["copied", "rewritten", "painted", "binary", "changes", "textChanges", "pageChanges", "boxes"]);
  assert.deepEqual(summary.files.map((f: any) => f.file).sort(), Object.keys(FILES).sort());
  assert.deepEqual(listOut(dir), [...Object.keys(FILES), "OBLIVIATE-SUMMARY.md"].sort());
});

test("nothing located: the zip has the input's own paths", () => {
  const dir = setUp({ ...FILES }, []);
  write(dir);
  assert.deepEqual(entries(dir).sort(), [...Object.keys(FILES), "OBLIVIATE-SUMMARY.md"].map((f) => `out/${f}`).sort());
});

test("month precision: a date fake's slash becomes a dash, and no path gains a level", () => {
  const dir = setUp({ ...FILES }, TAGS, { policy: { "dates.precision": "month" } });
  write(dir);
  const fake = JSON.parse(readFileSync(join(dir, "map", "map.json"), "utf8")).dates[0].new as string;
  assert.match(fake, /^\d\d\/\d{4}$/);
  const list = entries(dir);
  assert.equal(list.length, 5);
  assert.deepEqual(list.map((e) => e.split("/").length).sort(), ["out/" + NOTE, "out/Smith_John/labs/x", "out/Smith_John/Smith_John/John.txt", "out/OBLIVIATE-SUMMARY.md", "out/readme.txt"].map((e) => e.split("/").length).sort());
  assert.ok(list.some((e) => e.endsWith(`${fake.replace("/", "-")} visit ${fakeOf(dir, "Smith")}.txt`)));
});

test("copied files, a symlink and a left-out binary come out as before", () => {
  const dir = setUp({ ...FILES }, TAGS, {
    fate: (glob) => (glob.startsWith("kept") ? "copy" : "transform"),
    extra: (IN) => {
      mkdirSync(join(IN, "kept"));
      writeFileSync(join(IN, "kept", "Smith form.bin"), Buffer.from([0, 1, 2, 3, 255]));
      symlinkSync("Smith form.bin", join(IN, "kept", "Smith link.bin"));
      writeFileSync(join(IN, "photo.bin"), Buffer.from([0, 9, 9, 0]));
    },
  });
  write(dir);
  const L = fakeOf(dir, "Smith"), list = entries(dir);
  assert.ok(list.includes(`out/kept/${L} form.bin`));
  assert.ok(list.includes(`out/kept/${L} link.bin`));
  assert.ok(!list.some((e) => e.includes("photo.bin")));
  assert.deepEqual(unzipped(dir, `out/kept/${L} link.bin`), Buffer.from([0, 1, 2, 3, 255]));
  const flags = readFileSync(join(dir, "write", "flags.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(flags.map((f) => [f.kind, f.file]), [["not-written", "photo.bin"]]);
});

test("the summary sheet keeps its name even when Summary is a faked value", () => {
  const dir = setUp({ ...FILES, "Summary notes.txt": "Summary of care\n" }, [...TAGS, { text: "Summary", type: "name", part: "last" }]);
  write(dir);
  const list = entries(dir);
  assert.ok(list.includes("out/OBLIVIATE-SUMMARY.md"));
  assert.ok(list.includes(`out/${fakeOf(dir, "Summary")} notes.txt`));
});
