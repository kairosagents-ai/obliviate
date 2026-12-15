import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chunk, makeDoc, resolveItems } from "../lib/chunks.ts";
import { inventory } from "../lib/inventory.ts";
import { loadPage, readPages, safeName } from "../lib/ocr.ts";
import { ask, estimate, type Call } from "../lib/ask.ts";
import { load as loadPolicy, policyText as renderPolicy, valuesOf } from "../lib/policy.ts";
import { PAGE_SCHEMA, TEXT_SCHEMA, common, pageContent, pageSystem, textSystem } from "./prompts.ts";

const [mode, folder, surveyPath, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? dflt;
if (!outDir || !["count", "run"].includes(mode)) throw new Error("usage: locate.ts count|run <folder> <survey.json> <out dir> [--effort=high] [--model=anthropic:claude-haiku-5-5] [--ocr=<ocr out dir>] [--policy=<policy.json>] [--concurrency=64] [--chunk=8000]");
const pushback: Record<string, number> = {};
const pushedBack = () => Object.values(pushback).reduce((a, b) => a + b, 0);
const noteRetry = (what: string, waitMs = 0) => {
  pushback[what] = (pushback[what] ?? 0) + 1;
  const n = pushedBack();
  if (waitMs > 0) holdUntil = Math.max(holdUntil, Date.now() + Math.min(waitMs, 30_000));
  if (Date.now() - lastCut >= 2000) {
    lastCut = Date.now();
    const was = Math.floor(allowed);
    allowed = Math.max(8, allowed * 0.75);
    if (Math.floor(allowed) < was) console.log(`the API pushed back (${what}, ${n} so far): slowing from ${was} to ${Math.floor(allowed)} calls in flight`);
  }
};
const waitOf = (res: Response) => { const ms = parseFloat(res.headers.get("retry-after-ms") ?? ""), sec = parseFloat(res.headers.get("retry-after") ?? ""); return ms > 0 ? ms : sec > 0 ? sec * 1000 : 0; };
const watchedFetch = async (url: any, init?: any) => {
  let res: Response;
  try { res = await fetch(url, init); } catch (e) { noteRetry("no connection"); throw e; }
  if (res.status === 429) noteRetry("rate limit", waitOf(res));
  else if (res.status === 408 || res.status === 409 || res.status >= 500) noteRetry(`status ${res.status}`, waitOf(res));
  return res;
};
const MODEL = flag("model", "anthropic:claude-haiku-5-5");
const EFFORT = flag("effort", "high");
const CONCURRENCY = Number(flag("concurrency", "120"));
let allowed = CONCURRENCY, inFlight = 0, lastCut = 0, holdUntil = 0;
const LIMIT = Number(flag("chunk", "8000"));

const survey = JSON.parse(readFileSync(surveyPath, "utf8"));
if (mode === "run" && !survey.approved) throw new Error(`${surveyPath} is not approved: read its notes and approve it first`);
const inv = inventory(folder);
const fate = new Map<string, string>(survey.groups.map((g: any) => [g.glob, g.fate]));
const unknownGlobs = inv.inventory.filter((g) => !fate.has(g.glob)).map((g) => g.glob);
if (unknownGlobs.length) throw new Error(`survey does not cover these inventory groups (folder changed since survey?): ${unknownGlobs.join(", ")}`);
const transform = inv.files.filter((f) => fate.get(inv.pattern(f)) === "transform");
const scanFiles = transform.filter((f) => inv.container(f) === "scan");
const binaryFiles = transform.filter((f) => inv.container(f) === "binary");
const textFiles = transform.filter((f) => !scanFiles.includes(f) && !binaryFiles.includes(f));
mkdirSync(outDir, { recursive: true });

const docs = textFiles.map((file, id) => makeDoc(id, file, readFileSync(join(folder, file), "utf8")));
const chunks = chunk(docs, LIMIT);

const policyFile = flag("policy", "");
const policyText = renderPolicy(policyFile ? loadPolicy(policyFile).values : valuesOf(survey.policy));
const COMMON = common(policyText, survey.notes);
const TEXT_SYSTEM = textSystem(COMMON);
const PAGE_SYSTEM = pageSystem(COMMON);

const ocrDir = flag("ocr", join(outDir, "..", "ocr"));
const pages: { file: string; n: number; png: string; page: any }[] = [];
if (scanFiles.length) {
  const idx = readPages(ocrDir);
  const missing = scanFiles.filter((f) => !idx.pages.some((pg) => pg.file === f));
  if (missing.length) throw new Error(`OCR output does not cover ${missing.length} scan files (folder or survey changed since ocr ran?): ${missing.slice(0, 5).join(", ")}`);
  for (const pg of idx.pages) if (scanFiles.includes(pg.file)) pages.push({ file: pg.file, n: pg.page, png: join(ocrDir, "pages", pg.png), page: loadPage(ocrDir, pg) });
}
const textRequest = (c: { text: string }): Call => ({ model: MODEL, maxTokens: 32000, thinking: true, effort: EFFORT, schema: TEXT_SCHEMA, system: TEXT_SYSTEM, messages: [{ role: "user", content: c.text }] });
const pageRequest = (pg: { png: string; page: any }): Call => ({ model: MODEL, maxTokens: 32000, thinking: false, effort: "high", schema: PAGE_SCHEMA, system: PAGE_SYSTEM, messages: [{ role: "user", content: pageContent(pg) }] });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pool = async <T,>(items: T[], work: (item: T) => Promise<void>) => {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (next < items.length) {
      while (inFlight >= Math.floor(allowed) || Date.now() < holdUntil) await sleep(100);
      if (next >= items.length) break;
      const item = items[next++];
      inFlight++;
      try { await work(item); } finally { inFlight--; const was = allowed; allowed = Math.min(CONCURRENCY, allowed + 0.1); if (was < CONCURRENCY && allowed >= CONCURRENCY) console.log(`back to ${CONCURRENCY} calls in flight`); }
    }
  }));
};
const started = Date.now();
const elapsed = () => `${Math.round((Date.now() - started) / 1000)}s`;
console.log(`transform files ${transform.length}: ${textFiles.length} text in ${chunks.length} chunks of ≤${LIMIT} chars, ${scanFiles.length} scans in ${pages.length} pages${binaryFiles.length ? `, ${binaryFiles.length} binary files skipped` : ""}; model ${MODEL}, text at ${EFFORT}, ${CONCURRENCY} in flight`);
if (mode === "count") {
  let textTokens = 0, pageTokens = 0;
  let total = 0;
  for (const c of chunks) { const e = await estimate(textRequest(c)); textTokens += e.tokens; total += e.cost; }
  for (const pg of pages) { const e = await estimate(pageRequest(pg)); pageTokens += e.tokens; total += e.cost; }
  console.log(`input tokens ${textTokens + pageTokens} (text ${textTokens}, pages ${pageTokens}), input $${total.toFixed(2)} before caching; output is per occurrence plus thinking`);
  process.exit(0);
}

const promptTag = (call: Call) => createHash("sha256").update(JSON.stringify({ ...call, messages: undefined })).digest("hex").slice(0, 8);
const callModel = async (name: string, request: Call) => {
  const itemsPath = join(outDir, `${name}.${promptTag(request)}.items.json`), usagePath = join(outDir, `${name}.${promptTag(request)}.usage.json`);
  const cached = existsSync(itemsPath);
  if (!cached) {
    const t0 = Date.now();
    let answer: Awaited<ReturnType<typeof ask>>;
    try { answer = await ask(request, { fetch: watchedFetch }); } catch (e) { throw new Error(`${name}: ${(e as Error).message}`, { cause: e }); }
    const u = answer.usage, seconds = Math.round((Date.now() - t0) / 1000);
    writeFileSync(itemsPath, JSON.stringify(answer.data));
    writeFileSync(usagePath, JSON.stringify({ ...u, seconds }));
    console.log(`${name}: in ${u.input}+${u.cache_read} cached out ${u.output} ${seconds}s $${u.cost.toFixed(2)}`);
  }
  return { items: JSON.parse(readFileSync(itemsPath, "utf8")).items as any[], usage: { ...JSON.parse(readFileSync(usagePath, "utf8")), replayed: cached } };
};
const resolveText = (items: any[]) => {
  const ok: object[] = [], bad: any[] = [];
  const placed = resolveItems(docs, items);
  items.forEach((it, i) => {
    const nth = it.nth || 1;
    const { doc: d, line, at } = placed[i];
    const rec = { kind: "text", file: d?.file ?? null, line, at, text: it.text, nth, type: it.type, part: it.part === "none" ? null : it.part };
    (at < 0 ? bad : ok).push(at < 0 ? { ...rec, raw: it } : rec);
  });
  return { ok, bad };
};

const occurrences: object[] = [], unresolved: object[] = [];
let usage = { model: MODEL, input: 0, cached: 0, output: 0, cost: 0, replayed: 0 };
const add = (u: { input: number; cache_read?: number; cache_write?: number; output: number; cost: number; replayed?: boolean }) => { if (u.replayed) { usage.replayed += u.cost; return; } usage = { ...usage, input: usage.input + u.input, cached: usage.cached + (u.cache_read ?? 0) + (u.cache_write ?? 0), output: usage.output + u.output, cost: usage.cost + u.cost }; };
const total = chunks.length + pages.length;
let done = 0;
console.log(`progress 0/${total}`);
const splitChunk = (c: { name: string; text: string }) => {
  const lines = c.text.split("\n").filter((l) => l.length), headers = new Map<string, string>();
  for (const l of lines) { const m = /^===== DOC (\d+) /.exec(l); if (m) headers.set(m[1], l); }
  const body = lines.filter((l) => !l.startsWith("===== DOC "));
  if (body.length < 2) return [];
  const half = Math.ceil(body.length / 2);
  return [body.slice(0, half), body.slice(half)].map((part, i) => { const out: string[] = []; let doc = ""; for (const l of part) { const d = l.split(":")[0]; if (d !== doc) { doc = d; if (headers.has(d)) out.push(headers.get(d)!); } out.push(l); } return { name: `${c.name}${"ab"[i]}`, text: out.join("\n") + "\n" }; });
};
const locateChunk = async (c: { name: string; text: string }): Promise<void> => {
  let first: Awaited<ReturnType<typeof callModel>>;
  try { first = await callModel(c.name, textRequest(c)); }
  catch (e) {
    const halves = /max_tokens/.test(String(e)) ? splitChunk(c) : [];
    if (!halves.length) throw e;
    console.log(`${c.name}: the answer hit the output limit, splitting into ${halves.map((h) => h.name).join(" and ")}`);
    for (const h of halves) await locateChunk(h);
    return;
  }
  add(first.usage);
  let { ok, bad } = resolveText(first.items);
  if (bad.length && !existsSync(join(outDir, `${c.name}-retry.${promptTag(textRequest(c))}.items.json`))) console.log(`${c.name}: ${bad.length} addresses did not resolve, asking once more`);
  if (bad.length) {
    const retry = await callModel(`${c.name}-retry`, { ...textRequest(c), messages: [...textRequest(c).messages, { role: "assistant", content: JSON.stringify({ items: first.items }) }, { role: "user", content: `These items did not resolve: the line label or the exact text does not match the labeled lines: ${JSON.stringify(bad.map((b) => b.raw))}. Return the complete list again with every label copied exactly from before the | and every text copied exactly as written.` }] });
    add(retry.usage);
    const again = resolveText(retry.items);
    if (again.bad.length <= bad.length) ({ ok, bad } = again);
  }
  occurrences.push(...ok); unresolved.push(...bad);
};
mkdirSync(join(outDir, "pages"), { recursive: true });
const pageOccurrences: object[] = [];
const locatePage = async (pg: (typeof pages)[number]): Promise<void> => {
  const name = `pages/${safeName(pg.file)}-p${pg.n}`;
  let answer: Awaited<ReturnType<typeof callModel>>;
  try { answer = await callModel(name, pageRequest(pg)); }
  catch (e) {
    if (!/max_tokens/.test(String(e))) throw e;
    console.log(`${name}: the answer overflowed the output cap, asking once more`);
    try { answer = await callModel(`${name}-again`, pageRequest(pg)); }
    catch (e2) {
      if (!/max_tokens/.test(String(e2))) throw e2;
      console.log(`${name}: overflowed again; page left unresolved`);
      unresolved.push({ kind: "page", file: pg.file, page: pg.n, boxes: [], refs: [], text: "", type: "page", part: null, raw: { why: "the page answer overflowed the output cap twice" } });
      console.log(`progress ${++done}/${total}`);
      return;
    }
  }
  add(answer.usage);
  const words = pg.page.lines.map((l: any) => l.words);
  const place = (items: any[]) => {
    const placed: any[] = [], unplaced: any[] = [];
    for (const it of items) {
      const boxes: number[][] = [];
      const byLine = new Map<number, any[]>();
      for (const r of it.refs ?? []) { const m = /^L(\d+)[.:](\d+)$/.exec(String(r).trim()); if (m && words[+m[1]]?.[+m[2]]) byLine.set(+m[1], [...(byLine.get(+m[1]) ?? []), words[+m[1]][+m[2]]]); }
      for (const hits of byLine.values()) {
        const x = Math.min(...hits.map((w) => w.box[0])), y = Math.min(...hits.map((w) => w.box[1]));
        boxes.push([x, y, Math.max(...hits.map((w) => w.box[0] + w.box[2])) - x, Math.max(...hits.map((w) => w.box[1] + w.box[3])) - y]);
      }
      if (it.region?.length === 4) boxes.push([it.region[0] * pg.page.width, it.region[1] * pg.page.height, it.region[2] * pg.page.width, it.region[3] * pg.page.height]);
      const rec = { kind: "page", file: pg.file, page: pg.n, boxes: boxes.map((b) => b.map(Math.round)), refs: it.refs ?? [], text: it.text, type: it.type, part: it.part === "none" ? null : it.part };
      (boxes.length ? placed : unplaced).push(boxes.length ? rec : { ...rec, raw: it });
    }
    return { placed, unplaced };
  };
  const result = place(answer.items);
  pageOccurrences.push(...result.placed);
  unresolved.push(...result.unplaced);
  console.log(`progress ${++done}/${total}`);
};
await pool<() => Promise<void>>([...chunks.map((c) => async () => { await locateChunk(c); console.log(`progress ${++done}/${total}`); }), ...pages.map((pg) => () => locatePage(pg))], (job) => job());
for (const o of pageOccurrences) occurrences.push(o);
writeFileSync(join(outDir, "unresolved.jsonl"), unresolved.map((o) => JSON.stringify(o)).join("\n") + "\n");
const pageKey = (o: any) => `${o.file} p${o.page}`;
const placedOn = new Set((occurrences as any[]).filter((o) => o.kind === "page").map(pageKey));
const unplacedPages = new Set((unresolved as any[]).filter((o) => o.kind === "page").map(pageKey));
if (unresolved.length) console.log(`${unresolved.length} located item${unresolved.length === 1 ? "" : "s"} could not be placed, on ${unplacedPages.size} page${unplacedPages.size === 1 ? "" : "s"}; see unresolved.jsonl`);
const dark = [...unplacedPages].filter((k) => !placedOn.has(k));
if (dark.length) console.log(`WARNING ${dark.length} page${dark.length === 1 ? " has" : "s have"} located values and not one of them could be placed, so the page ships readable: ${dark.join(", ")}`);
writeFileSync(join(outDir, "flags.jsonl"), dark.map((k) => JSON.stringify({ kind: "unplaced-page", page: k, why: "the reader located values here but none could be placed; the page is untouched" })).join("\n") + (dark.length ? "\n" : ""));
writeFileSync(join(outDir, "occurrences.jsonl"), occurrences.map((o) => JSON.stringify(o)).join("\n") + "\n");
const byType: Record<string, number> = {};
for (const o of occurrences as any[]) byType[o.type] = (byType[o.type] ?? 0) + 1;
writeFileSync(join(outDir, "usage.json"), JSON.stringify(usage));
console.log(`occurrences ${occurrences.length} ${JSON.stringify(byType)} (${(occurrences as any[]).filter((o) => o.kind === "page").length} on pages), unresolved ${unresolved.length}; in ${usage.input} (+${usage.cached} cached) out ${usage.output} $${usage.cost.toFixed(2)}${usage.replayed ? ` (+$${usage.replayed.toFixed(2)} replayed from cache, not spent)` : ""} in ${elapsed()}${pushedBack() ? `; the API pushed back ${pushedBack()} times (${Object.entries(pushback).map(([k, v]) => `${k} ×${v}`).join(", ")})` : ""}`);
