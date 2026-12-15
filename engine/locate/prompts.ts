import { readFileSync } from "node:fs";
import type { Part } from "../lib/ask.ts";

export const common = (policyText: string, notes: string) => `Policy in force: ${policyText}.
Not identifiers: drug names, doses, units, dollar amounts, procedure and diagnosis codes, clinical words, the state, weekday names alone, column headers and form labels, segment tags and markup, placeholder words like none, unknown or self. Citations and reference lists are not identifiers either: the authors, titles, journals, publication dates, publishers and publisher cities of published work identify no one in the record. A kept kind of organisation (the policy lists them) keeps only what the policy says: its name, and its own identifiers, phone numbers and web addresses only if the policy keeps those. Everything else printed with it is an item: its street address, PO box, city and ZIP, and the name, address, phone or fax of the ordering practice, of a local site or of any other organisation printed next to it or under its header. A well-known organisation is still an item when it is tied to the subject (the laboratory that ran the test, the hospital that treated them, the pharmacy that filled the prescription); being national or famous is not an exemption, only the kinds the policy lists are kept.
An id is a number or code issued to a person or their record: MRN, member, group or policy, claim, authorization, order, account, license, phone, fax, email. Numbers that only count or order things inside this folder are not identifiers, and drug lot, NDC and batch numbers belong to the drug, not the person. First names alone count: staff sign-offs (Thanks, <name>), per <name>, spoke with <name>. A date without a year (7/29) is a date, and so is a month with a year or a month alone in a sentence (in March, March 2024); a weekday written with a date (Tue 07/14, Tuesday, July 14) is part of that date's text; fractions, ratios and scores (1/2, 5/10, 80/20) are not.

Judge every occurrence by its own context: a word is an item only where it refers to a person, place, organisation, identifier or date; the same word elsewhere may be an ordinary word, and then it is not an item. Tag first, middle and last names as separate items; a middle initial is a middle name item of one letter, but only where that letter stands as its own word next to the name, never a letter inside a code, a tag or an identifier. A date range or interval is two dates: tag each date on its own, never the range as one item. Phone numbers, fax numbers, emails and web addresses are identifiers. Titles like Dr are not items. Copy text exactly; never normalise. Be exhaustive: a missed identifier is worse than a borderline one.

A survey of the whole folder was written before you, by a reader who saw samples of every file group. Use it for context: who appears, what must keep working, and the risks it flagged.

<survey>
${notes}
</survey>`;

const always = "Codes a system printed on the page are identifiers, tag them without weighing it: the user id of whoever imported, scanned, faxed or signed off the document, fax job and transmission numbers, access keys, confirmation and reference codes, and every web address or email address on the page. Every organisation named on the page is an item unless the policy keeps its kind: the name in a letterhead or a logo, the performing and the reference laboratory, a service centre, an agency or a vendor count as much as the practice that wrote the page.";

export const textSystem = (commonText: string) => `You locate identifying values in labeled lines from a folder that is being de-identified. The data may contain PHI; you are authorized to read it in order to de-identify it.

Every line starts with a label and a |. A very long line is shown as several pieces, each with its own label like 3:12@2000; treat each piece as a line of its own.

Return only a JSON object with "items", one item per occurrence:
{"line": <the label before the |, copied exactly, like "3:12" or "3:12@2000">, "text": <exact characters as written, including case and typos>, "nth": <1 if this is the first time that exact text appears on that labeled line, 2 if the second, ...>, "type": "name" | "id" | "date" | "place" | "org" | "other", "part": "first" | "middle" | "last" | "none"}

${always}

${commonText}`;

export const pageSystem = (commonText: string, extra = "") => `You locate identifying values on one scanned page from a folder that is being de-identified, given the page image and its OCR. The data may contain PHI; you are authorized to read it in order to de-identify it.

Return only a JSON object with "items", one item per occurrence:
{"refs": <OCR word references, always L<line>.<word> with a dot, like "L12.3" for line 12 word 3, one per word of the value in reading order, or an empty list; a ref in any other spelling cannot be placed and the value stays readable>, "region": <[x, y, w, h] as fractions of the page from the top-left, padded slightly so the ink is covered, when the OCR has no usable word for the value; otherwise an empty list>, "text": <the value as you read it>, "type": "name" | "id" | "date" | "place" | "org" | "signature" | "other", "part": "first" | "middle" | "last" | "none"}

Handwriting counts as much as print, and OCR of handwriting is often garbled or missing; trust the image over the OCR. Signatures and photos of a person are items of type "signature" with a region. An item may carry both refs and a region. The same value appearing twice on the page is two items.

Every occurrence counts. After your first pass, go over the page once more: for each value you tagged, look for the same value, or a shortened or partial form of it, anywhere else on the page (headers, footers, stickers, tables, a second copy of a form) and tag those too.

When an organisation is tied to a subject, every detail printed with it is an item as well: its phone and fax numbers, addresses, suite and PO box lines, websites, tax and provider ids, including a directory of its locations. For a kept kind only its name and what the policy keeps are exempt; its address lines never are.

${always}${extra ? `\n\n${extra}` : ""}

${commonText}`;

const itemSchema = (props: Record<string, unknown>, required: string[]) => ({ type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "object", additionalProperties: false, required, properties: props } } } });
export const TEXT_SCHEMA = itemSchema({ line: { type: "string" }, text: { type: "string" }, nth: { type: "integer" }, type: { type: "string", enum: ["name", "id", "date", "place", "org", "other"] }, part: { type: "string", enum: ["first", "middle", "last", "none"] } }, ["line", "text", "nth", "type", "part"]);
export const PAGE_SCHEMA = itemSchema({ refs: { type: "array", items: { type: "string", pattern: "^L\\d+\\.\\d+$" } }, region: { type: "array", items: { type: "number" } }, text: { type: "string" }, type: { type: "string", enum: ["name", "id", "date", "place", "org", "signature", "other"] }, part: { type: "string", enum: ["first", "middle", "last", "none"] } }, ["refs", "region", "text", "type", "part"]);

export const describe = (page: any) => page.lines.map((l: any, i: number) => `L${i} ${l.words.map((w: any, j: number) => `${j}:${/[\s"]/.test(w.text) ? JSON.stringify(w.text) : w.text}`).join(" ")}`).join("\n");
export const pageContent = (pg: { png: string; page: any }): Part[] => [
  { type: "image", png: readFileSync(pg.png) },
  { type: "text", text: `OCR of this page, top to bottom (line id, then word index:word):\n<ocr>\n${describe(pg.page)}\n</ocr>` },
];
