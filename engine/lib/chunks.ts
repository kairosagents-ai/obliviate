export const UNIT = 2000;
export type Unit = { label: string; line: number; col: number; text: string };
export type Doc = { id: number; file: string; lines: string[]; units: Unit[]; byKey: Map<string, Unit> };

const cut = (rest: string) => {
  if (rest.length <= UNIT) return rest.length;
  const tag = rest.lastIndexOf("><", UNIT) + 1, space = rest.lastIndexOf(" ", UNIT);
  return tag > UNIT / 2 ? tag : space > UNIT / 2 ? space : UNIT;
};
export const unitsOf = (id: number, lines: string[]): Unit[] => lines.flatMap((text, line) => {
  if (text.length <= UNIT) return [{ label: `${id}:${line}`, line, col: 0, text }];
  const out: Unit[] = [];
  for (let col = 0; col < text.length;) { const len = cut(text.slice(col)); out.push({ label: `${id}:${line}@${col}`, line, col, text: text.slice(col, col + len) }); col += len; }
  return out;
});
export const makeDoc = (id: number, file: string, content: string): Doc => {
  const lines = content.split("\n");
  const units = unitsOf(id, lines);
  return { id, file, lines, units, byKey: new Map(units.map((u) => [`${u.line}:${u.col}`, u])) };
};

type Part = { doc: number; from: number; to: number };
export const chunk = (docs: Doc[], limit: number) => {
  const render = (p: Part) => { const d = docs[p.doc]; return `===== DOC ${d.id} ${d.file} =====\n` + d.units.slice(p.from, p.to).map((u) => `${u.label}| ${u.text}`).join("\n") + "\n"; };
  const chunks: { name: string; text: string }[] = [];
  let parts: Part[] = [], text = "";
  const flush = () => { if (parts.length) chunks.push({ name: `c${String(chunks.length).padStart(3, "0")}`, text }); parts = []; text = ""; };
  for (const d of docs) {
    let from = 0;
    while (from < d.units.length) {
      let to = from, size = 0;
      while (to < d.units.length && size + d.units[to].text.length + 16 <= limit) size += d.units[to].text.length + 16, to++;
      if (to === from) to = from + 1;
      const part = { doc: d.id, from, to };
      const block = render(part);
      if (text && text.length + block.length > limit) flush();
      parts.push(part); text += block;
      from = to;
    }
  }
  flush();
  return chunks;
};

type Skip = (start: number, end: number) => boolean;
export const nthIndex = (text: string, needle: string, nth: number, skip: Skip = () => false) => {
  let at = -1, seen = 0;
  while (seen < nth) { at = text.indexOf(needle, at + 1); if (at < 0) return -1; if (!skip(at, at + needle.length)) seen++; }
  return at;
};
export const resolveLabel = (docs: Doc[], label: string, text: string, nth: number, skip: Skip = () => false) => {
  const m = /^(\d+):(\d+)(?:@(\d+))?$/.exec(String(label).trim());
  const d = m ? docs[+m[1]] : undefined;
  const unit = d?.byKey.get(`${+m![2]}:${m![3] ? +m![3] : 0}`);
  const found = unit ? nthIndex(unit.text, text, nth, (s, e) => skip(unit.col + s, unit.col + e)) : -1;
  return { doc: d, line: m ? +m[2] : null, at: found < 0 ? -1 : unit!.col + found };
};
const unitOf = (docs: Doc[], label: string) => {
  const m = /^(\d+):(\d+)(?:@(\d+))?$/.exec(String(label).trim());
  const d = m ? docs[+m[1]] : undefined;
  return { doc: d, line: m ? +m[2] : null, unit: d?.byKey.get(`${+m![2]}:${m![3] ? +m![3] : 0}`) };
};
const allIndexes = (text: string, needle: string) => { const out: number[] = []; for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) out.push(at); return out; };
export const resolveItems = (docs: Doc[], items: { line: unknown; text: string; nth?: number }[]) => {
  const out: { doc: Doc | undefined; line: number | null; at: number }[] = new Array(items.length);
  const byLabel = new Map<string, number[]>();
  items.forEach((it, i) => { const k = String(it.line).trim(); byLabel.set(k, [...(byLabel.get(k) ?? []), i]); });
  for (const idx of byLabel.values()) {
    const order = [...idx].sort((a, b) => items[b].text.length - items[a].text.length || a - b);
    const claimed: { start: number; end: number; len: number }[] = [];
    for (const i of order) {
      const it = items[i], len = it.text.length;
      const { doc, line, unit } = unitOf(docs, String(it.line));
      const copies = unit && it.text ? allIndexes(unit.text, it.text).map((p) => unit.col + p) : [];
      const wanted = copies[(it.nth || 1) - 1] ?? -1;
      const blocked = (p: number) => claimed.some((c) => (c.len > len && p >= c.start && p + len <= c.end) || (c.start === p && c.len === len));
      let at = wanted;
      if (wanted >= 0 && blocked(wanted)) { const free = copies.filter((p) => !blocked(p)); if (free.length) at = free.reduce((best, p) => (Math.abs(p - wanted) < Math.abs(best - wanted) ? p : best), free[0]); }
      out[i] = { doc, line, at };
      if (at >= 0) claimed.push({ start: at, end: at + len, len });
    }
  }
  return out;
};
