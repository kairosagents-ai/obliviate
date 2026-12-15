import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const show = (survey: object) => {
  const dir = mkdtempSync(join(tmpdir(), "show-"));
  try {
    writeFileSync(join(dir, "survey.json"), JSON.stringify(survey));
    return execFileSync(process.execPath, ["engine/survey/show.ts", join(dir, "survey.json")]).toString();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const survey = {
  approved: true,
  subjects: "many",
  reference_date: { value: "2025-01-01", where: "the visit date in SMITH_JOHN/MRN-0012345/visit.json and in Jane_Doe/notes.txt" },
  usage: { cost: 0.11 },
  policy: { source: "default", values: {} },
  notes: "## Summary\nx\n## Patient Jane Doe, MRN 0012345\ny",
  inventory: [{ glob: "SMITH_JOHN/0012345/*.pdf", container: "scan", files: 2 }, { glob: "Doe_Jane/notes/*.txt", container: "text", files: 3 }],
  groups: [{ glob: "SMITH_JOHN/0012345/*.pdf", fate: "transform", phi_expected: true }, { glob: "Doe_Jane/notes/*.txt", fate: "transform", phi_expected: true }],
};

test("show masks names and ids in paths and prints no note headings", () => {
  const out = show(survey);
  for (const real of ["SMITH", "JOHN", "Jane", "Doe", "0012345", "MRN"]) assert.ok(!out.includes(real), `${real} printed:\n${out}`);
  assert.match(out, /found in \*\/\*-\*\/visit\.json, \*\/notes\.txt/);
  assert.match(out, /notes: \d+ chars, 2 headings/);
  assert.match(out, /\*\/\*\/\*\.pdf\s+scan\s+2 files/);
  assert.match(out, /\*\/notes\/\*\.txt\s+text\s+3 files/);
});
