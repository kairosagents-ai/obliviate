import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { render, shiftDay, shiftMonths } from "./dates.ts";

const assets = join(dirname(fileURLToPath(import.meta.url)), "..", "assets");
const FIRST: Record<string, [number, number]> = JSON.parse(readFileSync(join(assets, "first-names.json"), "utf8"));
const SURNAMES: [string, number][] = JSON.parse(readFileSync(join(assets, "surnames.json"), "utf8"));
const FAMILIES: Record<string, string[]> = JSON.parse(readFileSync(join(assets, "nicknames.json"), "utf8"));

export type Options = { firstLetter?: boolean; precision?: "shift" | "month" | "year"; avoid?: Set<string>; zips?: Map<string, string> };
const avoiding = (opts: Options, text: string, make: (salt: string) => string) => {
  let fake = make("");
  for (let salt = 1; opts.avoid && opts.avoid.has(fake.toLowerCase()) && fake.toLowerCase() !== text.trim().toLowerCase() && salt <= 8; salt++) fake = make(String(salt));
  return fake;
};
export type Gender = "f" | "m" | "u";

const hmac = (secret: string, ...parts: string[]) => createHmac("sha256", secret).update(parts.join("\u0000")).digest();
const pick = <T,>(list: T[], h: Buffer, at = 0) => list[h.readUInt32BE(at) % list.length];
const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

export const phonetic = (s: string) => {
  let t = letters(s);
  if (!t) return "";
  t = t.replace(/^(kn|gn|pn|wr)/, (m) => m[1]).replace(/^x/, "s").replace(/^wh/, "w");
  const head = t[0];
  let body = t.slice(1).replace(/ph/g, "f").replace(/sch/g, "sk").replace(/th/g, "t").replace(/ck/g, "k").replace(/gh/g, "").replace(/c(?=[eiy])/g, "s").replace(/c/g, "k").replace(/q/g, "k").replace(/x/g, "ks").replace(/z/g, "s").replace(/dg/g, "j").replace(/[aeiouyhw]/g, "");
  body = (head + body).replace(/(.)\1+/g, "$1").slice(1);
  return head + body.slice(0, 5);
};

const casing = (model: string, s: string) => {
  const core = model.replace(/[^A-Za-z]/g, "");
  if (core.length > 1 && core === core.toUpperCase()) return s.toUpperCase();
  if (core === core.toLowerCase()) return s.toLowerCase();
  return s.replace(/(^|[-' ])([a-z])/g, (_, p, c) => p + c.toUpperCase());
};

export const genderOf = (name: string): Gender => { const w = FIRST[letters(name)]; if (!w) return "u"; const t = w[0] + w[1]; return w[0] / t >= 0.9 ? "f" : w[1] / t >= 0.9 ? "m" : "u"; };
const firstByGender: Record<Gender, string[]> = { f: [], m: [], u: [] };
for (const name of Object.keys(FIRST)) firstByGender[genderOf(name)].push(name);
const firstByKey = new Map<string, string[]>();
for (const name of Object.keys(FIRST)) { const k = phonetic(name); firstByKey.set(k, [...(firstByKey.get(k) ?? []), name]); }
const surnameByKey = new Map<string, string[]>();
for (const [name] of SURNAMES) { const k = phonetic(name); surnameByKey.set(k, [...(surnameByKey.get(k) ?? []), name.toLowerCase()]); }
const surnameList = SURNAMES.map(([n]) => n.toLowerCase());
const nickHeads = new Map<string, string[]>();
for (const [head, nicks] of Object.entries(FAMILIES)) for (const n of nicks) nickHeads.set(n, [...(nickHeads.get(n) ?? []), head]);
const weight = (n: string) => { const w = FIRST[n]; return w ? w[0] + w[1] : 0; };
const byWeight = (a: string, b: string) => weight(b) - weight(a) || a.localeCompare(b);
const FAKE_FAMILIES: Record<string, string[]> = {};
for (const h of Object.keys(FAMILIES)) {
  if (!FIRST[h] || h.length < 5) continue;
  const members = FAMILIES[h].filter((n) => FIRST[n] && n !== h && weight(n) < weight(h) && phonetic(n) !== phonetic(h) && n.length >= 3).sort(byWeight);
  if (members.length >= 2) FAKE_FAMILIES[h] = members;
}
const fakeHeadsByGender: Record<Gender, string[]> = { f: [], m: [], u: [] };
for (const h of Object.keys(FAKE_FAMILIES)) fakeHeadsByGender[genderOf(h)].push(h);
const nickForm = (head: string, role: number) => {
  const real = FAKE_FAMILIES[head] ?? [];
  if (role <= real.length) return real[role - 1];
  const stem = head.slice(0, head.length >= 7 ? 4 : 3);
  const forms = [`${stem}y`, `${stem}ie`, stem, `${stem}o`, `${stem}ey`];
  return forms[(role - 1 - real.length) % forms.length];
};

const neighbours = (n: string) => [...new Set([n, ...(FAMILIES[n] ?? []), ...(nickHeads.get(n) ?? [])])].filter((x) => FIRST[x]);
const headOf = (n: string) => { let h = n; for (let i = 0; i < 3; i++) { const next = [...neighbours(h)].sort(byWeight)[0]; if (!next || next === h) break; h = next; } return h; };
export const familyOf = (name: string): { head: string; role: number; spellingOf: string } | null => {
  const n = letters(name);
  if (!FIRST[n] && !nickHeads.has(n) && !FAMILIES[n]) return null;
  const head = headOf(n);
  if (head === n) return neighbours(n).length >= 2 ? { head, role: 0, spellingOf: n } : null;
  if (phonetic(head) === phonetic(n)) return { head, role: 0, spellingOf: head };
  const members = (FAMILIES[head] ?? []).filter((m) => FIRST[m] && m !== head).sort(byWeight);
  const first = members.includes(n) ? n : members.find((m) => phonetic(m) === phonetic(n)) ?? null;
  return first === null ? null : { head, role: 1 + members.indexOf(first), spellingOf: first };
};

const commonSpelling = (candidates: string[] | undefined, w: (n: string) => number) => (candidates ? [...candidates].sort((a, b) => w(b) - w(a) || a.localeCompare(b))[0] : undefined);
const VOWELS = "aeiou", CONSONANTS = "bcdfghjklmnprstvwz";
const perturb = (base: string, real: string, common: string, h: Buffer) => {
  if (letters(real) === common) return base;
  const delta = letters(real).length - common.length;
  const i = Math.min(base.length - 1, 2 + (h.readUInt32BE(0) % Math.max(1, base.length - 2)));
  if (delta > 0) return base.slice(0, i) + base[i - 1] + base.slice(i);
  if (delta < 0 && base.length > 3) {
    const doubled = [...base].map((c, k) => (k > 0 && base[k - 1] === c ? k : -1)).filter((k) => k > 0);
    const clusters = [...base].map((c, k) => (k > 0 && !VOWELS.includes(c) && !VOWELS.includes(base[k - 1]) ? k : -1)).filter((k) => k > 0);
    const spots = [...new Set([...doubled, ...clusters, base.length - 1, ...Array.from({ length: base.length - 1 }, (_, k) => k + 1)])];
    const at = spots[h.readUInt32BE(4) % Math.min(spots.length, Math.max(2, doubled.length + clusters.length + 1))];
    return base.slice(0, at) + base.slice(at + 1);
  }
  const ch = base[i], pool = VOWELS.includes(ch) ? VOWELS : CONSONANTS;
  const alt = pool.replace(ch, "");
  return base.slice(0, i) + alt[h.readUInt32BE(8) % alt.length] + base.slice(i + 1);
};

export const fakeFirst = (secret: string, text: string, opts: Options = {}): string => {
  const raw = text.trim(), n = letters(raw);
  if (!n) return text;
  if (n.length === 1) return opts.firstLetter === false ? casing(raw, raw.replace(/[A-Za-z]/, pick("abcdefghijklmnopqrstuvwxyz".split(""), hmac(secret, "initial", n)))) : text;
  const fam = familyOf(raw);
  const keepLetter = opts.firstLetter !== false;
  return casing(raw, avoiding(opts, raw, (salt) => {
    let fake: string | null = null;
    if (fam) {
      const g = genderOf(fam.head);
      let pool = (fakeHeadsByGender[g].length ? fakeHeadsByGender[g] : Object.keys(FAKE_FAMILIES)).filter((x) => x !== fam.head && phonetic(x) !== phonetic(fam.head));
      if (keepLetter) {
        const same = pool.filter((x) => x[0] === fam.head[0]);
        pool = same.length >= 20 ? same : (firstByGender[g].length ? firstByGender[g] : Object.keys(FIRST)).filter((x) => x[0] === fam.head[0] && x.length >= 5 && phonetic(x) !== phonetic(fam.head));
      }
      const fakeHead = pick(pool, hmac(secret, "family", fam.head, salt));
      const member = fam.role === 0 ? fakeHead : nickForm(fakeHead, fam.role);
      fake = perturb(member, raw, fam.spellingOf, hmac(secret, "perturb", fam.spellingOf, n));
    }
    if (fake === null) {
      const key = phonetic(raw), g = genderOf(raw);
      let pool = (firstByGender[g].length ? firstByGender[g] : Object.keys(FIRST)).filter((x) => phonetic(x) !== key);
      if (keepLetter) { const same = pool.filter((x) => x[0] === n[0]); if (same.length) pool = same; }
      const base = pick(pool, hmac(secret, "first", key, salt)), common = commonSpelling(firstByKey.get(key), weight) ?? n;
      fake = perturb(base, raw, common, hmac(secret, "perturb", common, n));
    }
    if (letters(fake) === n) fake = perturb(fake, fake + "x", fake, hmac(secret, "perturb", "self", n));
    return fake;
  }));
};

export const fakeLast = (secret: string, text: string, opts: Options = {}): string => {
  const parts = text.trim().split(/([-' ]+)/);
  return parts.map((p, i) => {
    if (i % 2 === 1 || !letters(p)) return p;
    const n = letters(p);
    if (n.length === 1) return p;
    return casing(p, avoiding(opts, p, (salt) => {
      const key = phonetic(p), h = hmac(secret, "surname", key, salt);
      let base = pick(surnameList, h);
      if (phonetic(base) === key) base = surnameList[(surnameList.indexOf(base) + 1 + (h.readUInt32BE(4) % 1000)) % surnameList.length];
      const common = commonSpelling(surnameByKey.get(key), (x) => SURNAMES.length - surnameList.indexOf(x)) ?? n;
      return perturb(base, p, common, hmac(secret, "perturb", common, n));
    }));
  }).join("");
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE = /^\(?\d{3}\)?[-. ]?\d{3}[-. ]?\d{4}$|^1[-. ]?\(?\d{3}\)?[-. ]?\d{3}[-. ]?\d{4}$/;
const CROCK = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const coreOf = (text: string) => text.trim().replace(/[^0-9a-z]/gi, "").toLowerCase();
const renderLike = (text: string, fakeCore: string) => {
  const t = text.trim(), upper = !/[a-z]/.test(t);
  let q = 0;
  return [...t].map((ch) => { if (!/[0-9a-z]/i.test(ch)) return ch; const f = fakeCore[q++] ?? ""; return /[A-Z]/.test(ch) || upper ? f.toUpperCase() : f; }).join("");
};
const PERSON_CODE = /-\d{2}$/;
const fakeCore = (secret: string, text: string): string => {
  const t = text.trim(), core = coreOf(t);
  if (!core) return core;
  const phone = PHONE.test(t.replace(/^\+/, ""));
  if (PERSON_CODE.test(t) && core.length >= 10 && !phone) return fakeCore(secret, t.replace(PERSON_CODE, "")) + core.slice(-2);
  if (!phone && /^[a-z]{0,4}\d{11,}$/.test(core) && core.slice(-2) <= "09") return fakeCore(secret, core.slice(0, -2)) + core.slice(-2);
  const letterPrefix = /^[a-z]{1,4}\d+$/.test(core) ? core.replace(/\d+$/, "").length : 0;
  const masks = new Set<number>();
  for (const m of core.matchAll(/x{2,}|\*{2,}|#{2,}/g)) for (let i = 0; i < m[0].length; i++) masks.add(m.index! + i);
  const uuid = UUID.test(t), hex = uuid || (/^[0-9a-f]+$/.test(core) && /[a-f]/.test(core) && core.length >= 8 && !/^[a-z]{1,4}[0-9]+$/.test(core)), ulid = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(t.toUpperCase()) && /[A-Z]/i.test(t);
  const digits10 = core.replace(/\D/g, "").length;
  const exchangeAt = digits10 === 11 ? 4 : 3, keep555 = phone && core.slice(exchangeAt, exchangeAt + 3) === "555";
  const classOf = (ch: string) => (hex ? "hex" : ulid ? "ulid" : /[0-9]/.test(ch) ? "digit" : "letter");
  const shift = (ch: string, alphabet: string, k: number, keepNonZero = false) => {
    const at = alphabet.indexOf(ch);
    if (keepNonZero) return alphabet[1 + ((at - 1 + k) % (alphabet.length - 1))];
    return alphabet[(at + k) % alphabet.length];
  };
  let d = 0, runStart = 0;
  const out = [...core].map((ch, i) => {
    if (i > 0 && classOf(ch) !== classOf(core[i - 1])) runStart = i;
    const k = hmac(secret, "id", classOf(ch), core.slice(runStart, i))[0];
    if (i < letterPrefix || masks.has(i)) return ch;
    if (uuid && (i === 12 || i === 16)) return ch;
    if (ulid) return i === 0 ? String(k % 8) : CROCK[k % 32].toLowerCase();
    if (phone && d < exchangeAt) { d++; return ch; }
    if (phone && keep555 && d < exchangeAt + 3) { d++; return ch; }
    if (phone && d === exchangeAt) { d++; return String(2 + (k % 8)); }
    if (hex) return /[0-9]/.test(ch) ? shift(ch, "0123456789", k) : shift(ch, "abcdef", k);
    if (/[0-9]/.test(ch)) { if (phone) d++; return shift(ch, "0123456789", k, i === runStart && ch !== "0" && !phone); }
    return shift(ch, "abcdefghijklmnopqrstuvwxyz", k);
  }).join("");
  return out;
};
export const fakeId = (secret: string, text: string): string => renderLike(text, fakeCore(secret, text));

const ZIP3_RANGES: Record<string, string> = { AL: "350-369", AK: "995-999", AZ: "850-865", AR: "716-729", CA: "900-961", CO: "800-816", CT: "060-069", DE: "197-199", DC: "200,202-205,569", FL: "320-339,341-349", GA: "300-319,398-399", HI: "967-968", ID: "832-838", IL: "600-629", IN: "460-479", IA: "500-528", KS: "660-679", KY: "400-427", LA: "700-714", ME: "039-049", MD: "206-219", MA: "010-027,055", MI: "480-499", MN: "550-567", MS: "386-397", MO: "630-658", MT: "590-599", NE: "680-693", NV: "889-898", NH: "030-038", NJ: "070-089", NM: "870-884", NY: "005,100-149", NC: "270-289", ND: "580-588", OH: "430-459", OK: "730-732,734-749", OR: "970-979", PA: "150-196", PR: "006-007,009", RI: "028-029", SC: "290-299", SD: "570-577", TN: "370-385", TX: "733,750-799,885", UT: "840-847", VT: "050-054,056-059", VA: "201,220-246", WA: "980-994", WV: "247-268", WI: "530-549", WY: "820-831" };
const ZIP3_STATE = new Map<string, string[]>(Object.values(ZIP3_RANGES).flatMap((ranges) => {
  const all = ranges.split(",").flatMap((r) => { const [a, b = a] = r.split("-").map(Number); return Array.from({ length: b - a + 1 }, (_, i) => String(a + i).padStart(3, "0")); });
  return all.map((z) => [z, all] as [string, string[]]);
}));
export const ZIP = /^\(?\d{5}(-?\d{4})?\)?[.,;]?$/;
export const zip5Of = (text: string) => text.replace(/\D/g, "").slice(0, 5);
export const fakeZips = (secret: string, zips: string[], avoid: Set<string> = new Set()): Map<string, string> => {
  const reals = new Set(zips.map(zip5Of).filter((z) => ZIP3_STATE.has(z.slice(0, 3))));
  const taken = new Set([...reals, ...avoid]), out = new Map<string, string>();
  for (const z of [...reals].sort()) {
    const prefixes = ZIP3_STATE.get(z.slice(0, 3))!, n = prefixes.length * 100;
    const at = (i: number) => prefixes[Math.floor(i / 100)] + String(i % 100).padStart(2, "0");
    let i = hmac(secret, "zip", z).readUInt32BE(0) % n, k = 0;
    for (; k < n && taken.has(at(i)); k++) i = (i + 1) % n;
    if (k === n) throw new Error(`no fake ZIP left in the state of ${z}: every one is a real value or taken`);
    taken.add(at(i));
    out.set(z, at(i));
  }
  return out;
};
export const fakeZip = (secret: string, text: string, zip: "fake" | "zip3" | "hide" = "fake", zips?: Map<string, string>): string => {
  const t = text.trim();
  if (zip === "hide") return t.replace(/[\d-]+/, "xxxxx");
  if (zip === "zip3") return t.replace(/[\d-]+/, (z) => `${z.slice(0, 3)}xx`);
  const f5 = (zips ?? fakeZips(secret, [t])).get(zip5Of(t));
  return f5 ? renderLike(t, f5 + fakeCore(secret, t).slice(5)) : fakeId(secret, t);
};

const classSig = (core: string) => core.replace(/[0-9]/g, "9").replace(/[a-z]/g, "a");
const editScript = (a: string, b: string): { op: "sub" | "ins" | "del"; i: number; j: number }[] | null => {
  if (Math.abs(a.length - b.length) > 2) return null;
  const m = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  if (m[a.length][b.length] > 2) return null;
  const ops: { op: "sub" | "ins" | "del"; i: number; j: number }[] = [];
  for (let i = a.length, j = b.length; i > 0 || j > 0;) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && m[i][j] === m[i - 1][j - 1]) { i--; j--; continue; }
    if (i > 0 && j > 0 && m[i][j] === m[i - 1][j - 1] + 1) { ops.push({ op: "sub", i: i - 1, j: j - 1 }); i--; j--; continue; }
    if (j > 0 && m[i][j] === m[i][j - 1] + 1) { ops.push({ op: "ins", i, j: j - 1 }); j--; continue; }
    ops.push({ op: "del", i: i - 1, j }); i--;
  }
  return ops.reverse();
};
const sameClassOther = (ch: string, avoid: string, k: number) => {
  const alphabet = /[0-9]/.test(ch) ? "0123456789" : "abcdefghijklmnopqrstuvwxyz";
  const pool = alphabet.replace(avoid, "");
  return pool[k % pool.length];
};
const nonZero = (avoid: string, k: number) => { const pool = "123456789".replace(avoid, ""); return pool[k % pool.length]; };
const applyEdits = (secret: string, baseCore: string, fakeBase: string, dupCore: string, salt = ""): string => {
  const ops = editScript(baseCore, dupCore);
  if (!ops) return fakeBase;
  const swap = ops.length === 2 && ops.every((o) => o.op === "sub") && ops[1].i === ops[0].i + 1 && baseCore[ops[0].i] === dupCore[ops[1].j] && baseCore[ops[1].i] === dupCore[ops[0].j];
  const out = [...fakeBase];
  const h = hmac(secret, "edit", baseCore, dupCore + salt);
  if (swap) { const x = out[ops[0].i]; out[ops[0].i] = out[ops[1].i]; out[ops[1].i] = x; if (out[ops[0].i] === out[ops[1].i] || salt) out[ops[1].i] = sameClassOther(dupCore[ops[1].j], out[ops[1].i], h[0]); }
  else {
    let shiftBy = 0;
    ops.forEach((o, n) => {
      const k = h[n % h.length];
      if (o.op === "sub") out[o.i + shiftBy] = sameClassOther(dupCore[o.j], fakeBase[o.i], k);
      else if (o.op === "del") { out.splice(o.i + shiftBy, 1); shiftBy--; }
      else { out.splice(o.i + shiftBy, 0, sameClassOther(dupCore[o.j], "", k)); shiftBy++; }
    });
  }
  if (out[0] === "0" && dupCore[0] !== "0") out[0] = nonZero(fakeBase[0], h[h.length - 1]);
  return out.join("");
};

export const fakeIds = (secret: string, ids: { text: string; n?: number }[]): Map<string, string> => {
  const byCore = new Map<string, { text: string; n: number }>();
  for (const id of ids) { const c = coreOf(id.text); if (!c) continue; const prev = byCore.get(c); byCore.set(c, { text: prev?.text ?? id.text.trim(), n: (prev?.n ?? 0) + (id.n ?? 1) }); }
  const cores = [...byCore.keys()].sort((a, b) => byCore.get(b)!.n - byCore.get(a)!.n || a.length - b.length || a.localeCompare(b));
  const fakes = new Map<string, string>();
  const blocks = new Map<string, string[]>();
  for (const c of cores) { const key = `${classSig(c).slice(0, 1)}|${c.length}`; blocks.set(key, [...(blocks.get(key) ?? []), c]); }
  const neighbours = (c: string) => { const sig = classSig(c).slice(0, 1); const out: string[] = []; for (const len of [c.length - 2, c.length - 1, c.length, c.length + 1, c.length + 2]) for (const o of blocks.get(`${sig}|${len}`) ?? []) if (o !== c) out.push(o); return out; };
  const used = new Set<string>();
  const fresh = (make: (salt: string) => string) => { let f = make(""); for (let s = 1; (used.has(f) || byCore.has(f)) && s <= 8; s++) f = make(String(s)); used.add(f); return f; };
  for (const c of cores) {
    const base2 = c.length > 6 && /\d{2}$/.test(c) ? c.slice(0, -2) : null;
    if (base2 && byCore.has(base2)) { const f = (fakes.get(base2) ?? fakeCore(secret, byCore.get(base2)!.text)) + c.slice(-2); used.add(f); fakes.set(c, f); continue; }
    const near = neighbours(c).filter((o) => fakes.has(o) && !(o.length > 6 && o.slice(0, -2) === c) && editScript(o, c) !== null);
    if (near.length && !PERSON_CODE.test(byCore.get(c)!.text)) { fakes.set(c, fresh((s) => applyEdits(secret, near[0], fakes.get(near[0])!, c, s))); continue; }
    fakes.set(c, fresh((s) => fakeCore(s ? `${secret}#${s}` : secret, byCore.get(c)!.text)));
  }
  return new Map([...byCore.entries()].map(([c, v]) => [c, renderLike(v.text, fakes.get(c)!)]));
};
export const fakeIdIn = (fakes: Map<string, string>, secret: string, text: string) => { const f = fakes.get(coreOf(text)); return f ? renderLike(text, coreOf(f)) : fakeId(secret, text); };

export const offsetDays = (secret: string, world = "") => -7 * (4 + (hmac(secret, "date-offset", world).readUInt32BE(0) % 101));
export const offsetMonths = (secret: string, world = "") => -(1 + (hmac(secret, "date-offset-months", world).readUInt32BE(0) % 24));
export type DateUnit = "weeks" | "months";
export const fakeDay = (secret: string, day: string, opts: { world?: string; unit?: DateUnit } = {}): string => (opts.unit === "months" ? shiftMonths(day, offsetMonths(secret, opts.world ?? "")) : shiftDay(day, offsetDays(secret, opts.world ?? "")));
export const fakeDate = (secret: string, day: string, format: string, opts: Options & { world?: string; unit?: DateUnit } = {}): string => {
  const shifted = fakeDay(secret, day, opts);
  if (opts.precision === "year") return shifted.slice(0, 4);
  if (opts.precision === "month") return `${shifted.slice(5, 7)}/${shifted.slice(0, 4)}`;
  return render(shifted, format);
};

export const fakeName = (secret: string, part: "first" | "middle" | "last" | null, text: string, opts: Options = {}) => {
  if (part === "last") return fakeLast(secret, text, opts);
  if (part === "first" || part === "middle") return fakeFirst(secret, text, opts);
  const words = text.trim().split(/(\s+)/);
  const names = words.filter((w, i) => i % 2 === 0 && letters(w));
  return words.map((w, i) => (i % 2 === 1 || !letters(w) ? w : w === names[names.length - 1] && names.length > 1 ? fakeLast(secret, w, opts) : fakeFirst(secret, w, opts))).join("");
};

const KIND_WORDS = new Set(["medical", "medicine", "clinic", "clinics", "hospital", "hospitals", "pharmacy", "imaging", "center", "centre", "centers", "associates", "group", "health", "healthcare", "neurology", "family", "therapy", "physical", "services", "insurance", "laboratory", "laboratories", "labs", "lab", "radiology", "oncology", "cardiology", "urgent", "care", "specialists", "partners", "practice", "physicians", "surgical", "surgery", "dental", "vision", "wellness", "rehabilitation", "rehab", "pt", "ot", "diagnostic", "diagnostics", "university", "regional", "community", "memorial", "county", "children", "childrens", "women", "womens", "veterans", "department", "dept", "office", "offices", "llc", "inc", "pc", "pa", "ltd", "co", "corp", "md", "do", "of", "the", "and", "for", "at", "in", "on", "&", "north", "south", "east", "west", "central", "new"]);
const STREET_WORDS = new Set(["st", "street", "ave", "avenue", "rd", "road", "blvd", "boulevard", "dr", "drive", "ln", "lane", "ct", "court", "way", "pl", "place", "pkwy", "parkway", "hwy", "highway", "cir", "circle", "ter", "terrace", "trl", "trail", "suite", "ste", "apt", "unit", "bldg", "floor", "fl", "po", "box", "n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west"]);
const STATES = new Set(["al", "ak", "az", "ar", "ca", "co", "ct", "de", "fl", "ga", "hi", "id", "il", "in", "ia", "ks", "ky", "la", "me", "md", "ma", "mi", "mn", "ms", "mo", "mt", "ne", "nv", "nh", "nj", "nm", "ny", "nc", "nd", "oh", "ok", "or", "pa", "ri", "sc", "sd", "tn", "tx", "ut", "vt", "va", "wa", "wv", "wi", "wy", "dc"]);
const fakeWords = (secret: string, token: string, keep: (run: string) => boolean, opts: Options = {}) => token.split(/([^A-Za-z0-9]+)/).map((run, i) => (i % 2 === 1 || !run || keep(run.toLowerCase()) ? run : fakeLast(secret, run, opts))).join("");
export const fakeOrg = (secret: string, text: string, opts: Options = {}): string => text.trim().split(/(\s+)/).map((w, i) => (i % 2 === 1 ? w : /\d/.test(w) ? fakeId(secret, w) : fakeWords(secret, w, (n) => KIND_WORDS.has(n), opts))).join("");
export const fakePlace = (secret: string, text: string, zip: "fake" | "zip3" | "hide" = "fake", opts: Options = {}): string => text.trim().split(/(\s+)/).map((w, i) => {
  if (i % 2 === 1) return w;
  if (ZIP.test(w)) return fakeZip(secret, w, zip, opts.zips);
  if (/\d/.test(w)) return fakeId(secret, w);
  return fakeWords(secret, w, (n) => STREET_WORDS.has(n) || (STATES.has(n) && n.length === 2), opts);
}).join("");
export const fakeOther = (secret: string, text: string, opts: Options = {}): string => (/\d/.test(text) && !/\s/.test(text.trim()) ? fakeId(secret, text) : fakeOrg(secret, text, opts));
export const fakeAny = (secret: string, type: string, part: string | null, text: string, opts: Options & { zip?: "fake" | "zip3" | "hide" } = {}): string => {
  const t = text.trim();
  if (/\d/.test(t) && !/\s/.test(t)) return fakeId(secret, t);
  if (type === "name") return fakeName(secret, part as any, t, opts);
  if (type === "place") return fakePlace(secret, t, opts.zip, opts);
  if (type === "org") return fakeOrg(secret, t, opts);
  if (type === "id") return fakeId(secret, t);
  return fakeOther(secret, t, opts);
};
