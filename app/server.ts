import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, cpSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";
import { basename, extname, join, relative, resolve } from "node:path";
import { openDb } from "./db.ts";

const PORT = Number(process.env.PORT ?? 5200);
const HOST = process.env.HOST ?? "127.0.0.1";
const ENGINE_DIR = resolve(process.env.ENGINE_DIR ?? join(import.meta.dirname, ".."));
if (!existsSync(join(ENGINE_DIR, "engine", "survey", "survey.ts"))) throw new Error(`ENGINE_DIR ${ENGINE_DIR} has no engine/survey/survey.ts`);
if (!process.env.DATA_DIR) throw new Error("DATA_DIR is not set: put the directory that holds repos and deployments in the env file");
const ROOT = resolve(process.env.DATA_DIR);
const REPOS = join(ROOT, "repos");
mkdirSync(REPOS, { recursive: true });
const DB = openDb(join(ROOT, "state.db"));
const MAX_RUNNING = Number(process.env.MAX_RUNNING ?? 2);
const USER = process.env.OBLIVIATE_USER || "admin";
const PASSWORD = process.env.OBLIVIATE_PASSWORD || "";
const KEY_PATH = join(ROOT, "session.key");
if (PASSWORD && !existsSync(KEY_PATH)) writeFileSync(KEY_PATH, randomBytes(32).toString("hex"), { mode: 0o600 });
const SESSION_KEY = PASSWORD ? readFileSync(KEY_PATH, "utf8").trim() + PASSWORD : "";
const sign = (exp: string) => createHmac("sha256", SESSION_KEY).update(`${USER}.${exp}`).digest("base64url");
const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
const signedIn = (req: any) => { const m = /(?:^|;\s*)obliviate_s=(\d+)\.([\w-]+)/.exec(req.headers.cookie ?? ""); return !!m && +m[1] > Date.now() / 1000 && same(sign(m[1]), m[2]); };
const LOGIN = readFileSync(join(import.meta.dirname, "login.html"), "utf8");
let loginQueue: Promise<void> = Promise.resolve();
const hostOf = (h?: string) => { try { return new URL(`http://${h}`).hostname; } catch { return ""; } };
const sameOrigin = (req: any) => { try { return new URL(req.headers.origin).host === req.headers.host; } catch { return false; } };
const ENGINE = "rapidocr";
const PAINTER = "python";
const PAGE = readFileSync(join(import.meta.dirname, "page.html"), "utf8");
const POLICY: { rules: { key: string; group: string; label: string; control: string; options?: { value: string; label: string }[]; default: unknown; stages: string[] }[]; defaults: Record<string, unknown> } = JSON.parse(execFileSync("node", ["engine/survey/survey.ts", "policy"], { cwd: ENGINE_DIR, stdio: ["ignore", "pipe", "ignore"] }).toString());
const validPolicy = (input: any): Record<string, unknown> => {
  const v: Record<string, unknown> = { ...POLICY.defaults };
  const src = input?.values ?? input ?? {};
  for (const r of POLICY.rules) {
    if (r.control === "fixed" || !(r.key in src)) continue;
    const x = src[r.key];
    if (r.control === "list") v[r.key] = (Array.isArray(x) ? x : String(x ?? "").split(",")).map((t) => String(t).trim()).filter(Boolean).slice(0, 50);
    else if (r.control === "select") v[r.key] = r.options!.some((o) => o.value === x) ? x : r.default;
  }
  return v;
};
const POLICIES = join(ROOT, "policies");
const slug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
const MODELS: { id: string; key: string; ready: boolean; price: { in: number; out: number } }[] = JSON.parse(execFileSync("node", ["engine/models.ts"], { cwd: ENGINE_DIR, stdio: ["ignore", "pipe", "ignore"] }).toString());
const MODELS_PATH = join(ROOT, "models.json");
const ROLES = ["survey", "finding", "verify"] as const;
type Role = (typeof ROLES)[number];
const DEFAULT_MODELS: Record<Role, string> = { survey: "anthropic:claude-opus-5-5", finding: "anthropic:claude-haiku-5-5", verify: "anthropic:claude-opus-5-5" };
const modelsNow = (): Record<Role, string> => { const saved = existsSync(MODELS_PATH) ? JSON.parse(readFileSync(MODELS_PATH, "utf8")) : {}; return { survey: saved.survey ?? DEFAULT_MODELS.survey, finding: saved.finding ?? DEFAULT_MODELS.finding, verify: saved.verify ?? DEFAULT_MODELS.verify }; };
const needKey = (role: Role) => {
  const id = modelsNow()[role], m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`the ${role} model ${id} is not in engine/prices.json`);
  if (!m.ready) throw new Error(`${m.key} is not set: the ${role} model ${id} needs it. Add it to .env and restart the app, or pick another model on the home page`);
};
const templates = () => (exists(POLICIES) ? readdirSync(POLICIES).filter((f) => f.endsWith(".json")).map((f) => readJson(join(POLICIES, f))).sort((a, b) => a.name.localeCompare(b.name)) : []);

const PIPE = ["locate", "resolve", "map", "write", "verify"] as const;
const REPO_JOBS = ["survey", "ocr", "estimate"] as const;
type Pipe = (typeof PIPE)[number];
type RepoJob = (typeof REPO_JOBS)[number];
type Mode = "count" | "run";
type Job = { repo: string; dep: number | null; job: Pipe | RepoJob; mode: Mode; attempt: number; by: string };
const DONE: Record<string, string> = { survey: "survey/survey.json", ocr: "ocr/pages.json", locate: "locate/occurrences.jsonl", resolve: "resolve/occurrences.jsonl", map: "map/replacements.jsonl", write: "write/log.jsonl", verify: "verify/checks.json" };
const ID = /^[0-9]{8}-[0-9]{6}$/;

const exists = existsSync;
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const jsonl = (p: string): any[] => (exists(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const countLines = (p: string) => (exists(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).length : 0);
const shaOf = (p: string) => (exists(p) ? createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 7) : null);
const linksIn = (dir: string, rel = ""): string[] => readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => e.isSymbolicLink() ? [join(rel, e.name)] : e.isDirectory() ? linksIn(dir, join(rel, e.name)) : []);
const safeName = (rel: string) =>rel.replace(/[\/\\]/g, "__");
const container = (f: string) => {
  const e = extname(f).toLowerCase();
  if ([".md", ".txt", ".rtf"].includes(e)) return "text";
  if ([".csv", ".tsv"].includes(e)) return "table";
  if ([".json", ".yaml", ".yml", ".toml", ".xml"].includes(e)) return "tree";
  if ([".py", ".sh", ".js", ".ts", ".mjs", ".sql"].includes(e) || basename(f) === "Dockerfile") return "code";
  if ([".pdf", ".png", ".jpg", ".jpeg", ".tif", ".tiff", ".gif"].includes(e)) return "scan";
  return "binary";
};
let codeCache: { at: number; sha: string } | null = null;
const codeSha = () => {
  if (codeCache && Date.now() - codeCache.at < 60_000) return codeCache.sha;
  const h = createHash("sha256");
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith(".") || e.name === "__pycache__") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else h.update(relative(ENGINE_DIR, p)).update("\0").update(readFileSync(p)).update("\0");
    }
  };
  for (const d of ["app", "engine"]) walk(join(ENGINE_DIR, d));
  h.update(readFileSync(join(ENGINE_DIR, "package-lock.json")));
  const sha = h.digest("hex").slice(0, 7);
  codeCache = { at: Date.now(), sha };
  return sha;
};

const repoDir = (id: string) => { if (!ID.test(id)) throw new Error("bad repo id"); return join(REPOS, id); };
const inputDir = (id: string) => { const dir = repoDir(id); return exists(join(dir, "root.txt")) ? join(dir, "in", readFileSync(join(dir, "root.txt"), "utf8").trim()) : join(dir, "in"); };
const depDir = (id: string, n: number) => { if (!Number.isInteger(n) || n < 1) throw new Error("bad deployment"); return join(repoDir(id), "deployments", String(n)); };
const surveyPath = (id: string) => join(repoDir(id), "survey", "survey.json");
const keyOf = (id: string) => {
  const p = join(repoDir(id), "secret.key");
  if (!exists(p) || !readFileSync(p, "utf8").trim()) writeFileSync(p, randomBytes(32).toString("hex"), { mode: 0o600 });
  return readFileSync(p, "utf8").trim();
};
const nameOf = (id: string) => (exists(join(repoDir(id), "name.txt")) ? readFileSync(join(repoDir(id), "name.txt"), "utf8") : id);
const listRepos = () => (exists(REPOS) ? readdirSync(REPOS).filter((d) => ID.test(d)).sort().reverse() : []);
const listDeps = (id: string) => { const d = join(repoDir(id), "deployments"); return exists(d) ? readdirSync(d).filter((x) => /^\d+$/.test(x) && exists(join(d, x, "deployment.json"))).map(Number).sort((a, b) => a - b) : []; };
const audit = (by: string | null, kind: string, x: { repo?: string; dep?: number | null; stage?: string; mode?: string; name?: string; cost?: number; exit?: number | null; data?: object } = {}) => DB.record({ by, kind, repo: x.repo ?? null, name: x.name ?? (x.repo && exists(repoDir(x.repo)) ? nameOf(x.repo) : null), dep: x.dep ?? null, stage: x.stage ?? null, mode: x.mode ?? null, cost: x.cost ?? 0, exit: x.exit ?? null, data: x.data ?? null });
const ledgerFor = (repo: string, dep?: number | null) => DB.costs(repo, dep);

const jobKey = (j: { repo: string; dep: number | null; job: string }) => `${j.repo}/${j.dep ?? "-"}/${j.job}`;
const jobBase = (j: { repo: string; dep: number | null }) => (j.dep === null ? repoDir(j.repo) : depDir(j.repo, j.dep));
const pidPath = (j: { repo: string; dep: number | null; job: string }) => join(jobBase(j), `${j.job}.pid`);
const logPath = (j: { repo: string; dep: number | null; job: string; attempt: number }) => join(jobBase(j), j.dep === null ? `${j.job}.${j.attempt}.log` : `${j.job}.log`);
const attemptsOf = (repo: string, job: RepoJob) => readdirSync(repoDir(repo)).filter((f) => new RegExp(`^${job}\\.(\\d+)\\.log$`).test(f)).map((f) => +f.split(".")[1]).sort((a, b) => a - b);
const running = new Map<string, { pid: number; started: number; job: Job }>();

const command = (j: Job) => {
  const repo = repoDir(j.repo), input = inputDir(j.repo), ocr = join(repo, "ocr"), M = modelsNow();
  if (j.job === "survey") return ["node", "engine/survey/survey.ts", j.mode, input, join(repo, "survey"), `--model=${M.survey}`, ...(exists(join(repo, "policy.json")) ? [`--policy=${join(repo, "policy.json")}`] : [])];
  if (j.job === "ocr") return ["node", "engine/ocr/ocr.ts", input, surveyPath(j.repo), ocr];
  if (j.job === "estimate") return ["node", "engine/locate/locate.ts", "count", input, surveyPath(j.repo), join(repo, "estimate"), `--ocr=${ocr}`, `--model=${M.finding}`];
  const dep = depDir(j.repo, j.dep!), survey = join(dep, "survey.json");
  const pol = exists(join(dep, "policy.json")) ? [`--policy=${join(dep, "policy.json")}`] : [];
  if (j.job === "locate") return ["node", "engine/locate/locate.ts", "run", input, survey, join(dep, "locate"), `--ocr=${ocr}`, `--model=${M.finding}`, ...pol];
  if (j.job === "resolve") return ["node", "engine/resolve/resolve.ts", "run", survey, join(dep, "locate"), join(dep, "resolve"), `--model=${M.finding}`];
  if (j.job === "map") return ["node", "engine/map/map.ts", "run", survey, join(dep, "resolve"), join(dep, "map"), `--world=${j.repo}`, ...pol];
  if (j.job === "write") return ["node", "engine/write/write.ts", input, survey, join(dep, "map"), ocr, join(dep, "write"), `--label=${nameOf(j.repo)} · deployment ${j.dep}`];
  return ["node", "engine/verify/verify.ts", "run", input, survey, join(dep, "map"), join(dep, "write"), join(dep, "verify"), `--seed=${j.dep}`, `--model=${M.verify}`, `--judge-model=${M.verify}`, ...pol];
};
const spentNow = (j: Job) => {
  const base = jobBase(j);
  if (j.job === "survey") return exists(surveyPath(j.repo)) ? readJson(surveyPath(j.repo)).usage?.cost ?? 0 : 0;
  if (j.job === "locate" && exists(join(base, "locate", "usage.json"))) return readJson(join(base, "locate", "usage.json")).cost ?? 0;
  if (j.job === "locate" && exists(join(base, "locate"))) {
    const sum = (d: string): number => readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? sum(join(d, e.name)) : e.name.endsWith(".usage.json") ? readJson(join(d, e.name)).cost ?? 0 : 0), 0);
    return sum(join(base, "locate"));
  }
  if (["resolve", "map", "verify"].includes(j.job) && exists(join(base, j.job, "usage.json"))) return readJson(join(base, j.job, "usage.json")).cost ?? 0;
  return 0;
};
const finish = (j: Job, code: number | null) => {
  running.delete(jobKey(j));
  rmSync(pidPath(j), { force: true });
  writeFileSync(logPath(j), `# ended ${new Date().toISOString()}\n`, { flag: "a" });
  audit(j.by, j.dep === null ? j.job : "stage", { repo: j.repo, dep: j.dep, stage: j.job, mode: j.mode, cost: j.mode === "run" ? spentNow(j) : 0, exit: code });
};
const start = (j: Job) => {
  const log = logPath(j), cmd = command(j);
  mkdirSync(jobBase(j), { recursive: true });
  writeFileSync(log, `$ ${cmd.join(" ")}\n# started ${new Date().toISOString()}\n# by ${j.by}\n`);
  const fd = openSync(log, "a");
  const child = spawn(cmd[0], cmd.slice(1), { cwd: ENGINE_DIR, env: j.job === "map" ? { ...process.env, OBLIVIATE_SECRET: keyOf(j.repo) } : process.env, stdio: ["ignore", fd, fd], detached: true });
  closeSync(fd);
  child.unref();
  const started = Date.now();
  running.set(jobKey(j), { pid: child.pid!, started, job: j });
  writeFileSync(pidPath(j), JSON.stringify({ pid: child.pid, started, job: j }));
  child.on("close", (code, signal) => { writeFileSync(log, code === null ? `\n[exit unknown: killed by ${signal}]\n` : `\n[exit ${code}]\n`, { flag: "a" }); finish(j, code); });
};
const endInterrupted = (base: string) => {
  for (const f of readdirSync(base)) {
    if (!f.endsWith(".pid")) continue;
    const j: Job = readJson(join(base, f)).job;
    writeFileSync(logPath(j), `\n[exit unknown: the app restarted while this ran]\n`, { flag: "a" });
    finish(j, null);
  }
};
for (const id of listRepos()) {
  endInterrupted(repoDir(id));
  for (const n of listDeps(id)) endInterrupted(depDir(id, n));
}
const shutdown = (code: number) => {
  for (const [, r] of running) { try { process.kill(-r.pid, "SIGTERM"); } catch {} }
  process.exit(code);
};
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("uncaughtException", (e) => { console.error(e); shutdown(1); });

const exitOf = (log: string) => { if (!exists(log)) return null; const t = readFileSync(log, "utf8"); const m = /^\[exit (\d+)\]/m.exec(t); return m ? +m[1] : /^\[stopped by /m.test(t) ? null : /\[exit unknown/.test(t) ? -1 : null; };
const headerOf = (log: string) => { if (!exists(log)) return {}; const t = readFileSync(log, "utf8"); return { started: /^# started (\S+)/m.exec(t)?.[1] ?? null, ended: /^# ended (\S+)/m.exec(t)?.[1] ?? null, by: /^# by (.+)$/m.exec(t)?.[1] ?? null, mode: /\.ts count\b/.test(t.split("\n")[0]) ? "count" : "run" }; };
const lastRunSeconds = (j: { repo: string; dep: number | null; job: string; attempt: number }): number | null => {
  const secs = (log: string) => { if (!exists(log) || exitOf(log) !== 0) return null; const h = headerOf(log); return h.started && h.ended && h.mode !== "count" ? Math.round((Date.parse(h.ended) - Date.parse(h.started)) / 1000) : null; };
  if (j.dep !== null) { for (const n of listDeps(j.repo).filter((x) => x < j.dep!).reverse()) { const s = secs(join(depDir(j.repo, n), `${j.job}.log`)); if (s) return s; } return null; }
  for (const a of attemptsOf(j.repo, j.job as RepoJob).filter((x) => x !== j.attempt).reverse()) { const s = secs(logPath({ ...j, attempt: a })); if (s) return s; }
  return null;
};
const samples = new Map<string, { t: number; done: number }[]>();
const progressOf = (key: string) => {
  const r = running.get(key);
  if (!r) { samples.delete(key); return null; }
  const t = exists(logPath(r.job)) ? readFileSync(logPath(r.job), "utf8") : "";
  const lines = t.match(/^progress (\d+)\/(\d+)$/gm) ?? [];
  const last = lines.length ? /(\d+)\/(\d+)$/.exec(lines[lines.length - 1])! : null;
  const done = last ? +last[1] : 0, total = last ? +last[2] : 0;
  const now = Date.now(), elapsed = (now - r.started) / 1000;
  const s = samples.get(key) ?? [];
  if (!s.length || s[s.length - 1].done !== done) s.push({ t: now, done });
  const recent = s.filter((x) => now - x.t <= 90_000);
  samples.set(key, recent.length ? recent : s.slice(-1));
  const window = recent.length >= 2 ? recent : s.slice(-2);
  const rate = window.length >= 2 && window[window.length - 1].done > window[0].done ? (window[window.length - 1].done - window[0].done) / ((window[window.length - 1].t - window[0].t) / 1000) : done > 0 ? done / elapsed : 0;
  const prev = done > 0 ? null : lastRunSeconds(r.job);
  const eta = done > 0 && total > done && rate > 0 ? (total - done) / rate : prev !== null ? Math.max(prev - elapsed, 0) : null;
  return { done, total, elapsed: Math.round(elapsed), eta: eta === null ? null : Math.round(eta), basis: done > 0 ? "rate" : prev !== null ? "last run" : null, last: prev };
};
const estimateOf = (log: string | null) => { if (!log || !exists(log)) return null; const m = [...readFileSync(log, "utf8").matchAll(/input tokens (\d+)[^\n]*?, input \$([\d.]+)/g)].pop(); return m ? { tokens: +m[1], input: +m[2] } : null; };
const tail = (log: string, n = 6000) => { if (!exists(log)) return ""; const t = readFileSync(log, "utf8"); return t.length > n ? "…" + t.slice(-n) : t; };

const depMeta = (id: string, n: number) => readJson(join(depDir(id, n), "deployment.json"));
const stageState = (id: string, n: number, k: Pipe, meta: any) => {
  const dep = depDir(id, n), key = jobKey({ repo: id, dep: n, job: k });
  if (running.has(key)) return "running";
  if (exists(join(dep, DONE[k]))) return meta.from && PIPE.indexOf(k) < PIPE.indexOf(meta.from.stage) ? "copied" : "done";
  const ex = exitOf(join(dep, `${k}.log`));
  if (ex !== null && ex !== 0) return "failed";
  return "pending";
};
const deployment = (id: string, n: number, light = false) => {
  const dep = depDir(id, n), meta = depMeta(id, n);
  const stopped = exists(join(dep, "stopped.json")) ? readJson(join(dep, "stopped.json")) : null;
  const states = Object.fromEntries(PIPE.map((k) => [k, stageState(id, n, k, meta)])) as Record<Pipe, string>;
  const requested = exists(join(dep, "verify.requested")) ? readJson(join(dep, "verify.requested")) : null;
  const written = states.write === "done" || states.write === "copied";
  const state = stopped ? "stopped" : Object.values(states).includes("failed") ? "failed" : Object.values(states).includes("running") ? "running" : written && (states.verify !== "pending" || !requested) ? "done" : "queued";
  const runningStage = PIPE.find((k) => states[k] === "running") ?? null;
  const checks = states.verify === "done" || states.verify === "copied" ? readJson(join(dep, "verify", "checks.json")) : null;
  const findings = checks ? checks.checks.reduce((a: number, c: any) => a + c.findings, 0) : null;
  const rows = ledgerFor(id, n);
  const cost = rows.reduce((a, l) => a + l.cost, 0) + (meta.from?.cost ?? 0);
  const ends = PIPE.map((k) => headerOf(join(dep, `${k}.log`)).ended).filter(Boolean).sort();
  const pol = exists(join(dep, "policy.json")) ? readJson(join(dep, "policy.json")) : null;
  const base = { n, by: meta.by, started: meta.started, policy: pol ? { values: validPolicy(pol), source: pol.source ?? "custom" } : null, ended: state === "running" || state === "queued" ? null : stopped?.at ?? ends.at(-1) ?? null, state, stage: runningStage, findings, verdict: checks?.verdict ?? null, verify: { state: states.verify, requested }, cost, pinned: { survey: meta.survey_sha, ocr: meta.ocr_sha, policy: meta.policy_sha ?? null, code: meta.code, engine: meta.engine }, stale: { survey: meta.survey_sha !== shaOf(surveyPath(id)), ocr: (meta.ocr_sha ?? null) !== shaOf(join(repoDir(id), "ocr", "pages.json")) }, from: meta.from ?? null, stopped };
  if (light) return base;
  const stages = PIPE.map((k) => {
    const st = states[k], log = join(dep, `${k}.log`);
    const counts: any = {};
    if (st === "done" || st === "copied") {
      if (k === "locate") { counts.occurrences = countLines(join(dep, "locate", "occurrences.jsonl")); counts.unresolved = countLines(join(dep, "locate", "unresolved.jsonl")); counts.unplacedPages = countLines(join(dep, "locate", "flags.jsonl")); }
      if (k === "resolve") { const d = exists(join(dep, "resolve", "dates.json")) ? readJson(join(dep, "resolve", "dates.json")) : null; counts.dates = d ? Object.keys(d.texts).length : 0; counts.unparsed = d ? d.unparsed.length : 0; counts.flags = countLines(join(dep, "resolve", "flags.jsonl")); }
      if (k === "map") { const m = readJson(join(dep, "map", "map.json")); counts.values = m.values.length; counts.dates = m.dates.length; counts.offset = m.offset_unit === "months" ? `${-m.offset_months} months` : `${m.offset_days} days`; counts.flags = countLines(join(dep, "map", "flags.jsonl")); }
      if (k === "write" && exists(join(dep, "write", "summary.json"))) Object.assign(counts, readJson(join(dep, "write", "summary.json")).counts);
      if (k === "verify" && checks) { counts.findings = findings; counts.verdict = checks.verdict; counts.checks = checks.checks.length; }
    }
    return { key: k, state: st, exit: exitOf(log), cost: rows.filter((l) => l.stage === k).reduce((a, l) => a + l.cost, 0), counts, progress: progressOf(jobKey({ repo: id, dep: n, job: k })), ...headerOf(log), log: tail(log) };
  });
  const list = [
    { stage: "locate", path: "locate/occurrences.jsonl", label: "occurrences" }, { stage: "locate", path: "locate/unresolved.jsonl", label: "unresolved" },
    { stage: "resolve", path: "resolve/dates.json", label: "dates" }, { stage: "resolve", path: "resolve/flags.jsonl", label: "flags" },
    { stage: "map", path: "map/map.json", label: "real → fake table" }, { stage: "map", path: "map/replacements.jsonl", label: "replacements" }, { stage: "map", path: "map/flags.jsonl", label: "flags" },
    { stage: "write", path: "write/out.zip", label: "de-identified folder (zip)" }, { stage: "write", path: "write/log.jsonl", label: "replacement log" }, { stage: "write", path: "write/flags.jsonl", label: "flags" },
    { stage: "verify", path: "verify/checks.json", label: "checks" }, { stage: "verify", path: "verify/findings.jsonl", label: "findings" },
  ];
  const artifacts = list.filter((a) => exists(join(dep, a.path))).map((a) => ({ ...a, bytes: statSync(join(dep, a.path)).size, url: `/api/repos/${id}/deployments/${n}/artifact?path=${encodeURIComponent(a.path)}` }));
  return { ...base, stages, artifacts, queue: state === "queued" ? queuePosition(id, n) : null };
};

type Candidate = { at: string; repo: string; dep: number | null; job: string; label: string; start: () => void };
const candidates = (): Candidate[] => {
  const out: Candidate[] = [];
  for (const id of listRepos()) {
    for (const f of readdirSync(repoDir(id))) {
      const m = /^(survey|ocr|estimate)\.queued$/.exec(f);
      if (!m) continue;
      const q = readJson(join(repoDir(id), f));
      const job = m[1] as RepoJob;
      if (job === "estimate" && (exists(join(repoDir(id), "ocr.queued")) || running.has(jobKey({ repo: id, dep: null, job: "ocr" })))) continue;
      out.push({ at: q.at, repo: id, dep: null, job, label: `${job}${q.mode === "count" ? " count" : ""}`, start: () => { rmSync(join(repoDir(id), f), { force: true }); start({ repo: id, dep: null, job, mode: q.mode, attempt: (attemptsOf(id, job).pop() ?? 0) + 1, by: q.by }); } });
    }
    for (const n of listDeps(id)) {
      const meta = depMeta(id, n);
      if (exists(join(depDir(id, n), "stopped.json"))) continue;
      const states = PIPE.map((k) => stageState(id, n, k, meta));
      if (states.includes("failed") || states.includes("running")) continue;
      const next = PIPE.find((k, i) => states[i] === "pending");
      if (!next) continue;
      const req = next === "verify" && exists(join(depDir(id, n), "verify.requested")) ? readJson(join(depDir(id, n), "verify.requested")) : null;
      if (next === "verify" && !req) continue;
      out.push({ at: req?.at ?? meta.started, repo: id, dep: n, job: next, label: next, start: () => start({ repo: id, dep: n, job: next, mode: "run", attempt: 1, by: req?.by ?? meta.by }) });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
};
const queuePosition = (id: string, n: number) => { const i = candidates().findIndex((c) => c.repo === id && c.dep === n); return i < 0 ? null : i + 1; };
const tick = () => {
  try {
    for (const c of candidates()) { if (running.size >= MAX_RUNNING) break; c.start(); }
  } catch (e) { console.error("tick", (e as Error).message); }
};
setInterval(tick, 1000);

const sizes = new Map<string, { files: number; bytes: number }>();
const sizeOf = (id: string) => {
  if (sizes.has(id)) return sizes.get(id)!;
  const dir = join(repoDir(id), "in");
  const walk = (d: string): { files: number; bytes: number } => readdirSync(d, { withFileTypes: true }).reduce((a, e) => { if (e.isDirectory()) { const s = walk(join(d, e.name)); return { files: a.files + s.files, bytes: a.bytes + s.bytes }; } return { files: a.files + 1, bytes: a.bytes + statSync(join(d, e.name)).size }; }, { files: 0, bytes: 0 });
  const s = exists(dir) ? walk(dir) : { files: 0, bytes: 0 };
  sizes.set(id, s);
  return s;
};
const scansOf = (survey: any) => { if (!survey) return null; const fate = new Map(survey.groups.map((g: any) => [g.glob, g.fate])); return (survey.inventory ?? []).filter((g: any) => g.container === "scan" && fate.get(g.glob) === "transform").reduce((a: number, g: any) => a + g.files, 0); };
const policyOf = (id: string) => {
  const own = exists(join(repoDir(id), "policy.json")) ? readJson(join(repoDir(id), "policy.json")) : null;
  const survey = exists(surveyPath(id)) ? readJson(surveyPath(id)) : null;
  const values = own ? validPolicy(own) : survey?.policy?.values ? validPolicy(survey.policy) : { ...POLICY.defaults };
  const surveyValues = survey?.policy?.values ? validPolicy(survey.policy) : null;
  return { values, source: own?.source ?? (survey?.policy ? "survey" : "default"), edited: own?.edited ?? null, surveyStale: Boolean(surveyValues && JSON.stringify(surveyValues) !== JSON.stringify(values)) };
};
const repo = (id: string, light = false) => {
  const dir = repoDir(id);
  const survey = exists(surveyPath(id)) ? readJson(surveyPath(id)) : null;
  const busy = [...running.values()].filter((r) => r.job.repo === id);
  const queuedHere = candidates().filter((c) => c.repo === id);
  const jobState = (job: RepoJob) => busy.some((r) => r.job.job === job) ? "running" : queuedHere.some((c) => c.job === job) ? "queued" : null;
  const ocrDone = exists(join(dir, "ocr", "pages.json"));
  const pages = ocrDone ? readJson(join(dir, "ocr", "pages.json")) : null;
  const lastSurvey = attemptsOf(id, "survey").pop(), lastOcr = attemptsOf(id, "ocr").pop();
  const surveyExit = lastSurvey ? exitOf(join(dir, `survey.${lastSurvey}.log`)) : null, ocrExit = lastOcr ? exitOf(join(dir, `ocr.${lastOcr}.log`)) : null;
  const deps = listDeps(id).map((n) => deployment(id, n, true));
  const active = deps.filter((d) => d.state === "running" || d.state === "queued");
  const size = sizeOf(id);
  const base = {
    id, name: nameOf(id), uploaded: exists(join(dir, "upload.zip")) ? statSync(join(dir, "upload.zip")).mtime.toISOString() : null, by: exists(join(dir, "by.txt")) ? readFileSync(join(dir, "by.txt"), "utf8") : null, files: size.files, bytes: size.bytes, scans: scansOf(survey),
    survey: { state: jobState("survey") ?? (surveyExit !== null && surveyExit !== 0 && !survey ? "failed" : !survey ? "none" : survey.approved ? "approved" : "awaiting"), sha: shaOf(surveyPath(id)), approval: survey?.approval ?? null, edits: survey?.edits?.length ?? 0, cost: survey?.usage?.cost ?? 0, counted: estimateOf(lastSurvey ? join(dir, `survey.${lastSurvey}.log`) : null) },
    ocr: { state: jobState("ocr") ?? (ocrExit !== null && ocrExit !== 0 && !ocrDone ? "failed" : ocrDone ? "done" : "none"), sha: shaOf(join(dir, "ocr", "pages.json")), pages: pages?.pages.length ?? 0, engine: pages?.engine ?? null, at: pages?.created ?? null },
    deployments: deps.length, last: deps.at(-1) ?? null, active: active.length, frozen: active.length > 0,
    cost: ledgerFor(id).reduce((a, l) => a + l.cost, 0),
  };
  if (light) return base;
  const attempts = (job: RepoJob) => attemptsOf(id, job).map((a) => { const log = join(dir, `${job}.${a}.log`); return { n: a, exit: exitOf(log), ...headerOf(log), estimate: estimateOf(log), log: `/api/repos/${id}/log/${job}/${a}` }; });
  const lastEstimate = attemptsOf(id, "estimate").pop();
  const lastDone = [...deps].reverse().find((d) => d.state === "done");
  const lastCosts = lastDone ? Object.fromEntries(PIPE.map((k) => [k, ledgerFor(id, lastDone.n).filter((l) => l.stage === k).reduce((a, l) => a + l.cost, 0)])) : null;
  return {
    ...base,
    policy: policyOf(id), policySchema: POLICY.rules, templates: templates(),
    surveyDoc: survey && { approved: survey.approved, subjects: survey.subjects, groups: survey.groups, inventory: survey.inventory, notes: survey.notes, policy: survey.policy, approval: survey.approval ?? null, edits: survey.edits ?? [], usage: survey.usage ?? null },
    attempts: { survey: attempts("survey"), ocr: attempts("ocr"), estimate: attempts("estimate") },
    logs: { survey: tail(lastSurvey ? join(dir, `survey.${lastSurvey}.log`) : ""), ocr: tail(lastOcr ? join(dir, `ocr.${lastOcr}.log`) : ""), estimate: tail(lastEstimate ? join(dir, `estimate.${lastEstimate}.log`) : "") },
    progress: { survey: progressOf(jobKey({ repo: id, dep: null, job: "survey" })), ocr: progressOf(jobKey({ repo: id, dep: null, job: "ocr" })), estimate: progressOf(jobKey({ repo: id, dep: null, job: "estimate" })) },
    estimate: { locate: estimateOf(lastEstimate ? join(dir, `estimate.${lastEstimate}.log`) : null), counting: jobState("estimate"), at: lastEstimate ? headerOf(join(dir, `estimate.${lastEstimate}.log`)).ended : null, last: lastCosts, lastDeployment: lastDone?.n ?? null },
    deploymentList: deps, code: codeSha(), engine: ENGINE, history: DB.history(id),
  };
};

const tree = (dir: string, rel = ""): any[] => readdirSync(dir, { withFileTypes: true }).filter((e) => e.name !== "__MACOSX" && e.name !== ".DS_Store").sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name)).map((e) => {
  const p = join(dir, e.name), r = rel ? `${rel}/${e.name}` : e.name;
  return e.isDirectory() ? { name: e.name, path: r, dir: true, children: tree(p, r) } : { name: e.name, path: r, dir: false, bytes: statSync(p).size };
});
const fileView = (id: string, rel: string, n: number | null) => {
  const base = resolve(inputDir(id)), abs = resolve(base, rel);
  if (!abs.startsWith(base + "/") || !exists(abs)) throw new Error("no such file");
  const dir = repoDir(id), dep = n === null ? null : depDir(id, n);
  const kind = container(rel), bytes = statSync(abs).size;
  const text = ["text", "table", "tree", "code"].includes(kind) && bytes < 2_000_000 ? readFileSync(abs, "utf8") : null;
  const occPath = dep ? join(dep, "locate", "occurrences.jsonl") : "";
  const occurrences = dep ? jsonl(occPath).filter((o) => o.file === rel) : [];
  const pagesPath = join(dir, "ocr", "pages.json");
  const q = (extra: string) => `/api/repos/${id}/page?path=${encodeURIComponent(rel)}${extra}`;
  const pages = kind === "scan" && exists(pagesPath) ? readJson(pagesPath).pages.filter((pg: any) => pg.file === rel).map((pg: any) => ({ page: pg.page, width: pg.width, height: pg.height, lines: pg.lines, image: q(`&n=${pg.page}`), outImage: dep && exists(join(dep, "write", "pages", pg.png)) ? q(`&n=${pg.page}&dep=${n}&side=out`) : null, occurrences: occurrences.filter((o) => o.kind === "page" && o.page === pg.page) })) : null;
  let output: any = null;
  if (dep && text !== null && exists(join(dep, "write", "log.jsonl")) && exists(join(dep, "write", "out", rel))) {
    const byLine = new Map<number, any[]>();
    for (const e of jsonl(join(dep, "write", "log.jsonl"))) if (e.kind === "text" && e.file === rel) byLine.set(e.line, [...(byLine.get(e.line) ?? []), e]);
    const marks: any[] = [];
    for (const [line, es] of byLine) { let delta = 0; for (const e of es.sort((a, b) => a.at - b.at)) { marks.push({ line, at: e.at + delta, text: e.new, type: e.type, part: null }); delta += e.new.length - e.old.length; } }
    output = { text: readFileSync(join(dep, "write", "out", rel), "utf8"), occurrences: marks };
  }
  const findings = dep ? jsonl(join(dep, "verify", "findings.jsonl")).filter((f) => f.file === rel) : [];
  return { path: rel, container: kind, bytes, text, occurrences, pages, located: dep ? exists(occPath) : false, output, written: Boolean(output) || Boolean(pages?.some((p: any) => p.outImage)), findings };
};
const newId = () => { for (let t = Date.now(); ; t += 1000) { const id = new Date(t).toISOString().replace(/[-:T]/g, "").slice(0, 14).replace(/^(\d{8})(\d{6})$/, "$1-$2"); if (!exists(join(REPOS, id))) return id; } };

let diskCache: { at: number; used: number; avail: number; total: number } | null = null;
const disk = (): Promise<{ used: number; avail: number; total: number }> => new Promise((ok) => {
  if (diskCache && Date.now() - diskCache.at < 60_000) return ok({ used: diskCache.used, avail: diskCache.avail, total: diskCache.total });
  execFile("du", ["-sk", ROOT], (err, out) => {
    const used = err ? 0 : Number(out.split(/\s/)[0]) * 1024;
    const fs = statfsSync(ROOT);
    diskCache = { at: Date.now(), used, avail: Number(fs.bavail) * Number(fs.bsize), total: Number(fs.blocks) * Number(fs.bsize) };
    ok({ used: diskCache.used, avail: diskCache.avail, total: diskCache.total });
  });
});

const X_ACCEL = process.env.X_ACCEL === "1";
const sendFile = (res: any, path: string, headers: Record<string, string>) => {
  if (X_ACCEL) { res.writeHead(200, { ...headers, "x-accel-redirect": `/_data/${relative(ROOT, path)}` }); return res.end(); }
  res.writeHead(200, headers);
  return createReadStream(path).pipe(res);
};
const json = (res: any, body: unknown, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const readBody = (req: any) => new Promise<Buffer>((ok, fail) => { const bufs: Buffer[] = []; req.on("data", (b: Buffer) => bufs.push(b)); req.on("end", () => ok(Buffer.concat(bufs))); req.on("error", fail); req.on("aborted", () => fail(new Error("the upload stopped before the whole file arrived"))); });
const stream = (req: any, res: any, logOf: () => string | null, isRunning: () => boolean) => {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  let sent = 0, current = "";
  const push = () => {
    const log = logOf();
    if (!log || !exists(log)) return;
    if (log !== current) { current = log; sent = 0; res.write(`event: reset\ndata: {}\n\n`); }
    const size = statSync(log).size;
    if (size > sent) { const fd = openSync(log, "r"); const buf = Buffer.alloc(size - sent); readSync(fd, buf, 0, size - sent, sent); closeSync(fd); sent = size; res.write(`data: ${JSON.stringify(buf.toString("utf8"))}\n\n`); }
    res.write(`event: state\ndata: ${JSON.stringify({ running: isRunning() })}\n\n`);
  };
  push();
  const timer = setInterval(push, 500);
  req.on("close", () => clearInterval(timer));
};
const enqueue = (id: string, job: RepoJob, mode: Mode, by: string) => {
  const r = repo(id, true);
  if (job !== "estimate" && r.frozen) throw new Error(`${job} is frozen while a deployment is running or queued on this repo`);
  if (job === "ocr" && !exists(surveyPath(id))) throw new Error("ocr needs a survey first");
  if (job === "survey" && mode === "run") needKey("survey");
  if (r.survey.state === "running" && job === "survey" || r.ocr.state === "running" && job === "ocr") throw new Error(`${job} is already running`);
  if (job === "ocr" && r.ocr.state === "done") rmSync(join(repoDir(id), "ocr"), { recursive: true, force: true });
  writeFileSync(join(repoDir(id), `${job}.queued`), JSON.stringify({ mode, by, at: new Date().toISOString() }));
  tick();
};
const CALL_CACHE = /(\.(items|usage)\.json|^dates-[\w-]+\.json)$/;
const copyCallCache = (src: string, dst: string): number => {
  let n = 0;
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (e.isDirectory()) { n += copyCallCache(join(src, e.name), join(dst, e.name)); continue; }
    if (!CALL_CACHE.test(e.name)) continue;
    mkdirSync(dst, { recursive: true });
    cpSync(join(src, e.name), join(dst, e.name));
    if (/\.items\.json$|^dates-/.test(e.name)) n++;
  }
  return n;
};
const deploy = (id: string, by: string, from: { deployment: number; stage: Pipe } | null, policyIn: { values?: unknown; template?: string } | null) => {
  const r = repo(id, true);
  if (r.survey.state !== "approved") throw new Error("survey is not approved");
  if (r.scans && r.ocr.state !== "done") throw new Error(`${r.scans} scan files need OCR first`);
  needKey(from?.stage === "verify" ? "verify" : "finding");
  let plan: { src: string; srcMeta: any; stages: Pipe[] } | null = null;
  if (from) {
    const src = depDir(id, from.deployment);
    if (!exists(join(src, "deployment.json"))) throw new Error(`no deployment ${from.deployment}`);
    if (!PIPE.includes(from.stage)) throw new Error(`retry from one of ${PIPE.join(", ")}`);
    const stages = PIPE.slice(0, PIPE.indexOf(from.stage)) as Pipe[];
    for (const k of stages) if (!exists(join(src, DONE[k]))) throw new Error(`deployment ${from.deployment} has no finished ${k} to copy`);
    plan = { src, srcMeta: depMeta(id, from.deployment), stages };
  }
  const n = (listDeps(id).pop() ?? 0) + 1, dep = depDir(id, n);
  mkdirSync(dep, { recursive: true });
  cpSync(surveyPath(id), join(dep, "survey.json"));
  const tpl = policyIn?.template ? templates().find((t) => t.name === policyIn.template) : null;
  if (policyIn?.template && !tpl) throw new Error(`no policy template named ${policyIn.template}`);
  const policy = tpl ? { values: validPolicy(tpl), source: `template:${tpl.name}` } : policyIn?.values ? { values: validPolicy(policyIn), source: "custom" } : plan && exists(join(plan.src, "policy.json")) ? { ...readJson(join(plan.src, "policy.json")) } : { values: policyOf(id).values, source: "repo default" };
  writeFileSync(join(dep, "policy.json"), JSON.stringify({ ...policy, by, at: new Date().toISOString() }, null, 1));
  let copied: any = null;
  if (plan) {
    for (const k of plan.stages) {
      cpSync(join(plan.src, k), join(dep, k), { recursive: true });
      writeFileSync(join(dep, `${k}.log`), `# copied from deployment ${from!.deployment}\n${exists(join(plan.src, `${k}.log`)) ? readFileSync(join(plan.src, `${k}.log`), "utf8") : ""}`);
    }
    cpSync(join(plan.src, "survey.json"), join(dep, "survey.json"));
    const partial = join(plan.src, from!.stage);
    const calls = exists(partial) ? copyCallCache(partial, join(dep, from!.stage)) : 0;
    if (calls) console.log(`deployment ${n}: ${calls} finished calls of ${from!.stage} copied from deployment ${from!.deployment}`);
    copied = { deployment: from!.deployment, stage: from!.stage, stages: plan.stages, cost: ledgerFor(id, from!.deployment).filter((l) => (plan!.stages as string[]).includes(l.stage)).reduce((a, l) => a + l.cost, 0), survey_sha: plan.srcMeta.survey_sha };
  }
  const meta = { n, by, started: new Date().toISOString(), survey_sha: copied?.survey_sha ?? shaOf(surveyPath(id)), ocr_sha: shaOf(join(repoDir(id), "ocr", "pages.json")), policy_sha: shaOf(join(dep, "policy.json")), code: codeSha(), engine: ENGINE, painter: PAINTER, platform: process.platform, from: copied };
  writeFileSync(join(dep, "deployment.json"), JSON.stringify(meta, null, 1));
  if (from?.stage === "verify") writeFileSync(join(dep, "verify.requested"), JSON.stringify({ by, at: new Date().toISOString() }));
  audit(by, "deploy", { repo: id, dep: n, data: copied ? { from: { deployment: copied.deployment, stage: copied.stage } } : undefined });
  tick();
  return n;
};
const stop = (id: string, n: number, by: string) => {
  const dep = depDir(id, n);
  const d = deployment(id, n, true);
  if (d.state !== "running" && d.state !== "queued") throw new Error(`deployment is ${d.state}`);
  for (const [, r] of running) if (r.job.repo === id && r.job.dep === n) { try { process.kill(-r.pid, "SIGTERM"); } catch { try { process.kill(r.pid, "SIGTERM"); } catch {} } writeFileSync(logPath(r.job), `\n[stopped by ${by}]\n`, { flag: "a" }); }
  if (exists(join(dep, DONE.write))) { rmSync(join(dep, "verify.requested"), { force: true }); audit(by, "stop verify", { repo: id, dep: n }); return; }
  writeFileSync(join(dep, "stopped.json"), JSON.stringify({ by, at: new Date().toISOString(), was: d.state, stage: d.stage }));
  audit(by, "stop", { repo: id, dep: n });
};
const requestVerify = (id: string, n: number, by: string) => {
  const dep = depDir(id, n), d = deployment(id, n, true);
  if (d.stopped) throw new Error("deployment was stopped; Retry from verify starts a new one");
  if (!exists(join(dep, DONE.write))) throw new Error("verify needs a finished write");
  if (d.verify.state !== "pending") throw new Error(`verify is ${d.verify.state}`);
  if (d.verify.requested) throw new Error("verify is already queued");
  needKey("verify");
  writeFileSync(join(dep, "verify.requested"), JSON.stringify({ by, at: new Date().toISOString() }));
  audit(by, "verify", { repo: id, dep: n });
  tick();
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, "http://x");
    const refuse = (why: string) => { res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }); return res.end(`${why}\n`); };
    if (!PASSWORD && !["localhost", "127.0.0.1", "[::1]"].includes(hostOf(req.headers.host))) return refuse("No password is set, so the app only answers on this machine (localhost). Set OBLIVIATE_PASSWORD to open it to others.");
    if (req.method !== "GET" && req.method !== "HEAD" && req.headers.origin && !sameOrigin(req)) return refuse("Changes are only accepted from the app's own pages.");
    if (PASSWORD) {
      const page = (code: number, error: string) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); return res.end(LOGIN.replace("{{error}}", error)); };
      if (url.pathname === "/login" && req.method === "POST") {
        const f = new URLSearchParams((await readBody(req)).toString());
        const attempt = loginQueue.then(async () => { const ok = same(f.get("user") ?? "", USER) && same(f.get("password") ?? "", PASSWORD); if (!ok) await new Promise((r) => setTimeout(r, 1000)); return ok; });
        loginQueue = attempt.then(() => {});
        if (await attempt) {
          const exp = String(Math.floor(Date.now() / 1000) + 30 * 86400);
          audit(USER, "login");
          res.writeHead(303, { location: "/", "set-cookie": `obliviate_s=${exp}.${sign(exp)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 86400}` }); return res.end();
        }
        audit((f.get("user") ?? "").slice(0, 100) || null, "login-refused");
        return page(401, "Wrong username or password.");
      }
      if (url.pathname === "/login") return page(200, "");
      if (url.pathname === "/logout") { res.writeHead(303, { location: "/login", "set-cookie": "obliviate_s=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" }); return res.end(); }
      if (!signedIn(req)) {
        if (url.pathname.startsWith("/api/")) return json(res, { error: "sign in first" }, 401);
        res.writeHead(303, { location: "/login" }); return res.end();
      }
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/queue" || /^\/repos\/[0-9]{8}-[0-9]{6}(\/.*)?$/.test(url.pathname))) { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); return res.end(PAGE); }
    if (url.pathname === "/api/state" && req.method === "GET") {
      const d = await disk();
      const run = [...running.values()].map((r) => ({ repo: r.job.repo, name: nameOf(r.job.repo), dep: r.job.dep, job: r.job.job, mode: r.job.mode, by: r.job.by, started: new Date(r.started).toISOString(), progress: progressOf(jobKey(r.job)) }));
      const queued = candidates().map((c) => ({ repo: c.repo, name: nameOf(c.repo), dep: c.dep, job: c.job, at: c.at }));
      const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
      return json(res, { who: USER, user: { email: USER, name: USER }, auth: PASSWORD ? "password" : "none", recent: DB.recent(62), totals: DB.totals(), byUser: DB.byUser(month.toISOString()), disk: d, running: run, queued, max: MAX_RUNNING, engine: ENGINE, code: codeSha() });
    }
    if (url.pathname === "/api/repos" && req.method === "GET") return json(res, listRepos().map((id) => repo(id, true)));
    if (url.pathname === "/api/policies" && req.method === "GET") return json(res, { rules: POLICY.rules, defaults: POLICY.defaults, templates: templates() });
    if (url.pathname === "/api/policies" && req.method === "POST") {
      const by = USER;
      const b = JSON.parse((await readBody(req)).toString("utf8"));
      const name = String(b.name ?? "").trim().slice(0, 60), id = slug(name);
      if (!id) return json(res, { error: "a template needs a name" }, 400);
      mkdirSync(POLICIES, { recursive: true });
      if (b.delete) { rmSync(join(POLICIES, `${id}.json`), { force: true }); audit(by, "delete policy template", { name }); return json(res, { templates: templates() }); }
      writeFileSync(join(POLICIES, `${id}.json`), JSON.stringify({ name, values: validPolicy(b), by, at: new Date().toISOString() }, null, 1));
      audit(by, "save policy template", { name });
      return json(res, { templates: templates() });
    }
    if (url.pathname === "/api/models" && req.method === "GET") return json(res, { models: MODELS, current: modelsNow() });
    if (url.pathname === "/api/models" && req.method === "POST") {
      const b = JSON.parse((await readBody(req)).toString("utf8"));
      const next = modelsNow();
      for (const role of ROLES) {
        if (b[role] === undefined) continue;
        const m = MODELS.find((x) => x.id === b[role]);
        if (!m) return json(res, { error: `${b[role]} is not in engine/prices.json` }, 400);
        if (!m.ready) return json(res, { error: `${m.key} is not set: ${m.id} needs it` }, 400);
        next[role] = m.id;
      }
      writeFileSync(MODELS_PATH, JSON.stringify({ ...next, by: USER, at: new Date().toISOString() }, null, 1));
      audit(USER, "set models", { data: next });
      return json(res, { models: MODELS, current: modelsNow() });
    }
    if (url.pathname === "/api/upload" && req.method === "POST") {
      const by = USER;
      const id = newId(), dir = repoDir(id);
      mkdirSync(join(dir, "in"), { recursive: true });
      const zip = join(dir, "upload.zip");
      try {
        await pipeline(req, createWriteStream(zip)).catch(() => { throw new Error("the upload stopped before the whole file arrived"); });
        if (!statSync(zip).size) throw new Error("the upload was empty");
        await new Promise<void>((ok, fail) => { const c = spawn("unzip", ["-q", "-o", zip, "-d", join(dir, "in")]); c.on("close", (code) => (code === 0 ? ok() : fail(new Error(`unzip exit ${code}: not a zip, or a broken one`)))); });
        for (const l of linksIn(join(dir, "in"))) unlinkSync(join(dir, "in", l));
      } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
      keyOf(id);
      const clean = (s: string) => decodeURIComponent(s).replace(/\.zip$/i, "").replace(/[^\w.\- ]/g, "_").trim().slice(0, 80);
      writeFileSync(join(dir, "name.txt"), clean(String(req.headers["x-name"] ?? "")) || clean(String(req.headers["x-filename"] ?? "upload.zip")) || id);
      writeFileSync(join(dir, "by.txt"), by);
      const entries = readdirSync(join(dir, "in")).filter((e) => e !== "__MACOSX");
      if (entries.length === 1 && statSync(join(dir, "in", entries[0])).isDirectory()) writeFileSync(join(dir, "root.txt"), entries[0]);
      audit(by, "upload", { repo: id, name: nameOf(id), data: { files: sizeOf(id).files } });
      return json(res, repo(id, true));
    }
    const m = /^\/api\/repos\/([0-9]{8}-[0-9]{6})(?:\/(.+))?$/.exec(url.pathname);
    if (!m) return json(res, { error: "not found" }, 404);
    const id = m[1], op = m[2] ?? "";
    if (!exists(repoDir(id))) return json(res, { error: "no such repo" }, 404);
    const dm = /^deployments\/(\d+)(?:\/(.+))?$/.exec(op);
    if (dm && !exists(join(depDir(id, +dm[1]), "deployment.json"))) return json(res, { error: "no such deployment" }, 404);
    if (req.method === "GET") {
      if (op === "") return json(res, repo(id));
      if (op === "tree") return json(res, tree(inputDir(id)));
      if (op === "file") { const d = url.searchParams.get("dep"); return json(res, fileView(id, url.searchParams.get("path") ?? "", d ? +d : null)); }
      if (op === "page") {
        const rel = url.searchParams.get("path") ?? "", n = Number(url.searchParams.get("n") ?? 1), d = url.searchParams.get("dep");
        if (rel.includes("..") || !Number.isInteger(n)) return json(res, { error: "bad page" }, 400);
        const png = url.searchParams.get("side") === "out" && d ? join(depDir(id, +d), "write", "pages", `${safeName(rel)}-p${n}.png`) : join(repoDir(id), "ocr", "pages", `${safeName(rel)}-p${n}.png`);
        if (!exists(png)) return json(res, { error: "no page image" }, 404);
        return sendFile(res, png, { "content-type": "image/png", "cache-control": "private, max-age=3600" });
      }
      const lm = /^log\/(survey|ocr|estimate)\/(\d+)$/.exec(op);
      if (lm) { const f = join(repoDir(id), `${lm[1]}.${lm[2]}.log`); if (!exists(f)) return json(res, { error: "no such attempt" }, 404); res.writeHead(200, { "content-type": "text/plain" }); return createReadStream(f).pipe(res); }
      const sm = /^stream\/(survey|ocr|estimate)$/.exec(op);
      if (sm) { const job = sm[1] as RepoJob; return stream(req, res, () => { const a = attemptsOf(id, job).pop(); return a ? join(repoDir(id), `${job}.${a}.log`) : null; }, () => running.has(jobKey({ repo: id, dep: null, job }))); }
      if (op === "ocr/summary") {
        const p = join(repoDir(id), "ocr", "pages.json");
        if (!exists(p)) return json(res, { pages: [] });
        const idx = readJson(p);
        return json(res, { engine: idx.engine, created: idx.created, pages: idx.pages.map((pg: any) => ({ file: pg.file, page: pg.page, lines: pg.lines, width: pg.width, height: pg.height, image: `/api/repos/${id}/page?path=${encodeURIComponent(pg.file)}&n=${pg.page}` })) });
      }
      if (op === "artifact") {
        const rel = url.searchParams.get("path") ?? "";
        const ocrFile = /^ocr\/[^/]+\.json$/.test(rel) || /^ocr\/pages\/[^/]+\.png$/.test(rel);
        if ((!["upload.zip", "survey/survey.json", "ocr/pages.json"].includes(rel) && !ocrFile) || rel.includes("..") || !exists(join(repoDir(id), rel))) return json(res, { error: "no such artifact" }, 404);
        return sendFile(res, join(repoDir(id), rel), { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${id}-${basename(rel)}"` });
      }
      if (dm) {
        const n = +dm[1], sub = dm[2] ?? "", dep = depDir(id, n);
        if (sub === "") return json(res, deployment(id, n));
        const sl = /^log\/(locate|resolve|map|write|verify)$/.exec(sub);
        if (sl) { const f = join(dep, `${sl[1]}.log`); if (!exists(f)) return json(res, { error: "no log" }, 404); res.writeHead(200, { "content-type": "text/plain" }); return createReadStream(f).pipe(res); }
        const ss = /^stream\/(locate|resolve|map|write|verify)$/.exec(sub);
        if (ss) return stream(req, res, () => join(dep, `${ss[1]}.log`), () => running.has(jobKey({ repo: id, dep: n, job: ss[1] })));
        if (sub === "artifact") {
          const rel = url.searchParams.get("path") ?? "";
          if (!(deployment(id, n) as any).artifacts.some((a: any) => a.path === rel)) return json(res, { error: "no such artifact" }, 404);
          return sendFile(res, join(dep, rel), { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${id}-d${n}-${basename(rel)}"` });
        }
        if (sub === "locate/summary") {
          const p = join(dep, "locate", "occurrences.jsonl");
          if (!exists(p)) return json(res, { files: [], byType: {}, unresolved: [], total: 0 });
          const occ = jsonl(p), unresolved = jsonl(join(dep, "locate", "unresolved.jsonl"));
          const byType: Record<string, number> = {}, files: Record<string, any> = {};
          for (const o of occ) { byType[o.type] = (byType[o.type] ?? 0) + 1; const f = (files[o.file] ??= { file: o.file, kind: o.kind, count: 0, byType: {} }); f.count++; f.byType[o.type] = (f.byType[o.type] ?? 0) + 1; }
          return json(res, { total: occ.length, byType, files: Object.values(files).sort((a: any, b: any) => b.count - a.count), unresolved: unresolved.slice(0, 50).map((u) => ({ file: u.file, line: u.line ?? null, page: u.page ?? null, text: u.text, type: u.type })), unresolvedTotal: unresolved.length });
        }
        if (sub === "resolve/summary") {
          const d = join(dep, "resolve");
          if (!exists(join(d, "dates.json"))) return json(res, { flags: [], dates: null });
          const dates = exists(join(d, "dates.json")) ? readJson(join(d, "dates.json")) : null;
          return json(res, { flags: jsonl(join(d, "flags.jsonl")), dates: dates && { parsed: Object.keys(dates.texts).length, occurrences: Object.values(dates.texts).reduce((a: number, t: any) => a + t.n, 0), unparsed: dates.unparsed } });
        }
        if (sub === "map/summary") { const d = join(dep, "map"); return json(res, exists(join(d, "map.json")) ? { map: readJson(join(d, "map.json")), flags: jsonl(join(d, "flags.jsonl")) } : { map: null, flags: [] }); }
        if (sub === "write/summary") { const d = join(dep, "write"); return json(res, exists(join(d, "summary.json")) ? { summary: readJson(join(d, "summary.json")), flags: jsonl(join(d, "flags.jsonl")) } : { summary: null, flags: [] }); }
        if (sub === "verify/summary") { const d = join(dep, "verify"); return json(res, exists(join(d, "checks.json")) ? { checks: readJson(join(d, "checks.json")), findings: jsonl(join(d, "findings.jsonl")) } : { checks: null, findings: [] }); }
      }
      return json(res, { error: "not found" }, 404);
    }
    if (req.method === "POST") {
      const by = USER;
      const jm = /^(survey|ocr|estimate)\/(count|run)$/.exec(op);
      if (jm) { if (jm[1] === "ocr" && jm[2] === "count") return json(res, { error: "ocr is free and local, nothing to count" }, 400); enqueue(id, jm[1] as RepoJob, jm[2] as Mode, by); return json(res, repo(id)); }
      if (op === "approve") {
        if (repo(id, true).frozen) return json(res, { error: "frozen while a deployment is running or queued" }, 409);
        const note = (await readBody(req)).toString("utf8");
        const c = spawn("node", ["engine/survey/approve.ts", surveyPath(id), `--by=${by}`, note], { cwd: ENGINE_DIR });
        let err = ""; c.stderr.on("data", (b) => (err += b));
        await new Promise<void>((ok, fail) => c.on("close", (code) => (code === 0 ? ok() : fail(new Error(err.split("\n").find((l) => /Error/.test(l)) ?? `approve exit ${code}`)))));
        audit(by, "approve", { repo: id, data: { note } });
        const r = repo(id, true);
        try { if (r.scans && r.ocr.state !== "done" && r.ocr.state !== "running" && r.ocr.state !== "queued") enqueue(id, "ocr", "run", by); } catch (e) { console.error("ocr after approve", (e as Error).message); }
        try { if (!exists(join(repoDir(id), "estimate.queued")) && !running.has(jobKey({ repo: id, dep: null, job: "estimate" }))) enqueue(id, "estimate", "count", by); } catch (e) { console.error("estimate after approve", (e as Error).message); }
        return json(res, repo(id));
      }
      if (op === "policy") {
        if (repo(id, true).frozen) return json(res, { error: "frozen while a deployment is running or queued" }, 409);
        const b = JSON.parse((await readBody(req)).toString("utf8"));
        const tpl = b.template ? templates().find((t) => t.name === b.template) : null;
        if (b.template && !tpl) return json(res, { error: `no policy template named ${b.template}` }, 400);
        const policy = { values: validPolicy(tpl ?? b), source: tpl ? `template:${tpl.name}` : "custom", edited: { by, at: new Date().toISOString() } };
        writeFileSync(join(repoDir(id), "policy.json"), JSON.stringify(policy, null, 1));
        if (exists(surveyPath(id))) {
          const doc = readJson(surveyPath(id));
          doc.policy = { source: policy.source, values: policy.values };
          doc.approved = false;
          doc.edits = [...(doc.edits ?? []), { at: new Date().toISOString(), by, fields: ["policy"] }];
          writeFileSync(surveyPath(id), JSON.stringify(doc, null, 1));
        }
        audit(by, "edit policy", { repo: id, data: { source: policy.source } });
        return json(res, repo(id));
      }
      if (op === "edit") {
        if (repo(id, true).frozen) return json(res, { error: "frozen while a deployment is running or queued" }, 409);
        const doc = readJson(surveyPath(id));
        const edit = JSON.parse((await readBody(req)).toString("utf8"));
        if (typeof edit.notes === "string") doc.notes = edit.notes;
        if (Array.isArray(edit.groups)) for (const g of edit.groups) { const t = doc.groups.find((x: any) => x.glob === g.glob); if (t) { t.fate = g.fate; t.phi_expected = Boolean(g.phi_expected); } }
        if (typeof edit.subjects === "string") doc.subjects = edit.subjects;
        doc.approved = false;
        doc.edits = [...(doc.edits ?? []), { at: new Date().toISOString(), by, fields: Object.keys(edit) }];
        writeFileSync(surveyPath(id), JSON.stringify(doc, null, 1));
        audit(by, "edit survey", { repo: id, data: { fields: Object.keys(edit) } });
        return json(res, repo(id));
      }
      if (op === "deploy") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const n = deploy(id, by, body.from ?? null, body.policy ?? null);
        return json(res, deployment(id, n));
      }
      if (op === "delete") {
        const r = repo(id, true);
        if (r.frozen || [...running.values()].some((x) => x.job.repo === id)) return json(res, { error: "repo is busy" }, 409);
        audit(by, "delete", { repo: id, name: r.name, data: { cost: r.cost, deployments: r.deployments } });
        rmSync(repoDir(id), { recursive: true, force: true });
        sizes.delete(id);
        return json(res, { deleted: id });
      }
      if (dm && dm[2] === "stop") { stop(id, +dm[1], by); return json(res, deployment(id, +dm[1])); }
      if (dm && dm[2] === "verify") { requestVerify(id, +dm[1], by); return json(res, deployment(id, +dm[1])); }
    }
    return json(res, { error: "not found" }, 404);
  } catch (e) {
    return json(res, { error: (e as Error).message }, 400);
  }
}).listen(PORT, HOST, () => console.log(`Obliviate: http://${HOST}:${PORT}  repos in ${REPOS}  engine ${ENGINE_DIR}  user ${USER}, ${PASSWORD ? "password login" : "no login"}  cap ${MAX_RUNNING}`));
