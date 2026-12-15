import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type OcrWord = { text: string; start: number; end: number; box: number[] };
export type OcrLine = { text: string; confidence?: number; box: number[]; words: OcrWord[] };
export type OcrPage = { index: number; width: number; height: number; lines: OcrLine[]; barcodes?: number[][]; ink?: unknown };
export type OcrDoc = { file: string; pages: OcrPage[] };
export type PageEntry = { file: string; page: number; width: number; height: number; lines: number; ocr: string; png: string };
export type PagesIndex = { contract: 1; engine: string; runner?: string; created: string; pages: PageEntry[] };

export const safeName = (rel: string) => rel.replace(/[\/\\]/g, "__");
export const pngName = (rel: string, page: number) => `${safeName(rel)}-p${page}.png`;

export const readPages = (ocrDir: string): PagesIndex => {
  const path = join(ocrDir, "pages.json");
  if (!existsSync(path)) throw new Error(`no OCR output at ${ocrDir}: run the ocr stage first`);
  const idx = JSON.parse(readFileSync(path, "utf8"));
  if (idx.contract !== 1 || !Array.isArray(idx.pages)) throw new Error(`${path} is not an OCR contract v1 index`);
  for (const pg of idx.pages as PageEntry[]) {
    if (!existsSync(join(ocrDir, pg.ocr))) throw new Error(`OCR index names ${pg.ocr} but it is missing`);
    if (!existsSync(join(ocrDir, "pages", pg.png))) throw new Error(`OCR index names pages/${pg.png} but it is missing`);
  }
  return idx;
};

export const loadPage = (ocrDir: string, entry: PageEntry): OcrPage => {
  const doc: OcrDoc = JSON.parse(readFileSync(join(ocrDir, entry.ocr), "utf8"));
  const page = doc.pages[entry.page - 1];
  if (!page || page.width !== entry.width || page.height !== entry.height) throw new Error(`OCR page ${entry.file} p${entry.page} does not match its index entry`);
  return page;
};
