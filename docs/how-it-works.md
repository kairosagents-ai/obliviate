# How it works

For someone without context.

## What it does

You give it a folder of healthcare files: clinic notes, EHR exports, CSV, JSON, XML, scanned faxes
and insurance cards, in any layout, about one patient or many, with or without task files next to
them. It returns the same folder with every detail that identifies a real person replaced by a fake:
names, ids, phone numbers, addresses, clinics, dates. The replacements are consistent across every
file and every scanned page, all dates move by the same amount (whole weeks, or whole months when a
folder is graded by month), and everything else stays
byte for byte as it was. It then attacks its own output and reports every doubt as a place you can
click.

## The idea

The old way was search and replace: find the values, replace them everywhere. One wrong value
("Carole" is a name, but "OOP Carole" is a billing label) is then wrong everywhere, and nothing
proves what else changed. This engine never searches. It works on **places**: a model reads the
files and points at each identifying value where it stands (this file, this line, this column; or
this page, this box). Code then chooses one fake per
value, splices the fakes in at exactly those places, logs every change, and checks the result.
A model finds and judges; code addresses, links what is exact, writes and proves.

## One example through the seven steps

The folder has a note, an XML export and a scanned insurance card for one patient (all synthetic).

```
note.txt     line 3:  Pt Carole Smith (MRN 44812) seen 07/14/2024 at Wrenfield Neurology
export.xml   line 1:  <Patient first="Carole" last="Smith" dob="1972-06-29" mrn="44812"/>
card.jpg     page 1:  CAROLE A SMITH          (ink on a scan)
```

**1 survey.** A model reads samples of every kind of file and writes what the folder is: one
subject or many, the folder's "today", which file groups to transform and which to copy untouched,
and notes about who appears and what to watch. A human reads it, fixes anything, approves. The notes
go into every later prompt.

> subjects: one. note.txt, export.xml, card.jpg: transform. Notes: "a neurology patient, a clinic, a Medicare card".

**2 ocr.** Scanned pages become words with pixel positions plus a page image, so a page can be
addressed like text.

> card.jpg page 1: word "CAROLE" at box [60,250,199,37], "SMITH" at [306,250,193,37] …

**3 locate.** Every file to transform is sent to a model as labeled lines (`2:1|` = document 2,
line 1). The model answers with the label, the exact text, which occurrence on that line
and the kind. Code turns each answer into a column; an answer that does not land
on the text is asked again. Pages are sent as image plus words; the model answers with word
references, code turns them into boxes.

```
note.txt  line 3  at 3   "Carole"           name/first
note.txt  line 3  at 10  "Smith"            name/last
note.txt  line 3  at 21  "44812"            id
note.txt  line 3  at 33  "07/14/2024"       date
note.txt  line 3  at 47  "Wrenfield Neurology"  org
export.xml line 1 …     "Carole" "Smith" "1972-06-29" "44812"
card.jpg  page 1  box [60,250,199,37]  "CAROLE"  name/first
```

**4 resolve.** Every written date gets a calendar day plus a format from a model; code renders each
format back and rejects what does not reproduce the text. A date the format tokens cannot write as
it stands (an OCR typo, "Weds") comes with a corrected reading, and the check runs against that.

```
"07/14/2024" = 2024-07-14, format MM/DD/YYYY
"1972-06-29" = 1972-06-29, format YYYY-MM-DD
```

**5 map.** Code only, no model. Each fake is worked out from the value, its kind and the upload's
secret key, so the same value gets the same fake in every file and on every page, with nothing
stored between runs. A first name becomes a real first name with the same first letter, a last name
a real surname, an id keeps its length and character pattern, and a clinic keeps words like
Neurology. Code checks that no fake equals a real value from the folder and that no two values share
one. Dates move by one shift for the whole folder, derived from the secret, in whole weeks or whole
months per the policy.

```
Carole → Corinne     Smith → Hartley
44812 → 71306        Wrenfield Neurology → Ridgeview Neurology
shift −532 days (76 weeks, same weekday)
07/14/2024 → 01/29/2023    1972-06-29 → 1971-01-14
```

**6 write.** Builds the output folder with the same tree. Text: each replacement is spliced at its
line and column, right to left, and the stage stops if the text there is not what locate saw.
Scans: a patch in the page's own paper colour with the fake drawn to fit in the page's ink colour,
a black bar on signatures, a blank patch on rotated margin stamps, pages re-assembled into the same
PDF, TIFF or JPEG. Other files copied as is. Every change goes to a log, and a one-page
`OBLIVIATE-SUMMARY.md` at the root of the output says what was done, under which rules, and what was
left as it was.

```
note.txt line 3:  Pt Corinne Hartley (MRN 71306) seen 01/29/2023 at Ridgeview Neurology
export.xml:       <Patient first="Corinne" last="Hartley" dob="1971-01-14" mrn="71306"/>
card.jpg page 1:  patch at [60,250,199,37] with CORINNE
log:  note.txt 3 @3 "Carole" → "Corinne"   (and so on, 11 lines)
```

**7 verify.** On demand, from a button on the finished deployment: it is the slowest stage and only
needed when the output ships. Code replays the log backwards: every text file must come back byte for byte, which
proves nothing outside the logged spans changed. Code searches the output, repainted pages
included, for every real value. A model reads the output as an attacker, told which values
are the deliberate fakes, and reports anything else that could identify someone. A judge model
reviews every replacement before and after and a sample of whole files. Each doubt is a place in a
file.

> roundtrip: 2 of 2 files restore. leak: "Carole", "Smith", "44812", "Wrenfield Neurology", "07/14/2024" … not found. attacker: the card still says "Medicare": a government program, not a person; shown for a human. diff: 11 replacements, no problem. verdict: 1 finding.

## Why it holds

- **Consistency** comes from the fake being a function of the value and the secret: the same real value gets the same fake at every place it was found, pages included, anywhere in the upload, with no table to carry around. Each upload has its own key, so a second upload gets different fakes. Put files whose fakes must match in one zip. One date shift for the folder keeps every interval (and every weekday, when the shift is in weeks).
- **Nothing else changes** because writing is splicing at addresses, and the roundtrip proves it: if replaying the log does not restore the original, the run is wrong.
- **Models decide, code checks.** Every model answer is validated against something it cannot fake: an address must land on the text, a date format must render back, a fake must not be a real value and must keep the id's shape. What fails is rejected and shown, never patched over.
- **Data defects survive.** A misspelled name is a variant whose fake is a misspelling of the fake; duplicates stay duplicates; two people sharing a surname stay two people. Tasks often test exactly those defects.
- **Verification does not take the finding model's word.** Code proves the mechanics; the verify model attacks the output and reviews the changes; a human judges the findings with the original next to the output.
- **Scans are first class.** Words from OCR give every page value a box; the fake is painted in place, and the repainted page is read back by OCR to check that nothing real is still legible.

## Limits today

- Measured on a private synthetic test set of 552 scanned pages and 100 text files, labeled by hand: 98.4% of the identifying values are gone from the output, ±1 point. What is left is mostly organisation names in cut-off or OCR-garbled forms, ids on forms, and a few places and web addresses.
- A scanned page that is one image keeps its own pixels: same resolution, bit depth and compression, so the output is about the size of the input. A page assembled from several images or carrying real text is flattened into one 200 dpi picture, which is softer, larger, and loses the text layer. Lossless colour scans come back as JPEG at the same size.
- A value next to a patch can lose a letter: the patch is padded a few pixels, and on dense forms that reaches the label on the left or the next column.
- Findings are shown, not acted on: no accept or fix button yet, and no second pass that starts from them.
- File and folder names are rewritten only in the zip, and only with values found in the content. A date or a name that appears only in a file name keeps its real value, and a reference can break when the name and the content were read differently.
- `OBLIVIATE-SUMMARY.md` in the zip names the repo. By default the repo name is the uploaded zip's file name, so a patient's name in that file name reaches the zip. Give the repo a name at upload to avoid it.
- What counts as identifying is the policy's call, and the default is strict: every address and every organisation tied to the patient is replaced, a payer keeps only its name. A consumer who needs lab or agency names kept has to say so in the policy.

Commands, flags and formats are in [the engine docs](engine/README.md) and [`engine/CONTRACT.md`](../engine/CONTRACT.md).
