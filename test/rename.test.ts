import assert from "node:assert/strict";
import { test } from "node:test";
import { fakesOf, renamePaths, renamer, type Fake } from "../engine/lib/rename.ts";

const F: Fake[] = [
  { text: "Smith", fake: "Jones" },
  { text: "SMITH", fake: "JONES" },
  { text: "John", fake: "Mark" },
  { text: "Carole", fake: "Corinne" },
  { text: "Wrenfield", fake: "Ridgeview" },
  { text: "Wrenfield Neurology", fake: "Ridgeview Neurology" },
  { text: "0012345", fake: "0098761" },
  { text: "12345", fake: "71306" },
  { text: "(970) 660-7576", fake: "(970) 555-0142" },
  { text: "2025-10-05", fake: "2024-12-01" },
  { text: "José", fake: "Raúl" },
  { text: "O'Brien", fake: "O'Malley" },
];
const r = renamer(F);

test("swaps every value a name holds", () => {
  assert.equal(r("Smith_John.pdf"), "Jones_Mark.pdf");
  assert.equal(r("Smith John referral.txt"), "Jones Mark referral.txt");
  assert.equal(r("Carole-Smith"), "Corinne-Jones");
});

test("a name with no value stays byte for byte", () => {
  assert.equal(r("schedule.csv"), "schedule.csv");
  assert.equal(r("OBLIVIATE-SUMMARY.md"), "OBLIVIATE-SUMMARY.md");
  assert.equal(r(""), "");
});

test("case follows the name", () => {
  assert.equal(r("smith-john"), "jones-mark");
  assert.equal(r("SMITH_JOHN.PDF"), "JONES_MARK.PDF");
  assert.equal(r("Smith"), "Jones");
  assert.equal(r("SMITH"), "JONES");
  assert.equal(r("wrenfield neurology.pdf"), "ridgeview neurology.pdf");
  assert.equal(r("smIth.pdf"), "Jones.pdf");
});

test("matches whole tokens only", () => {
  assert.equal(r("Smithson.pdf"), "Smithson.pdf");
  assert.equal(r("Johnson.pdf"), "Johnson.pdf");
  assert.equal(r("123456.pdf"), "123456.pdf");
  assert.equal(r("912345.pdf"), "912345.pdf");
  assert.equal(r("BlackSmith.pdf"), "BlackSmith.pdf");
});

test("a letter next to a digit is a boundary", () => {
  assert.equal(r("Smith2024.pdf"), "Jones2024.pdf");
  assert.equal(r("MRN0012345.pdf"), "MRN0098761.pdf");
  assert.equal(r("pt12345a.txt"), "pt71306a.txt");
});

test("the longest value wins where two overlap", () => {
  assert.equal(r("Wrenfield Neurology letter.pdf"), "Ridgeview Neurology letter.pdf");
  assert.equal(r("Wrenfield clinic.pdf"), "Ridgeview clinic.pdf");
  assert.equal(r("0012345.pdf"), "0098761.pdf");
});

test("values with punctuation and spaces, dates and phones", () => {
  assert.equal(r("2025-08-15 10.01 AM - 8 fax pages from (970) 660-7576.pdf"), "2025-08-15 10.01 AM - 8 fax pages from (970) 555-0142.pdf");
  assert.equal(r("pt2-visit-2025-10-05.txt"), "pt2-visit-2024-12-01.txt");
  assert.equal(r("O'Brien.pdf"), "O'Malley.pdf");
  assert.equal(r("2025-10-055.txt"), "2025-10-055.txt");
});

test("Unicode: a decomposed name matches a composed value", () => {
  assert.equal(r("Jose\u0301.pdf"), "Ra\u00fal.pdf");
  assert.equal(r("Jos\u00e9.pdf"), "Ra\u00fal.pdf");
});

test("the exact written form's fake wins over recasing", () => {
  const two = renamer([{ text: "McDonald", fake: "MacArthur" }, { text: "MCDONALD", fake: "MACARTHUR" }]);
  assert.equal(two("McDonald.pdf"), "MacArthur.pdf");
  assert.equal(two("MCDONALD.pdf"), "MACARTHUR.pdf");
  assert.equal(two("mcdonald.pdf"), "macarthur.pdf");
  assert.equal(two("Mcdonald.pdf"), "Macarthur.pdf");
});

test("fakesOf keeps map values and dates, drops short, unchanged and empty ones", () => {
  const got = fakesOf({
    values: [{ text: "Smith", fake: "Jones" }, { text: "Jo", fake: "Al" }, { text: "Same", fake: "Same" }, { text: "Null", fake: null }, { text: "---", fake: "+++" }],
    dates: [{ text: "2025-10-05", new: "2024-12-01" }, { text: "1999", new: null }],
  });
  assert.deepEqual(got, [{ text: "Smith", fake: "Jones" }, { text: "2025-10-05", fake: "2024-12-01" }]);
  assert.deepEqual(fakesOf({}), []);
  assert.equal(renamer(fakesOf({ values: [{ text: "Jo", fake: "Al" }] }))("Jo.pdf"), "Jo.pdf");
});

const paths = (list: string[], fakes = F) => Object.fromEntries(renamePaths(list, fakes).renamed);

test("every level of a path goes through the same rename", () => {
  assert.deepEqual(paths(["Smith_John/notes/2025-10-05 Smith.txt", "Smith_John/labs.csv", "schedule.csv"]), {
    "Smith_John/notes/2025-10-05 Smith.txt": "Jones_Mark/notes/2024-12-01 Jones.txt",
    "Smith_John/labs.csv": "Jones_Mark/labs.csv",
    "schedule.csv": "schedule.csv",
  });
});

test("nested folders with the same name rename the same at every depth", () => {
  assert.deepEqual(paths(["smith/smith/smith.pdf", "smith/smith.pdf", "a/b/c/smith/d/smith.txt"]), {
    "smith/smith/smith.pdf": "jones/jones/jones.pdf",
    "smith/smith.pdf": "jones/jones.pdf",
    "a/b/c/smith/d/smith.txt": "a/b/c/jones/d/jones.txt",
  });
});

test("a renamed name never takes one already in the folder; the unchanged one keeps it", () => {
  assert.deepEqual(paths(["Smith.pdf", "Jones.pdf"]), { "Jones.pdf": "Jones.pdf", "Smith.pdf": "Jones-2.pdf" });
  assert.deepEqual(paths(["Smith.pdf", "jones.pdf"]), { "jones.pdf": "jones.pdf", "Smith.pdf": "Jones-2.pdf" });
  assert.deepEqual(paths(["Smith.pdf", "Jones.pdf", "Jones-2.pdf"]), { "Jones.pdf": "Jones.pdf", "Jones-2.pdf": "Jones-2.pdf", "Smith.pdf": "Jones-3.pdf" });
  assert.deepEqual(paths(["x/Smith.tar.gz", "x/Jones.tar.gz"]), { "x/Jones.tar.gz": "x/Jones.tar.gz", "x/Smith.tar.gz": "x/Jones.tar-2.gz" });
});

test("two names that rename the same: the second gets -2, and so does everything under a folder", () => {
  const got = renamePaths(["Smith/a.txt", "SMITH/b.txt", "Smith.txt", "smith.txt"], F);
  assert.deepEqual(Object.fromEntries(got.renamed), {
    "SMITH/b.txt": "JONES/b.txt",
    "Smith/a.txt": "Jones-2/a.txt",
    "Smith.txt": "Jones.txt",
    "smith.txt": "jones-2.txt",
  });
  assert.deepEqual(got.apart.sort(), ["Jones-2", "jones-2.txt"]);
});

test("a folder and a file with the same new name in one folder stay apart", () => {
  assert.deepEqual(paths(["Smith/a.txt", "Jones"]), { "Jones": "Jones", "Smith/a.txt": "Jones-2/a.txt" });
});

test("the same name in two folders gets the same new name, no suffix", () => {
  const got = renamePaths(["a/Smith.pdf", "b/Smith.pdf"], F);
  assert.deepEqual(Object.fromEntries(got.renamed), { "a/Smith.pdf": "a/Jones.pdf", "b/Smith.pdf": "b/Jones.pdf" });
  assert.deepEqual(got.apart, []);
});

test("every input path comes out exactly once, and no two outputs are equal ignoring case", () => {
  const list = ["Smith/John/Smith_John.pdf", "Smith/John/smith_john.pdf", "smith/x.txt", "Jones/x.txt", "Smith.pdf", "jones.PDF", "Jones-2/y.txt", "deep/a/b/c/Carole/Smith/2025-10-05.txt"];
  const got = renamePaths(list, F).renamed;
  assert.deepEqual([...got.keys()].sort(), [...list].sort());
  const outs = [...got.values()].map((p) => p.toLowerCase());
  assert.equal(new Set(outs).size, outs.length);
  assert.equal(got.get("deep/a/b/c/Carole/Smith/2025-10-05.txt"), "deep/a/b/c/Corinne/Jones/2024-12-01.txt");
});

test("a content reference faked with the same values points at the renamed file", () => {
  const ref = "Smith_John/notes/2025-10-05 Smith.txt";
  const fakedRef = ref.split("/").map(renamer(F)).join("/");
  assert.equal(renamePaths([ref], F).renamed.get(ref), fakedRef);
});

test("no fakes: nothing moves", () => {
  const list = ["Smith/John.pdf", "a/b.txt"];
  assert.deepEqual(paths(list, []), { "Smith/John.pdf": "Smith/John.pdf", "a/b.txt": "a/b.txt" });
});

test("a large tree stays fast", () => {
  const fakes: Fake[] = Array.from({ length: 20000 }, (_, i) => ({ text: `Name${i}x`, fake: `Fake${i}x` }));
  const list = Array.from({ length: 20000 }, (_, i) => `p${i % 50}/Name${i}x/visit Name${(i * 7) % 20000}x.txt`);
  const t = Date.now();
  const got = renamePaths(list, fakes).renamed;
  assert.ok(Date.now() - t < 10000, `${Date.now() - t} ms`);
  assert.equal(got.get("p1/Name1x/visit Name7x.txt"), "p1/Fake1x/visit Fake7x.txt");
});

test("a fake never adds a slash", () => {
  const fakes = fakesOf({ values: [{ text: "Smith", fake: "Jo/nes" }], dates: [{ text: "2024-03-01", new: "05/2022" }] });
  assert.deepEqual(fakes, [{ text: "Smith", fake: "Jo-nes" }, { text: "2024-03-01", fake: "05-2022" }]);
  assert.deepEqual(paths(["notes/visit 2024-03-01.txt", "notes/visit 2024-03-08.txt"], [...fakes, ...fakesOf({ dates: [{ text: "2024-03-08", new: "05/2022" }] })]), {
    "notes/visit 2024-03-01.txt": "notes/visit 05-2022.txt",
    "notes/visit 2024-03-08.txt": "notes/visit 05-2022-2.txt",
  });
});

test("a date fake follows the name's case, as map does in the content", () => {
  const d = (text: string) => fakesOf({ dates: [{ text, new: "17-May-2022" }] });
  assert.equal(renamer(d("05-mar-2024"))("visit-05-mar-2024.txt"), "visit-17-may-2022.txt");
  assert.equal(renamer(d("05-MAR-2024"))("visit-05-MAR-2024.txt"), "visit-17-MAY-2022.txt");
  assert.equal(renamer(d("05-Mar-2024"))("visit-05-Mar-2024.txt"), "visit-17-May-2022.txt");
});

test("a file's extension never changes; a folder has no extension", () => {
  const fakes = [{ text: "Tiff", fake: "Tess" }, { text: "Smith", fake: "Jones" }];
  assert.deepEqual(paths(["scan.tiff", "Tiff.tiff", "Smith.PDF", "Tiff/notes.txt", "Smith.v2/a.txt", "a.Smith", "Smith"], fakes), {
    "scan.tiff": "scan.tiff",
    "Tiff.tiff": "Tess.tiff",
    "Smith.PDF": "Jones.PDF",
    "Tiff/notes.txt": "Tess/notes.txt",
    "Smith.v2/a.txt": "Jones.v2/a.txt",
    "a.Smith": "a.Smith",
    "Smith": "Jones",
  });
});

test("a path in keep keeps its name; the same name elsewhere does not", () => {
  const got = renamePaths(["OBLIVIATE-SUMMARY.md", "x/OBLIVIATE-SUMMARY.md"], [{ text: "Summary", fake: "Sudbury" }], new Set(["OBLIVIATE-SUMMARY.md"])).renamed;
  assert.deepEqual(Object.fromEntries(got), { "OBLIVIATE-SUMMARY.md": "OBLIVIATE-SUMMARY.md", "x/OBLIVIATE-SUMMARY.md": "x/OBLIVIATE-SUDBURY.md" });
});

test("names that differ only in Unicode form clash like equal names", () => {
  const got = renamePaths(["Cafe\u0301 Freshour.txt", "Caf\u00e9 Smith.txt"], [{ text: "Smith", fake: "Freshour" }]);
  assert.deepEqual(Object.fromEntries(got.renamed), { "Cafe\u0301 Freshour.txt": "Cafe\u0301 Freshour.txt", "Caf\u00e9 Smith.txt": "Caf\u00e9 Freshour-2.txt" });
});

test("a name over 255 bytes after the swap is cut at the end of its stem", () => {
  const long = `Roy ${"a".repeat(247)}.txt`;
  assert.equal(Buffer.byteLength(long), 255);
  const got = renamePaths([long], [{ text: "Roy", fake: "Hanmonds" }]).renamed.get(long)!;
  assert.equal(Buffer.byteLength(got), 255);
  assert.ok(got.startsWith("Hanmonds aaa") && got.endsWith("a.txt"));
  const wide = `${"\u00e9".repeat(123)} Roy.txt`;
  const cut = renamePaths([wide], [{ text: "Roy", fake: "Hanmonds" }]).renamed.get(wide)!;
  assert.ok(Buffer.byteLength(cut) <= 255 && cut.endsWith(".txt"));
  assert.equal(Buffer.from(cut).toString(), cut);
  const twins = renamePaths([`${"b".repeat(242)} Roy.txt`, `${"b".repeat(242)} Hanmonds.txt`], [{ text: "Roy", fake: "Hanmonds" }]);
  assert.ok([...twins.renamed.keys()].every((k) => Buffer.byteLength(k) <= 255));
  assert.deepEqual(twins.apart.length, 1);
  for (const v of twins.renamed.values()) assert.ok(Buffer.byteLength(v) <= 255);
  assert.equal(new Set(twins.renamed.values()).size, 2);
});

test("a letter outside the basic plane is still a letter at a token's edge", () => {
  const one = renamer([{ text: "smith", fake: "jones" }]);
  assert.equal(one("smith\u{20000}.pdf"), "smith\u{20000}.pdf");
  assert.equal(one("smith \u{20000}.pdf"), "jones \u{20000}.pdf");
  const two = renamer([{ text: "john smith", fake: "jacob jones" }]);
  assert.equal(two("john smith\u{20000}.pdf"), "john smith\u{20000}.pdf");
});
