import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeAny, fakeDate, fakeFirst, fakeId, fakeIdIn, fakeIds, fakeLast, fakePlace, fakeZip, fakeZips, familyOf, genderOf, offsetDays, offsetMonths, phonetic } from "../engine/lib/fake.ts";
import { shiftMonths } from "../engine/lib/dates.ts";

const S = "test-secret";
const letters = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
const lev = (a: string, b: string) => { const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) m[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return m[a.length][b.length]; };

test("same input, same output; different secret, different output", () => {
  assert.equal(fakeFirst(S, "Carol"), fakeFirst(S, "Carol"));
  assert.equal(fakeLast(S, "Smith"), fakeLast(S, "Smith"));
  assert.ok(["Carol", "William", "Mary", "James", "Zelda"].some((n) => fakeFirst(S, n) !== fakeFirst("other", n)));
});

test("phonetic key joins spellings and separates names", () => {
  assert.equal(phonetic("Smith"), phonetic("Smyth"));
  assert.equal(phonetic("Carol"), phonetic("Carole"));
  assert.notEqual(phonetic("Smith"), phonetic("Srnith"));
  assert.notEqual(phonetic("Carol"), phonetic("Carolyn"));
});

test("a spelling variant is a near miss of the same base", () => {
  const a = fakeLast(S, "Smith"), b = fakeLast(S, "Smyth");
  assert.notEqual(a, b);
  assert.ok(lev(a.toLowerCase(), b.toLowerCase()) <= 2, `${a} vs ${b}`);
  assert.equal(a[0], b[0]);
});

test("a garbled surname is unrelated and a different name is unrelated", () => {
  assert.ok(lev(fakeLast(S, "Smith").toLowerCase(), fakeLast(S, "Johnson").toLowerCase()) > 2);
});

test("nickname families: Bill is a nickname of William's fake", () => {
  const fam = familyOf("Bill");
  assert.ok(fam && fam.head === "william", JSON.stringify(fam));
  const full = fakeFirst(S, "William"), nick = fakeFirst(S, "Bill");
  assert.notEqual(full, nick);
  assert.equal(full, fakeFirst(S, "WILLIAM").toLowerCase().replace(/^./, (c) => c.toUpperCase()));
  assert.ok(familyOf(nick)?.head === letters(full) || nick.toLowerCase().startsWith(full.toLowerCase().slice(0, 3)), `${full} / ${nick}`);
  assert.notEqual(fakeFirst(S, "Bill"), fakeFirst(S, "Billy"));
});

test("Carol and Carolyn: related through the family when the table says so", () => {
  const carol = familyOf("Carol"), carolyn = familyOf("Carolyn");
  if (carol && carolyn && carol.head === carolyn.head) assert.equal(familyOf(fakeFirst(S, "Carol"))?.head, familyOf(fakeFirst(S, "Carolyn"))?.head);
  else assert.ok(true);
});

test("gender class follows the real name; the fake keeps it", () => {
  assert.equal(genderOf("Mary"), "f");
  assert.equal(genderOf("James"), "m");
  assert.equal(genderOf(fakeFirst(S, "Mary")), "f");
  assert.equal(genderOf(fakeFirst(S, "James")), "m");
});

test("first letter kept by default for names without a family; initials untouched", () => {
  for (const n of ["Zelda", "Quentin", "Xiomara"]) if (!familyOf(n)) assert.equal(fakeFirst(S, n)[0], n[0], n);
  assert.equal(fakeFirst(S, "C."), "C.");
  assert.notEqual(fakeFirst(S, "C.", { firstLetter: false }), "C.");
});

test("case pattern survives", () => {
  assert.match(fakeLast(S, "SMITH"), /^[A-Z]+$/);
  assert.match(fakeLast(S, "smith"), /^[a-z]+$/);
  assert.match(fakeLast(S, "Smith"), /^[A-Z][a-z]+$/);
  assert.match(fakeLast(S, "O'Brien-Lee"), /^[A-Z][a-z]*'[A-Z][a-z]+-[A-Z][a-z]+$/);
});

test("ids: same digits whatever the separators, classes and length kept, no leading zero added", () => {
  const a = fakeId(S, "00123456"), b = fakeId(S, "001-234-56");
  assert.equal(a, b.replace(/-/g, ""));
  assert.match(a, /^\d{8}$/);
  assert.match(fakeId(S, "ZXA123456789"), /^[A-Z]{3}\d{9}$/);
  assert.match(fakeId(S, "(303) 555-0100"), /^\(303\) [2-9]\d{2}-\d{4}$/);
  assert.match(fakeId(S, "550e8400-e29b-41d4-a716-446655440000"), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.match(fakeId(S, "7"), /^[1-9]$/);
});

test("ids: a person-code suffix extends the base fake, a dropped letter prefix leaves the digits alone, 555 stays 555", () => {
  assert.ok(fakeId(S, "12345601").startsWith(fakeId(S, "123456")), `${fakeId(S, "12345601")} vs ${fakeId(S, "123456")}`);
  assert.ok(fakeId(S, "ABC123456-01").startsWith(fakeId(S, "ABC123456")));
  assert.equal(fakeId(S, "ZXA123456789").slice(3), fakeId(S, "123456789"));
  assert.notEqual(fakeId(S, "123456"), fakeId(S, "123457"));
  assert.equal(fakeId(S, "123456").slice(0, 5), fakeId(S, "123457").slice(0, 5));
  assert.match(fakeId(S, "(303) 555-0100"), /^\(303\) 555-\d{4}$/);
  assert.match(fakeId(S, "303-555-0100"), /^303-555-\d{4}$/);
  assert.equal(fakeId(S, "(303) 555-0100").replace(/\D/g, ""), fakeId(S, "3035550100"));
  assert.match(fakeId(S, "+1 303 555 0100"), /^\+1 303 555 \d{4}$/);
  assert.match(fakeId(S, "deadbeefcafe1234"), /^[0-9a-f]{16}$/);
  assert.match(fakeId(S, "ABC123456"), /^[A-Z]{3}\d{6}$/);
});

test("person codes stay literal: a dashed code always, a glued code when the base id is in the set", () => {
  assert.equal(fakeId(S, "123456789-01"), `${fakeId(S, "123456789")}-01`);
  assert.equal(fakeId(S, "ABC123456-00"), `${fakeId(S, "ABC123456")}-00`);
  const set = fakeIds(S, [{ text: "123456789", n: 5 }, { text: "12345678902", n: 1 }, { text: "123456789-03", n: 1 }]);
  assert.equal(set.get("12345678902"), `${set.get("123456789")}02`);
  assert.equal(set.get("12345678903"), `${set.get("123456789")}-03`);
  assert.equal(fakeIdIn(set, S, "123456789 02").replace(/\s/g, ""), set.get("12345678902"));
});

test("near-duplicate ids keep the same edit: one digit, a swap, a dropped digit", () => {
  const set = fakeIds(S, [{ text: "303-555-0100", n: 4 }, { text: "303-555-0180", n: 1 }, { text: "ZXA123456789", n: 3 }, { text: "ZXA123465789", n: 1 }, { text: "W987654321", n: 2 }, { text: "W98765421", n: 1 }]);
  const base = set.get("3035550100")!, typo = set.get("3035550180")!;
  assert.equal(typo.length, base.length);
  assert.equal([...base].filter((c, i) => c !== typo[i]).length, 1, `${base} vs ${typo}`);
  assert.notEqual(base[10], typo[10]);
  const a = set.get("zxa123456789")!, b = set.get("zxa123465789")!;
  assert.equal(a.slice(0, 7), b.slice(0, 7));
  assert.equal(a.slice(9), b.slice(9));
  assert.equal(a[7] + a[8], b[8] + b[7]);
  const full = set.get("w987654321")!, dropped = set.get("w98765421")!;
  assert.equal(dropped.length, full.length - 1);
  assert.equal(dropped, full.slice(0, 7) + full.slice(8), `${full} vs ${dropped}`);
  assert.equal(set.get("3035550100"), fakeId(S, "303-555-0100"));
});

test("avoid: a fake never equals a real word of the folder, and the same string still gets one fake", () => {
  const avoid = new Set([fakeFirst(S, "Carol").toLowerCase(), fakeLast(S, "Smith").toLowerCase()]);
  assert.notEqual(fakeFirst(S, "Carol", { avoid }).toLowerCase(), fakeFirst(S, "Carol").toLowerCase());
  assert.notEqual(fakeLast(S, "Smith", { avoid }).toLowerCase(), fakeLast(S, "Smith").toLowerCase());
  assert.equal(fakeFirst(S, "Carol", { avoid }), fakeFirst(S, "Carol", { avoid }));
  assert.equal(fakeFirst(S, "Mary", { avoid }), fakeFirst(S, "Mary"));
});

test("unrelated ids in a set are untouched by the pair rule", () => {
  const set = fakeIds(S, [{ text: "123456789" }, { text: "987654321" }, { text: "ABC000111" }]);
  for (const t of ["123456789", "987654321", "ABC000111"]) assert.equal(set.get(t.toLowerCase()), fakeId(S, t));
});

test("dates: one offset in whole weeks, rendered back in the source format", () => {
  const off = offsetDays(S);
  assert.ok(off % 7 === 0);
  assert.ok(off <= -28 && off >= -7 * 104);
  assert.match(fakeDate(S, "2024-01-15", "MM/DD/YYYY"), /^\d{2}\/\d{2}\/\d{4}$/);
  assert.equal(fakeDate(S, "2024-01-15", "MMMM D, YYYY"), fakeDate(S, "2024-01-15", "MMMM D, YYYY"));
  assert.match(fakeDate(S, "2024-01-15", "MM/DD/YYYY", { precision: "year" }), /^\d{4}$/);
});

test("dates in whole months: month words and dated entries agree, the day is kept, a 31st is clamped, weekdays are free", () => {
  const months = offsetMonths(S);
  assert.ok(months <= -1 && months >= -24);
  const o = { unit: "months" as const };
  const day5 = fakeDate(S, "2024-03-05", "YYYY-MM-DD", o), day20 = fakeDate(S, "2024-03-20", "YYYY-MM-DD", o), word = fakeDate(S, "2024-03-15", "MMMM YYYY", o);
  assert.equal(day5.slice(0, 7), day20.slice(0, 7));
  assert.equal(fakeDate(S, "2024-03-05", "MMMM YYYY", o), word);
  assert.equal(day5.slice(8), "05");
  assert.equal(day20.slice(8), "20");
  assert.equal(shiftMonths("2024-01-31", -2), "2023-11-30");
  assert.equal(shiftMonths("2024-03-31", -1), "2024-02-29");
  assert.equal(shiftMonths("2024-01-15", -13), "2022-12-15");
  assert.notEqual(fakeDate(S, "2024-03-05", "YYYY-MM-DD", o), fakeDate(S, "2024-03-05", "YYYY-MM-DD"));
  assert.equal(fakeDate(S, "2024-03-05", "YYYY-MM-DD", { unit: "weeks" }), fakeDate(S, "2024-03-05", "YYYY-MM-DD"));
});

test("collisions among distinct surnames stay rare", () => {
  const names = ["Anderson", "Baker", "Carter", "Diaz", "Evans", "Foster", "Garcia", "Hughes", "Ingram", "Jenkins", "Kelly", "Lopez", "Morgan", "Nelson", "Owens", "Perez", "Quinn", "Reed", "Sanchez", "Turner", "Underwood", "Vargas", "Walker", "Young", "Zimmerman", "Abbott", "Bennett", "Collins", "Dixon", "Ellis", "Fisher", "Graham", "Harper", "Irwin", "James", "Knight", "Lambert", "Mason", "Norris", "Ortiz", "Patel", "Ramos", "Stone", "Tucker", "Vance", "Webb", "Wolfe", "York", "Zhang", "Brooks"];
  const fakes = new Set(names.map((n) => fakeLast(S, n)));
  assert.ok(fakes.size >= names.length - 1, `${names.length - fakes.size} collisions`);
});

test("phone and fax one digit apart stay one digit apart, in every written form", () => {
  for (const [a, b] of [["1-(303) 555-0100", "1-(303) 555-0101"], ["303-555-0100", "303-555-0101"], ["(303) 555-0100", "(303) 555-0180"], ["13035550100", "13035550101"]]) {
    const set = fakeIds(S, [{ text: a }, { text: b }]);
    const fa = fakeIdIn(set, S, a).replace(/\D/g, ""), fb = fakeIdIn(set, S, b).replace(/\D/g, "");
    assert.notEqual(fa, fb, `${a} / ${b}`);
    assert.equal(lev(fa, fb), lev(a.replace(/\D/g, ""), b.replace(/\D/g, "")), `${a} → ${fa}, ${b} → ${fb}`);
  }
});

test("an OCR variant that dropped a digit and read another as a letter pairs with its original", () => {
  const a = "720-555-0142", b = "720-55S-142";
  const set = fakeIds(S, [{ text: a, n: 15 }, { text: b, n: 2 }]);
  const fa = fakeIdIn(set, S, a), fb = fakeIdIn(set, S, b);
  assert.ok(lev(fa.replace(/\W/g, "").toLowerCase(), fb.replace(/\W/g, "").toLowerCase()) <= 2, `${fa} vs ${fb}`);
  assert.match(fb, /^\d{3}-\d{2}[A-Za-z]-\d{3}$/);
});

test("two ids each one edit from a third never share a fake", () => {
  const base = "303-555-0142", ids = [{ text: base, n: 9 }, { text: "303-555-0192", n: 1 }, { text: "303-555-0152", n: 1 }, { text: "303-555-0172", n: 1 }, { text: "303-555-0182", n: 1 }];
  const set = fakeIds(S, ids);
  const fakes = ids.map((i) => fakeIdIn(set, S, i.text));
  assert.equal(new Set(fakes).size, ids.length, fakes.join(" "));
  for (const f of fakes.slice(1)) assert.equal(lev(f, fakes[0]), 1, `${f} vs ${fakes[0]}`);
});

test("a long dashed number is not a ULID and keeps its digits; hex keeps digits as digits", () => {
  assert.match(fakeId(S, "2024-01-15-1234567-0012-9876543"), /^\d{4}-\d{2}-\d{2}-\d{7}-\d{4}-\d{7}$/);
  const u = "a1b2c3d4-e5f6-7890-abcd-ef1234567890", f = fakeId(S, u);
  assert.equal(f.replace(/[0-9]/g, "9").replace(/[a-f]/g, "L"), u.replace(/[0-9]/g, "9").replace(/[a-f]/g, "L"));
  assert.equal(f[14], u[14]);
  assert.notEqual(f, u);
  assert.match(fakeId(S, "01HZX5K9M8QW2RT3VY7BCDEFGN"), /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
});

test("a near-duplicate never starts with a 0 its original did not have, whatever the edit", () => {
  for (let i = 0; i < 200; i++) {
    const base = String(100000 + ((i * 7919) % 900000)), d = base[0];
    const dups = [String(((Number(d) + 1) % 9) + 1) + base.slice(1), base[1] !== "0" && base[1] !== d ? base[1] + base[0] + base.slice(2) : null, "9" + base, base[1] !== "0" ? base.slice(1) : null].filter((x): x is string => x !== null);
    for (const dup of dups) {
      const set = fakeIds(S, [{ text: base, n: 5 }, { text: dup, n: 1 }]);
      const fb = fakeIdIn(set, S, base), fd = fakeIdIn(set, S, dup);
      assert.notEqual(fb[0], "0", `${base} → ${fb}`);
      assert.notEqual(fd[0], "0", `${dup} → ${fd} (base ${base} → ${fb})`);
      assert.notEqual(fd, fb);
      assert.ok(lev(fd, fb) <= 2, `${dup} → ${fd} vs ${base} → ${fb}`);
    }
  }
});

test("orgs and places: separators and case never change the fake, kind words stay, the shape comes back", () => {
  const core = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const org = fakeAny(S, "org", null, "Neurology of the Northlands");
  assert.match(org, /^Neurology of the [A-Z][a-z]+$/);
  for (const t of ["neurology-of-the-northlands", "neurology_of_the_northlands", "NEUROLOGY OF THE NORTHLANDS", "Neurology of the Northlands,"]) assert.equal(core(fakeAny(S, "org", null, t)), core(org), t);
  assert.equal(fakeAny(S, "org", null, "neurology-of-the-northlands"), org.toLowerCase().replace(/ /g, "-"));
  assert.equal(fakeAny(S, "org", null, "NEUROLOGY OF THE NORTHLANDS"), org.toUpperCase());
  const place = fakeAny(S, "place", null, "Fort Collins");
  assert.equal(fakeAny(S, "place", null, "FORT COLLINS"), place.toUpperCase());
  assert.equal(fakeAny(S, "place", null, "fort-collins"), place.toLowerCase().replace(/ /g, "-"));
  assert.match(fakeAny(S, "place", null, "Fort Collins, CO 80525"), /^[A-Z][a-z]+ [A-Z][a-z]+, CO \d{5}$/);
  assert.equal(fakeAny(S, "place", null, "Fort Collins, CO 80525").slice(0, place.length), place);
  assert.match(fakeAny(S, "other", null, "john.smith@example.com"), /^[a-z]+\.[a-z]+@[a-z]+\.[a-z]+$/);
  assert.equal(fakeAny(S, "place", null, "80134-8626").replace(/-/g, ""), fakeAny(S, "place", null, "801348626"));
  assert.match(fakeAny(S, "place", null, "4894 Oak St"), /^\d{4} [A-Z][a-z]+ St$/);
});

test("a long number with a 00-09 tail and trailing punctuation still terminates and keeps its shape", () => {
  for (const t of ["19705550100.", "123456789012301,", "1 (970) 555-0100.", "W12345678901.", "970555010005"]) {
    const f = fakeId(S, t);
    assert.equal(f.replace(/[0-9]/g, "9").replace(/[A-Za-z]/g, "L"), t.replace(/[0-9]/g, "9").replace(/[A-Za-z]/g, "L"), `${t} → ${f}`);
    assert.notEqual(f, t);
  }
});

test("a fake ZIP stays in the real ZIP's state", () => {
  const co = (z: string) => +z.slice(0, 3) >= 800 && +z.slice(0, 3) <= 816;
  const ga = (z: string) => (+z.slice(0, 3) >= 300 && +z.slice(0, 3) <= 319) || +z.slice(0, 3) === 398 || +z.slice(0, 3) === 399;
  for (const z of ["80226", "80631", "81001", "80202"]) assert.ok(co(fakeZip(S, z)), `${z} → ${fakeZip(S, z)}`);
  for (const z of ["30301", "31401", "39901"]) assert.ok(ga(fakeZip(S, z)), `${z} → ${fakeZip(S, z)}`);
  assert.ok(co(fakePlace(S, "Denver, CO 80226").split(" ").pop()!));
});

test("a fake ZIP is the same in every form, never a real ZIP, and never shared", () => {
  const co = Array.from({ length: 1700 }, (_, i) => `${800 + Math.floor(i / 100)}${String(i % 100).padStart(2, "0")}`).filter((_, i) => i % 3 === 0);
  const zips = fakeZips(S, ["80226", ...co]), f5 = zips.get("80226")!;
  const fakes = [...zips.values()];
  assert.equal(new Set(fakes).size, zips.size);
  assert.ok(fakes.every((f) => !zips.has(f) && +f.slice(0, 3) >= 800 && +f.slice(0, 3) <= 816));
  assert.equal(fakeZip(S, "80226-0163", "fake", zips).slice(0, 5), f5);
  assert.equal(fakeZip(S, "80226-0163", "fake", zips).replace("-", ""), fakeZip(S, "802260163", "fake", zips));
  assert.match(fakeZip(S, "80226-0163", "fake", zips), /^\d{5}-\d{4}$/);
  assert.equal(fakeZip(S, "(80226).", "fake", zips), `(${f5}).`);
  assert.equal(fakePlace(S, "CO 80226", "fake", { zips }), `CO ${f5}`);
  const ri = Array.from({ length: 80 }, (_, i) => `${i < 40 ? "028" : "029"}${String((i % 40) * 2).padStart(2, "0")}`);
  const riZips = fakeZips(S, ri, new Set(["02902"]));
  assert.ok(ri.every((z) => riZips.get(z) !== z && !riZips.has(riZips.get(z)!) && riZips.get(z) !== "02902"));
});

test("ZIP policy: first three digits, or hidden", () => {
  assert.equal(fakeZip(S, "80226-0163", "zip3"), "802xx");
  assert.equal(fakeZip(S, "80226", "hide"), "xxxxx");
  assert.equal(fakePlace(S, "Denver, CO 80226", "zip3").split(" ").pop(), "802xx");
});
