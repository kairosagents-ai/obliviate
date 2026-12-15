import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type Event = { at?: string; by?: string | null; kind: string; repo?: string | null; name?: string | null; dep?: number | null; stage?: string | null; mode?: string | null; cost?: number; exit?: number | null; data?: object | null };

export const openDb = (path: string) => {
  const db = new DatabaseSync(path);
  db.exec(`
    pragma journal_mode = wal;
    create table if not exists events (
      id integer primary key,
      at text not null,
      by text,
      kind text not null,
      repo text,
      name text,
      dep integer,
      stage text,
      mode text,
      cost real not null default 0,
      exit integer,
      data text
    );
    create index if not exists events_repo on events(repo, dep);
    create index if not exists events_at on events(at);
  `);
  const ins = db.prepare("insert into events (at, by, kind, repo, name, dep, stage, mode, cost, exit, data) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const record = (e: Event) => ins.run(e.at ?? new Date().toISOString(), e.by ?? null, e.kind, e.repo ?? null, e.name ?? null, e.dep ?? null, e.stage ?? null, e.mode ?? null, e.cost ?? 0, e.exit ?? null, e.data ? JSON.stringify(e.data) : null);
  const costs = (repo?: string, dep?: number | null) => db.prepare(`select repo, dep, stage, by, at, cost from events where cost > 0${repo ? " and repo = ?" : ""}${dep !== undefined ? " and dep is ?" : ""}`).all(...([repo, dep].filter((x) => x !== undefined) as any[])) as { repo: string; dep: number | null; stage: string; by: string; at: string; cost: number }[];
  const history = (repo: string) => db.prepare("select at, by, kind, dep, stage, mode, cost, exit, data from events where repo = ? order by id desc limit 200").all(repo) as any[];
  const recent = (days: number) => db.prepare("select at, by, repo, dep, stage, cost from events where cost > 0 and at >= ? order by at").all(new Date(Date.now() - days * 86400_000).toISOString()) as any[];
  const totals = () => db.prepare("select count(distinct repo) repos, count(case when kind = 'deploy' then 1 end) deployments, round(sum(cost), 2) cost from events").get() as any;
  const byUser = (since: string) => db.prepare("select by, round(sum(cost), 2) cost, count(case when kind = 'deploy' then 1 end) deployments from events where at >= ? group by by order by cost desc").all(since) as any[];
  const clear = () => db.exec("delete from events");
  return { db, record, costs, history, recent, totals, byUser, clear };
};

const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const jsonl = (p: string): any[] => (existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const header = (log: string) => { const t = existsSync(log) ? readFileSync(log, "utf8") : ""; return { started: /^# started (\S+)/m.exec(t)?.[1] ?? null, ended: /^# ended (\S+)/m.exec(t)?.[1] ?? null, by: /^# by (.+)$/m.exec(t)?.[1] ?? null, exit: (() => { const m = /^\[exit (\d+)\]/m.exec(t); return m ? +m[1] : null; })(), mode: /\.ts count\b/.test(t.split("\n")[0]) ? "count" : "run" }; };
const usageCost = (base: string, stage: string) => {
  if (stage === "locate" && existsSync(join(base, "locate"))) { const sum = (d: string): number => readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? sum(join(d, e.name)) : e.name.endsWith(".usage.json") ? readJson(join(d, e.name)).cost ?? 0 : 0), 0); return sum(join(base, "locate")); }
  if (["resolve", "map", "verify"].includes(stage) && existsSync(join(base, stage, "usage.json"))) return readJson(join(base, stage, "usage.json")).cost ?? 0;
  return 0;
};

export const rebuild = (root: string, d: ReturnType<typeof openDb>) => {
  const repos = join(root, "repos");
  d.clear();
  let n = 0;
  const add = (e: Event) => { d.record(e); n++; };
  for (const id of (existsSync(repos) ? readdirSync(repos) : []).filter((x) => /^[0-9]{8}-[0-9]{6}$/.test(x)).sort()) {
    const dir = join(repos, id);
    const name = existsSync(join(dir, "name.txt")) ? readFileSync(join(dir, "name.txt"), "utf8") : id;
    const by = existsSync(join(dir, "by.txt")) ? readFileSync(join(dir, "by.txt"), "utf8") : null;
    if (existsSync(join(dir, "upload.zip"))) add({ at: statSync(join(dir, "upload.zip")).mtime.toISOString(), by, kind: "upload", repo: id, name });
    for (const job of ["survey", "ocr", "estimate"]) for (const f of readdirSync(dir).filter((x) => new RegExp(`^${job}\\.\\d+\\.log$`).test(x)).sort()) {
      const h = header(join(dir, f));
      const last = f === readdirSync(dir).filter((x) => new RegExp(`^${job}\\.\\d+\\.log$`).test(x)).sort().at(-1);
      const cost = job === "survey" && h.mode === "run" && last && existsSync(join(dir, "survey", "survey.json")) ? readJson(join(dir, "survey", "survey.json")).usage?.cost ?? 0 : 0;
      add({ at: h.ended ?? h.started ?? new Date(0).toISOString(), by: h.by ?? by, kind: job, repo: id, name, stage: job, mode: h.mode, cost, exit: h.exit });
    }
    if (existsSync(join(dir, "survey", "survey.json"))) {
      const s = readJson(join(dir, "survey", "survey.json"));
      for (const e of s.edits ?? []) add({ at: e.at, by: e.by ?? null, kind: "edit", repo: id, name, data: { fields: e.fields } });
      if (s.approval) add({ at: s.approval.at, by: s.approval.by, kind: "approve", repo: id, name, data: { note: s.approval.note } });
    }
    const deps = join(dir, "deployments");
    for (const k of (existsSync(deps) ? readdirSync(deps) : []).filter((x) => /^\d+$/.test(x)).map(Number).sort((a, b) => a - b)) {
      const dd = join(deps, String(k));
      if (!existsSync(join(dd, "deployment.json"))) continue;
      const meta = readJson(join(dd, "deployment.json"));
      add({ at: meta.started, by: meta.by, kind: "deploy", repo: id, name, dep: k, data: { from: meta.from && { deployment: meta.from.deployment, stage: meta.from.stage }, code: meta.code, survey_sha: meta.survey_sha } });
      for (const st of ["locate", "resolve", "map", "write", "verify"]) {
        const log = join(dd, `${st}.log`);
        if (!existsSync(log) || /^# copied from/.test(readFileSync(log, "utf8"))) continue;
        const h = header(log);
        if (!h.ended) continue;
        add({ at: h.ended, by: h.by ?? meta.by, kind: "stage", repo: id, name, dep: k, stage: st, mode: "run", cost: usageCost(dd, st), exit: h.exit });
      }
      if (existsSync(join(dd, "stopped.json"))) { const s = readJson(join(dd, "stopped.json")); add({ at: s.at, by: s.by, kind: "stop", repo: id, name, dep: k, stage: s.stage ?? null }); }
    }
  }
  for (const l of jsonl(join(root, "audit.jsonl.imported")).concat(jsonl(join(root, "audit.jsonl")))) if (l.what === "delete") add({ at: l.at, by: l.by, kind: "delete", repo: l.repo ?? l.id, name: l.name ?? null, cost: 0, data: { cost: l.cost } });
  return n;
};

if (process.argv[1] && process.argv[1].endsWith("db.ts")) {
  const [cmd, root] = process.argv.slice(2);
  if (cmd !== "rebuild" || !root) throw new Error("usage: db.ts rebuild <data dir>");
  const d = openDb(join(root, "state.db"));
  console.log(`rebuilt ${rebuild(root, d)} events into ${join(root, "state.db")}`);
}
