import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

export const FONT = "/System/Library/Fonts/Supplemental/Courier New.ttf";
export const PAGE = { w: 1275, h: 1650, left: 90, top: 110, pt: 20, lineH: 30, linesPerPage: 48 };
let charW: number | null = null;
export const charWidth = () => {
  if (charW === null) {
    const probe = "/tmp/obliviate-synth-probe.png";
    execFileSync("magick", ["-size", "1275x60", "xc:white", "-font", FONT, "-pointsize", String(PAGE.pt), "-fill", "black", "-annotate", "+0+40", "MMMMMMMMMMMMMMMMMMMMMMMMMMMMMM", "-trim", "+repage", probe]);
    const w = Number(execFileSync("magick", [probe, "-format", "%w", "info:"]).toString());
    charW = w / 30;
    rmSync(probe, { force: true });
  }
  return charW;
};

export type Box = [number, number, number, number];
export const boxFor = (line: number, at: number, length: number): { page: number; box: Box } => {
  const cw = charWidth(), page = Math.floor(line / PAGE.linesPerPage) + 1, row = line % PAGE.linesPerPage;
  return { page, box: [Math.round(PAGE.left + at * cw), Math.round(PAGE.top + row * PAGE.lineH - PAGE.pt), Math.round(length * cw), Math.round(PAGE.pt * 1.2)] };
};

export type OcrWord = { text: string; box: number[] };
export const ocrBoxes = (file: string): { width: number; height: number; lines: { text: string; words: OcrWord[] }[] }[] | null => {
  const tool = [process.env.OCR_PY ?? ".venv/bin/python", "engine/ocr-py/worker.py", "ocr"];
  const dir = `${file}.ocr`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try { execFileSync(tool[0], [...tool.slice(1), dir, file], { stdio: "ignore" }); } catch { rmSync(dir, { recursive: true, force: true }); return null; }
  const name = readdirSync(dir).find((f) => f.endsWith(".json"));
  const doc = name ? JSON.parse(readFileSync(join(dir, name), "utf8")) : null;
  rmSync(dir, { recursive: true, force: true });
  return doc ? doc.pages.map((p: any) => ({ width: p.width, height: p.height, lines: p.lines.map((l: any) => ({ text: l.text, words: l.words.map((w: any) => ({ text: w.text, box: w.box })) })) })) : null;
};
export const boxFromOcr = (pages: ReturnType<typeof ocrBoxes>, page: number, lineText: string, text: string, renderWidth: number): number[] | null => {
  const p = pages?.[page - 1];
  if (!p) return null;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const target = norm(text);
  if (!target) return null;
  const scale = renderWidth / p.width;
  for (const l of p.lines) {
    if (!norm(l.text).includes(norm(lineText).slice(0, 12))) continue;
    for (let i = 0; i < l.words.length; i++) {
      let acc = "", j = i;
      while (j < l.words.length && acc.length < target.length) { acc += norm(l.words[j].text); j++; }
      if (acc === target || (acc.startsWith(target) && target.length >= 4)) {
        const ws = l.words.slice(i, j).map((w) => w.box);
        const x = Math.min(...ws.map((b) => b[0])), y = Math.min(...ws.map((b) => b[1]));
        return [x * scale, y * scale, (Math.max(...ws.map((b) => b[0] + b[2])) - x) * scale, (Math.max(...ws.map((b) => b[1] + b[3])) - y) * scale].map(Math.round);
      }
    }
  }
  return null;
};

export const renderDoc = (lines: string[], out: string, format: "pdf" | "tiff" | "png", degrade: boolean) => {
  const dir = `${out}.pages`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const pages: string[] = [];
  for (let p = 0; p * PAGE.linesPerPage < Math.max(1, lines.length); p++) {
    const chunk = lines.slice(p * PAGE.linesPerPage, (p + 1) * PAGE.linesPerPage);
    const args = ["-size", `${PAGE.w}x${PAGE.h}`, "xc:white", "-font", FONT, "-pointsize", String(PAGE.pt), "-fill", "black"];
    chunk.forEach((l, i) => { if (l.trim()) args.push("-annotate", `+${PAGE.left}+${PAGE.top + i * PAGE.lineH}`, l.replace(/%/g, "%%").replace(/\\/g, "\\\\")); });
    if (degrade) args.push("-rotate", "0.25", "-gravity", "center", "-extent", `${PAGE.w}x${PAGE.h}`, "-blur", "0x0.35", "-attenuate", "0.25", "+noise", "Uniform", "-threshold", "62%", "-type", "Grayscale", "-depth", "8");
    const png = join(dir, `p${p + 1}.png`);
    execFileSync("magick", [...args, png]);
    pages.push(png);
  }
  if (format === "png") execFileSync("cp", [pages[0], out]);
  else execFileSync("magick", [...pages, ...(format === "tiff" ? ["-compress", degrade ? "Group4" : "LZW"] : ["-type", "Grayscale", "-depth", "8"]), out]);
  rmSync(dir, { recursive: true, force: true });
  return pages.length;
};
