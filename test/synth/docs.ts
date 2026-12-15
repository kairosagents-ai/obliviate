import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { MONTHS, render } from "../../engine/lib/dates.ts";
import type { Patient, Rng, World } from "./world.ts";

export type Role = "patient" | "family" | "distractor" | "clinician" | "staff" | "org";
export type Truth = { kind: "text"; file: string; line: number; at: number; text: string; type: string; part: string | null; entity: string; case: string; role: Role } | { kind: "page"; file: string; page: number; box: number[]; line: number; at: number; text: string; type: string; part: string | null; entity: string; case: string; role: Role };
export const roleOf = (entity: string, given?: Role): Role => given ?? (entity.startsWith("dr") ? "clinician" : entity.endsWith("-spouse") ? "family" : entity.endsWith("-distractor") ? "distractor" : entity.startsWith("staff") ? "staff" : entity.startsWith("org") ? "org" : "patient");
export type Doc = { file: string; lines: string[]; scan?: { pages: string[][]; degrade: boolean; format: "pdf" | "tiff" | "png" } };

const FORMATS = ["MM/DD/YYYY", "M/D/YYYY", "MM/DD/YY", "M/D/YY", "MMMM D, YYYY", "MMM D, YYYY", "DD-MMM-YYYY", "YYYY-MM-DD", "MM-DD-YYYY"];
export class Writer {
  truth: Truth[] = [];
  docs: Doc[] = [];
  derived: { pattern: string; example: string }[] = [];
  kept: Set<string> = new Set();
  private lines: string[] = [];
  private file = "";
  world: World;
  r: Rng;
  constructor(world: World, r: Rng) { this.world = world; this.r = r; }

  open(file: string) { this.file = file; this.lines = []; }
  get count() { return this.lines.length; }
  close(scan?: Doc["scan"]) { this.docs.push({ file: this.file, lines: this.lines, scan }); }
  private mark(piece: string, at: number, type: string, part: string | null, entity: string, kase: string, role?: Role) {
    this.truth.push({ kind: "text", file: this.file, line: this.lines.length, at, text: piece, type, part, entity, case: kase, role: roleOf(entity, role) });
  }
  line(parts: (string | { text: string; type: string; part?: string | null; entity: string; case?: string; role?: Role })[]) {
    let s = "";
    for (const p of parts) {
      if (typeof p === "string") { s += p; continue; }
      this.mark(p.text, s.length, p.type, p.part ?? null, p.entity, p.case ?? "base", p.role);
      s += p.text;
    }
    this.lines.push(s);
  }
  doctor(d: { id: string; first: string; last: string; credentials: string }, form: "full" | "last" | "last-first" = "full") {
    const e = d.id;
    if (form === "last") return ["Dr. ", { text: d.last, type: "name", part: "last", entity: e, case: "clinician-last" }] as any[];
    if (form === "last-first") return [{ text: d.last, type: "name", part: "last", entity: e, case: "clinician" }, ", ", { text: d.first, type: "name", part: "first", entity: e, case: "clinician" }] as any[];
    return ["Dr. ", { text: d.first, type: "name", part: "first", entity: e, case: "clinician" }, " ", { text: d.last, type: "name", part: "last", entity: e, case: "clinician" }, `, ${d.credentials}`] as any[];
  }
  plain(...ls: string[]) { for (const l of ls) this.lines.push(l); }
  date(day: string, entity: string, kase = "date", format?: string) { const f = format ?? this.r.pick(FORMATS); return { text: render(day, f), type: "date", entity, case: kase }; }
  noYear(day: string, entity: string) { const f = this.r.pick(["M/D", "MM/DD", "MMM D", "MMMM D"]); return { text: render(day, f), type: "date", entity, case: "date-noyear" }; }
  monthOnly(day: string, entity: string) { const f = this.r.pick(["MMMM YYYY", "MM/YYYY", "MMM YYYY"]); return { text: render(day, f), type: "date", entity, case: "date-month" }; }
  name(p: Patient, form: string): { text: string; type: string; part?: string | null; entity: string; case?: string }[] {
    const e = p.id;
    const nick = p.aliases.find((a) => a.kind === "nickname")?.first, second = p.aliases.find((a) => a.kind === "second-surname")?.last, maiden = p.aliases.find((a) => a.kind === "maiden")?.last, garbled = p.aliases.find((a) => a.kind === "garble")?.last;
    switch (form) {
      case "last-first": return [{ text: p.last, type: "name", part: "last", entity: e, case: "reversed" }, ", " as any, { text: p.first, type: "name", part: "first", entity: e, case: "reversed" }].filter((x) => typeof x !== "string" || true) as any;
      case "caps": return [{ text: p.first.toUpperCase(), type: "name", part: "first", entity: e, case: "caps" }, " " as any, { text: p.last.toUpperCase(), type: "name", part: "last", entity: e, case: "caps" }] as any;
      case "middle": return [{ text: p.first, type: "name", part: "first", entity: e }, " " as any, { text: `${p.middle}.`, type: "name", part: "middle", entity: e, case: "middle" }, " " as any, { text: p.last, type: "name", part: "last", entity: e }] as any;
      case "initial": return [{ text: `${p.first[0]}.`, type: "name", part: "first", entity: e, case: "initial" }, " " as any, { text: p.last, type: "name", part: "last", entity: e, case: "initial" }] as any;
      case "nickname": return [{ text: nick ?? p.first, type: "name", part: "first", entity: e, case: nick ? "nickname" : "base" }, " " as any, { text: p.last, type: "name", part: "last", entity: e }] as any;
      case "second": return [{ text: p.first, type: "name", part: "first", entity: e }, " " as any, { text: second ?? maiden ?? p.last, type: "name", part: "last", entity: e, case: second ? "second-surname" : maiden ? "maiden" : "base" }] as any;
      case "garble": return [{ text: p.first, type: "name", part: "first", entity: e }, " " as any, { text: garbled ?? p.last, type: "name", part: "last", entity: e, case: garbled ? "garble" : "base" }] as any;
      case "first-only": return [{ text: p.first, type: "name", part: "first", entity: e, case: "first-only" }] as any;
      case "last-only": return [{ text: p.last, type: "name", part: "last", entity: e, case: "last-only" }] as any;
      default: return [{ text: p.first, type: "name", part: "first", entity: e }, " " as any, { text: p.last, type: "name", part: "last", entity: e }] as any;
    }
  }
  member(p: Patient, form: "plain" | "code" | "dashcode" | "card" | "spaced" | "noprefix" = "plain") {
    const e = p.id, base = p.member;
    if (form === "code" && p.personCode) return { text: `${base}${p.personCode}`, type: "id", entity: e, case: "person-code" };
    if (form === "dashcode" && p.personCode) return { text: `${base}-${p.personCode}`, type: "id", entity: e, case: "person-code-dash" };
    if (form === "card" && p.payer.cardSuffix) return { text: `${base}${p.payer.cardSuffix}`, type: "id", entity: e, case: "card-suffix" };
    if (form === "spaced" && base.length >= 9) return { text: `${base.slice(0, 3)} ${base.slice(3, 6)} ${base.slice(6)}`, type: "id", entity: e, case: "id-spaced" };
    if (form === "noprefix" && p.payer.prefix) return { text: base.slice(p.payer.prefix.length), type: "id", entity: e, case: "id-noprefix" };
    return { text: base, type: "id", entity: e, case: "id" };
  }
  phone(p: Patient, form: "paren" | "dash" | "bare" | "dots" | "plus" | "one" | "fragment" = "paren") {
    const d = p.phone.replace(/\D/g, ""), e = p.id;
    const text = form === "dash" ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : form === "bare" ? d : form === "dots" ? `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}` : form === "plus" ? `+1 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : form === "one" ? `1-(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : form === "fragment" ? `${d.slice(3, 6)}-${d.slice(6)}` : p.phone;
    return { text, type: "id", entity: e, case: form === "fragment" ? "phone-fragment" : "phone" };
  }
  zip(p: Patient, form: "zip" | "zip4" | "glued" = "zip") { return { text: form === "zip" ? p.zip : form === "zip4" ? `${p.zip}-${p.zip4}` : `${p.zip}${p.zip4}`, type: "place", entity: p.id, case: form === "glued" ? "zip-glued" : form }; }
  address(p: Patient) { return [{ text: p.street, type: "place", entity: p.id, case: "street" }, ", " as any, { text: p.town, type: "place", entity: p.id, case: "town" }, ", CO " as any, this.zip(p, this.r.chance(0.3) ? "zip4" : "zip")] as any[]; }
  keep(token: string) { this.kept.add(token); return token; }
}

export const monthName = (iso: string) => MONTHS[Number(iso.slice(5, 7)) - 1];
export type ScanTools = { render: (lines: string[], out: string, format: "pdf" | "tiff" | "png", degrade: boolean) => number; boxFor: (line: number, at: number, length: number) => { page: number; box: number[] }; ocr?: (file: string) => any; boxFromOcr?: (pages: any, page: number, lineText: string, text: string, renderWidth: number) => number[] | null; renderWidth: number };
export const writeDocs = (root: string, w: Writer, tools?: ScanTools) => {
  let pages = 0, fromOcr = 0, computed = 0;
  for (const d of w.docs) {
    if (d.scan && tools) {
      const file = d.file.replace(/\.txt$/, `.${d.scan.format === "tiff" ? "tif" : d.scan.format}`), p = join(root, file);
      mkdirSync(dirname(p), { recursive: true });
      pages += tools.render(d.lines, p, d.scan.format, d.scan.degrade);
      const ocr = tools.ocr ? tools.ocr(p) : null;
      w.truth = w.truth.map((t) => {
        if (t.file !== d.file || t.kind !== "text") return t;
        const { page, box } = tools.boxFor(t.line, t.at, t.text.length);
        const better = ocr && tools.boxFromOcr ? tools.boxFromOcr(ocr, page, d.lines[t.line], t.text, tools.renderWidth) : null;
        if (better) fromOcr++; else computed++;
        return { kind: "page", file, page, box: better ?? box, line: t.line, at: t.at, text: t.text, type: t.type, part: t.part, entity: t.entity, case: t.case, role: t.role } as Truth;
      });
      d.file = file;
      continue;
    }
    const p = join(root, d.file);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, d.lines.join("\n") + "\n");
  }
  return { pages, fromOcr, computed };
};
