export type Fake = { text: string; fake: string };
type Shape = { offset: number; length: number; byText: Map<string, Fake[]> };

const TOKEN = /\p{L}+|\p{N}+/gu;
const FIRST = /\p{L}+|\p{N}+/u;
const EXT = /\.[A-Za-z0-9]{1,5}$/;
const MAX_BYTES = 255;
const classOf = (c: string | undefined) => (c === undefined ? "" : /\p{L}/u.test(c) ? "L" : /\p{N}/u.test(c) ? "N" : "");
const codePointAt = (s: string, i: number) => (i < s.length ? String.fromCodePoint(s.codePointAt(i)!) : undefined);

const titled = (s: string) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
const recase = (fake: string, like: string) => {
  if (like !== like.toLowerCase() && like === like.toUpperCase()) return fake.toUpperCase();
  if (like !== like.toUpperCase() && like === like.toLowerCase()) return fake.toLowerCase();
  if (like === titled(like)) return titled(fake);
  return fake;
};

export const fakesOf = (map: { values?: { text: string; fake: string | null }[]; dates?: { text: string; new: string | null }[] }): Fake[] =>
  [
    ...(map.values ?? []).map((v) => ({ text: v.text, fake: v.fake })),
    ...(map.dates ?? []).map((d) => ({ text: d.text, fake: d.new === null ? null : recase(d.new, d.text) })),
  ]
    .filter((f): f is Fake => typeof f.fake === "string" && f.fake !== "" && f.text.trim().length > 2 && FIRST.test(f.text))
    .map((f) => ({ text: f.text, fake: f.fake.replace(/[/\\]/g, "-") }))
    .filter((f) => f.fake !== f.text);

export const renamer = (fakes: Fake[]) => {
  const index = new Map<string, Map<string, Shape>>();
  for (const f of fakes) {
    const text = f.text.normalize("NFC"), lower = text.toLowerCase();
    if (lower.length !== text.length) continue;
    const first = FIRST.exec(text)!;
    const key = first[0].toLowerCase(), id = `${first.index}:${text.length}`;
    const shapes = index.get(key) ?? new Map<string, Shape>();
    const shape = shapes.get(id) ?? { offset: first.index, length: text.length, byText: new Map() };
    shape.byText.set(lower, [...(shape.byText.get(lower) ?? []), { text, fake: f.fake.normalize("NFC") }]);
    shapes.set(id, shape);
    index.set(key, shapes);
  }
  return (name: string): string => {
    const s = name.normalize("NFC");
    const hits: { start: number; end: number; forms: Fake[] }[] = [];
    for (const t of s.matchAll(TOKEN)) {
      for (const shape of index.get(t[0].toLowerCase())?.values() ?? []) {
        const start = t.index! - shape.offset, end = start + shape.length;
        if (start < 0 || end > s.length) continue;
        const forms = shape.byText.get(s.slice(start, end).toLowerCase());
        if (!forms) continue;
        const after = classOf(codePointAt(s, end));
        if (after && after === classOf([...s.slice(start, end)].at(-1))) continue;
        hits.push({ start, end, forms });
      }
    }
    const kept: typeof hits = [];
    for (const h of hits.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)) if (!kept.some((k) => h.start < k.end && k.start < h.end)) kept.push(h);
    if (!kept.length) return name;
    let out = s;
    for (const h of kept.sort((a, b) => b.start - a.start)) {
      const like = s.slice(h.start, h.end);
      const fake = h.forms.find((f) => f.text === like)?.fake ?? recase(h.forms[0].fake, like);
      out = out.slice(0, h.start) + fake + out.slice(h.end);
    }
    return out === s ? name : out;
  };
};

type Node = { dirs: Map<string, Node>; files: string[] };

const fit = (stem: string, tail: string) => {
  const cps = [...stem];
  while (cps.length && Buffer.byteLength(cps.join("") + tail) > MAX_BYTES) cps.pop();
  return cps.join("") + tail;
};
const sameKey = (name: string) => name.normalize("NFC").toLowerCase();

export const renamePaths = (paths: string[], fakes: Fake[], keep: Set<string> = new Set()) => {
  const rename = renamer(fakes);
  const root: Node = { dirs: new Map(), files: [] };
  for (const p of paths) {
    const parts = p.split("/");
    let node = root;
    for (const d of parts.slice(0, -1)) {
      if (!node.dirs.has(d)) node.dirs.set(d, { dirs: new Map(), files: [] });
      node = node.dirs.get(d)!;
    }
    node.files.push(parts[parts.length - 1]);
  }
  const renamed = new Map<string, string>(), apart: string[] = [];
  const walk = (node: Node, from: string, to: string) => {
    const children = [...[...node.dirs.keys()].map((name) => ({ name, file: false })), ...node.files.map((name) => ({ name, file: true }))].map((c) => {
      const ext = c.file ? c.name.match(EXT)?.[0] ?? "" : "", stem = c.name.slice(0, c.name.length - ext.length);
      const swapped = keep.has(from + c.name) ? stem : rename(stem);
      return { ...c, stem: swapped, ext, next: swapped === stem ? c.name : fit(swapped, ext) };
    }).sort((a, b) => Number(a.next !== a.name) - Number(b.next !== b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const taken = new Set<string>();
    for (const c of children) {
      let next = c.next;
      if (next !== c.name) for (let n = 2; taken.has(sameKey(next)); n++) next = fit(c.stem, `-${n}${c.ext}`);
      if (next !== c.next) apart.push(to + next);
      taken.add(sameKey(next));
      if (c.file) renamed.set(from + c.name, to + next);
      else walk(node.dirs.get(c.name)!, `${from}${c.name}/`, `${to}${next}/`);
    }
  };
  walk(root, "", "");
  return { renamed, apart };
};
