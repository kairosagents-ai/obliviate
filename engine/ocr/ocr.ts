import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { Agent } from "node:https";
import { cpus, networkInterfaces } from "node:os";
import { basename, dirname, join } from "node:path";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { inventory } from "../lib/inventory.ts";
import { pngName, safeName, type OcrDoc, type PageEntry, type PagesIndex } from "../lib/ocr.ts";

const [folder, surveyPath, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const flag = (name: string, dflt: string) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : dflt; };
const setting = (name: string, env: string, dflt: string) => flag(name, process.env[env] ?? dflt);
const runnerName = setting("runner", "OCR_RUNNER", "local");
const PY = setting("python", "OCR_PY", ".venv/bin/python");
const LAMBDA = setting("lambda", "OCR_LAMBDA", "");
const BLOCK = Number(setting("block-pages", "OCR_BLOCK_PAGES", "10"));
const CONCURRENCY = Number(setting("concurrency", "OCR_CONCURRENCY", runnerName === "lambda" ? "100" : String(Math.max(1, Math.floor(cpus().length / 4)))));
const SERVE_HOST = setting("serve-host", "OCR_SERVE_HOST", "");
const PORTS = [5300, 5399];
const emulator = /^https?:\/\//.test(LAMBDA);
if (!outDir) throw new Error("usage: ocr.ts <folder> <survey.json> <out dir> [--runner=local|lambda] [--python=<venv python>] [--lambda=<function name, or the emulator's http://host:port>] [--block-pages=<n, default 10>] [--concurrency=<n, default cpus/4 local, 100 lambda>] [--serve-host=<address the Lambda reaches this host at>]   each flag falls back to OCR_RUNNER, OCR_PY, OCR_LAMBDA, OCR_BLOCK_PAGES, OCR_CONCURRENCY, OCR_SERVE_HOST");
if (runnerName !== "local" && runnerName !== "lambda") throw new Error(`runner ${runnerName} is not one of local, lambda`);
if (runnerName === "lambda" && !LAMBDA) throw new Error("--runner=lambda needs --lambda=<function name> or OCR_LAMBDA");
if (!existsSync(PY)) throw new Error(`no python at ${PY}: create the venv (see engine/ocr-py/README.md) or pass --python=`);
if (!(Number.isInteger(BLOCK) && BLOCK >= 1)) throw new Error(`--block-pages must be a whole number of pages, got ${flag("block-pages", process.env.OCR_BLOCK_PAGES ?? "")}`);
if (!(Number.isInteger(CONCURRENCY) && CONCURRENCY >= 1)) throw new Error(`--concurrency must be a positive whole number, got ${flag("concurrency", process.env.OCR_CONCURRENCY ?? "")}`);
if (runnerName === "lambda" && !emulator && !process.env.AWS_REGION) throw new Error("--runner=lambda needs AWS_REGION in the environment");

const survey = JSON.parse(readFileSync(surveyPath, "utf8"));
const inv = inventory(folder);
const fate = new Map<string, string>(survey.groups.map((g: any) => [g.glob, g.fate]));
const scans = inv.files.filter((f) => fate.get(inv.pattern(f)) === "transform" && inv.container(f) === "scan");
const jsonOf = (f: string) => join(outDir, `${safeName(f)}.json`);
const todo = scans.filter((f) => !existsSync(jsonOf(f)));
const tmp = join(outDir, "tmp");
mkdirSync(join(outDir, "pages"), { recursive: true });
mkdirSync(tmp, { recursive: true });

const counts = new Map<string, number>();
if (todo.length) {
  const list = join(tmp, "files.json");
  writeFileSync(list, JSON.stringify(todo.map((f) => join(folder, f))));
  const n = JSON.parse(execFileSync(PY, ["engine/ocr-py/worker.py", "pages", list], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 26 })) as Record<string, number>;
  for (const f of todo) counts.set(f, n[join(folder, f)]);
}
type Block = { file: string; from: number; to: number };
const blockJson = (b: Block) => join(tmp, safeName(b.file), `${b.from}-${b.to}.json`);
const blocks: Block[] = todo.flatMap((f) => {
  const n = counts.get(f)!;
  return Array.from({ length: Math.ceil(n / BLOCK) }, (_, i) => ({ file: f, from: i * BLOCK + 1, to: Math.min(n, (i + 1) * BLOCK) }));
});
const haveBlock = (b: Block) => b.to > 0 && existsSync(blockJson(b)) && Array.from({ length: b.to - b.from + 1 }, (_, i) => existsSync(join(outDir, "pages", pngName(b.file, b.from + i)))).every(Boolean);
const pending = blocks.filter((b) => !haveBlock(b));
console.log(`scan files to OCR: ${scans.length} (runner ${runnerName}, ${todo.length} to do, ${pending.length} blocks of up to ${BLOCK} pages, ${CONCURRENCY} in flight)`);

const run = (cmd: string, args: string[]) => new Promise<void>((ok, fail) => {
  const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "inherit"] });
  child.on("close", (code) => (code === 0 ? ok() : fail(new Error(`${basename(cmd)} ${args[0] ?? ""} exited ${code}`))));
});
type Runner = { start?: () => Promise<void>; run: (b: Block) => Promise<void>; close: () => void };

const rapidRunner = (n: number): Runner => {
  type Proc = { child: ChildProcess; pending: ((msg: any) => void) | null };
  const procs: Proc[] = [], idle: Proc[] = [];
  const spawnOne = () => new Promise<Proc>((ok, fail) => {
    const child = spawn(PY, ["engine/ocr-py/worker.py", "serve"], { stdio: ["pipe", "pipe", "inherit"] });
    const p: Proc = { child, pending: null };
    let buf = "", ready = false;
    child.stdout!.on("data", (d) => {
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop()!;
      for (const l of lines) { if (!l.startsWith("{")) continue; const msg = JSON.parse(l); if (!ready) { ready = true; ok(p); } else p.pending?.(msg); }
    });
    child.on("close", (code) => { if (!ready) fail(new Error(`worker.py serve exited ${code} before it was ready`)); p.pending?.({ error: `OCR worker exited ${code}` }); });
    procs.push(p);
  });
  return {
    start: async () => { idle.push(...(await Promise.all(Array.from({ length: n }, spawnOne)))); },
    run: (b) => new Promise<void>((ok, fail) => {
      const p = idle.pop();
      if (!p) return fail(new Error("no idle OCR worker"));
      p.pending = (msg) => { p.pending = null; idle.push(p); msg.error ? fail(new Error(msg.error)) : ok(); };
      p.child.stdin!.write(JSON.stringify({ file: join(folder, b.file), json: blockJson(b), png_dir: join(outDir, "pages"), png_prefix: safeName(b.file), pages: [b.from, b.to] }) + "\n");
    }),
    close: () => { for (const p of procs) { p.child.stdin?.end(); p.child.kill(); } },
  };
};

const token = randomBytes(32).toString("hex");
const realOf = new Map(todo.map((f) => [safeName(f), f]));
const resultServer = async () => {
  const ip = SERVE_HOST || Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  if (!ip) throw new Error("no network address the Lambda could reach this host at; pass --serve-host=");
  const server = createServer((req, res) => {
    if (req.headers["x-token"] !== token) { res.writeHead(403); res.end(); return; }
    const url = decodeURIComponent((req.url ?? "").split("?")[0]);
    const get = /^\/file\/(.+)$/.exec(url), put = /^\/result\/([^/]+)\/(?:(\d+)-(\d+)\.json|p(\d+)\.png)$/.exec(url);
    if (req.method === "GET" && get && realOf.has(get[1])) {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      createReadStream(join(folder, realOf.get(get[1])!)).on("error", () => res.destroy()).pipe(res);
      return;
    }
    if (req.method === "PUT" && put && realOf.has(put[1])) {
      const target = put[2] ? join(tmp, put[1], `${put[2]}-${put[3]}.json`) : join(outDir, "pages", `${put[1]}-p${put[4]}.png`);
      mkdirSync(dirname(target), { recursive: true });
      const part = `${target}.part`, w = createWriteStream(part);
      req.pipe(w);
      w.on("finish", () => { renameSync(part, target); res.writeHead(200); res.end(); });
      w.on("error", () => { res.writeHead(500); res.end(); });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const listen = (port: number): Promise<number> => new Promise((ok, fail) => {
    const onError = (e: any) => { server.off("error", onError); if (e.code === "EADDRINUSE" && port < PORTS[1]) listen(port + 1).then(ok, fail); else fail(e); };
    server.once("error", onError);
    server.listen(port, "0.0.0.0", () => { server.off("error", onError); ok(port); });
  });
  const port = await listen(PORTS[0]);
  return { server, base: `http://${ip}:${port}` };
};

const lambdaRunner = (base: string): Runner => {
  const client = emulator ? null : new LambdaClient({ region: process.env.AWS_REGION, requestHandler: { requestTimeout: 900_000, connectionTimeout: 10_000, httpsAgent: new Agent({ keepAlive: true, maxSockets: CONCURRENCY }) } });
  const invoke = async (payload: object) => {
    if (emulator) {
      const r = await fetch(`${LAMBDA}/2015-03-31/functions/function/invocations`, { method: "POST", body: JSON.stringify(payload) });
      const body: any = await r.json();
      if (body?.errorMessage) throw new Error(`${body.errorType ?? "error"}: ${body.errorMessage}`);
      return body;
    }
    const r = await client!.send(new InvokeCommand({ FunctionName: LAMBDA, Payload: Buffer.from(JSON.stringify(payload)) }));
    const body: any = r.Payload?.length ? JSON.parse(Buffer.from(r.Payload).toString("utf8")) : null;
    if (r.FunctionError) throw new Error(`${body?.errorType ?? r.FunctionError}: ${body?.errorMessage ?? JSON.stringify(body)}`);
    return body;
  };
  return {
    run: async (b) => {
      const payload = { base, token, safe: safeName(b.file), name: basename(b.file), pages: [b.from, b.to] };
      try { await invoke(payload); } catch (e) { console.log(`retrying ${b.file} ${b.from}-${b.to}: ${String((e as Error).message).split("\n")[0]}`); await invoke(payload); }
      if (!existsSync(blockJson(b))) throw new Error(`${b.file} ${b.from}-${b.to}: the Lambda returned but no result arrived`);
    },
    close: () => client?.destroy(),
  };
};

const merge = (f: string) => {
  const dir = join(tmp, safeName(f));
  const parts = existsSync(dir) ? readdirSync(dir).filter((x) => /^\d+-\d+\.json$/.test(x)).sort((a, b) => parseInt(a) - parseInt(b)) : [];
  const pages = parts.flatMap((p) => (JSON.parse(readFileSync(join(dir, p), "utf8")) as OcrDoc).pages).sort((a, b) => a.index - b.index);
  const want = counts.get(f) ?? pages.length;
  if (pages.length !== want || pages.some((p, i) => p.index !== i)) throw new Error(`${f}: ${pages.length} of ${want} pages came back, blocks ${parts.map((p) => p.slice(0, -5)).join(" ") || "none"}`);
  for (const p of pages) if (!existsSync(join(outDir, "pages", pngName(f, p.index + 1)))) throw new Error(`${f} page ${p.index + 1}: no page image was written`);
  writeFileSync(jsonOf(f), JSON.stringify({ file: basename(f), pages }));
  rmSync(dir, { recursive: true, force: true });
};

const total = scans.length - todo.length + blocks.length;
let done = total - pending.length;
console.log(`progress ${done}/${total}`);
const tick = () => console.log(`progress ${++done}/${total}`);
const left = new Map<string, number>();
for (const b of pending) left.set(b.file, (left.get(b.file) ?? 0) + 1);
for (const f of todo) if (!left.get(f)) merge(f);

let server: Server | null = null;
let runner: Runner;
if (runnerName === "lambda") {
  const s = await resultServer();
  server = s.server;
  runner = lambdaRunner(s.base);
  console.log(`serving files and taking results at ${s.base}; Lambda ${LAMBDA}`);
} else runner = rapidRunner(Math.min(CONCURRENCY, Math.max(1, pending.length)));
const started = Date.now();
try {
  await runner.start?.();
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, async () => {
    while (next < pending.length) {
      const b = pending[next++];
      await runner.run(b);
      tick();
      left.set(b.file, left.get(b.file)! - 1);
      if (left.get(b.file) === 0) merge(b.file);
    }
  }));
} finally {
  runner.close();
  server?.close();
}

const pages: PageEntry[] = [];
for (const f of scans) {
  const doc: OcrDoc = JSON.parse(readFileSync(jsonOf(f), "utf8"));
  for (const page of doc.pages) {
    const png = join(outDir, "pages", pngName(f, page.index + 1));
    if (!existsSync(png)) throw new Error(`${f} page ${page.index + 1}: ${png} is missing`);
    pages.push({ file: f, page: page.index + 1, width: page.width, height: page.height, lines: page.lines.length, ocr: basename(jsonOf(f)), png: basename(png) });
  }
}
const index: PagesIndex = { contract: 1, engine: "rapidocr", runner: runnerName, created: new Date().toISOString(), pages };
writeFileSync(join(outDir, "pages.json"), JSON.stringify(index, null, 1));
rmSync(tmp, { recursive: true, force: true });
console.log(`pages ${pages.length} from ${scans.length} files in ${Math.round((Date.now() - started) / 1000)}s; written ${join(outDir, "pages.json")}`);
