# write

Stage 6, local and free. Builds the output folder: the same tree, with each replacement spliced in
at its address, scans repainted, everything else copied byte for byte. Every change is logged so
verify can replay it.

```bash
node engine/write/write.ts <folder> <survey.json> <map dir> <ocr dir> <out dir> [--python=<venv python>] [--label=<text for the summary sheet>]
```

Refuses while any inventory group still has fate `unknown`: the operator decides in the survey
first.

## Text

For each file in a `transform` group, replacements are grouped by line and applied right to left
so earlier columns stay valid. Before each splice the stage checks that the text at the address
is exactly the located value and stops with the file, line and column if it is not: that means the
input changed since locate and nothing is guessed. When replacements on a line overlap (locate tagging a
full org name and one of its parts, or a datetime and the date inside it), the longest span wins:
spans are taken longest first, any span that intersects one already taken is skipped and flagged
(`overlap`, naming the span applied instead), and the survivors are spliced right to left. One
with no fake (an unparsed date) is left in place and flagged (`left-in-place`). A `.json` file that parsed on
input must parse after the splices, or the stage stops naming the file: a fake that broke the
file's shape is a bug in `engine/lib/fake.ts`, not something to ship.

## Scans

Boxes come from locate in OCR page space and are scaled to the page PNG's size (read from the PNG
header). Each value becomes patches over its boxes, padded by a fifth of the box's short side
(2 px minimum, 6 px maximum),
with the fake drawn to fit in the largest box; a `box` action (signatures) becomes black patches. A
vertical box (taller than 2.5× its width and over 60 px) is patched without a fake and flagged
`blanked`, and so is a `blank` action (a date resolve could not read). The painter sizes each fake from its OCR line: write passes the tallest word ink height
on the line the value stands on (`lh` in the paint spec; the box's own height for a region with no
words), because a word box that hugs a word without ascenders is shorter than the print around it.
The fake is shrunk to fit the box's width, capped at 1.1× the page's median, clips the drawing to the patch so a fake can
never spill into a neighbouring line, and leaves the patch blank below 7 px rather than drawing an
unreadable fake. A patch takes the page's own paper colour and the fake the page's own ink
colour, both sampled from the pixels around the box (the lighter half is paper, the darkest tenth is
ink, with a dark-grey default when the two are not far enough apart), and the painter fills every
patch on a page before it writes any fake, so a later patch cannot wipe a neighbouring one. A scan is painted on the source's own pixels: for a PDF page that is one upright full-page image, the painter takes that embedded image as it is, scales the boxes to its pixel grid (x and y separately, fax pixels are often not square), paints, and writes it back at the same pixel and page size, 1-bit as 1-bit Group 4; a JPG is re-saved with the source's quantisation tables. A page assembled from several images or carrying real text has no single pixel grid and is flattened at 200 dpi colour. On 25 files of the labeled test set the output is 0.9× the size of the originals and untouched text is pixel-identical. The page PNG kept for the viewer is a downscaled copy of the painted native page. One JSON spec drives
the painter, `engine/ocr-py/worker.py paint` (Pillow). The painted page PNGs are also kept under `<out>/pages/` for
the app's after view and for verify's re-OCR.

Painting runs on every core. A scan file is one job that reads its own source and
writes its own output, so write splits the jobs into one part per CPU core, balanced by page count,
and starts one painter per part at the same time; `paint-spec.json` stays the full list and the
per-part specs under `paint-parts/` are removed when the painters finish.

Files in `keep-working` and `copy` groups are copied unchanged. A binary file in a `transform`
group is left out and flagged (`not-written`).

## Names in the zip

`out/` keeps the input's file and folder names, so the app can show each file next to its
original. `out.zip` renames them, with code and no model. The only source is map's `values` and
`dates`, so a name changes only where the content held the same text. The code is
`engine/lib/rename.ts`.

Code rewrites each file and folder name on its own, by these rules:

- A value matches whole tokens only. A token is a run of letters or a run of digits, so
  `Smith2022` holds `Smith`, and `Smithson` doesn't.
- Longer values go first, so `John Smith` wins over `Smith`.
- A value of several words matches only with the separators it has in the content.
- The fake takes the name's case: `smith-john` becomes `hartley-jacob`, and `SMITH` becomes
  `HARTLEY`. Dates follow the same rule.
- Values of 2 characters or fewer are skipped.
- A slash in a fake becomes a dash, so a date faked to `05/2022` under month precision becomes
  `05-2022` in a name, and no path gains a level.
- A file's extension never changes. The extension is a dot and 1 to 5 letters or digits at the
  end of a file name. Folders have no extension.
- `OBLIVIATE-SUMMARY.md` keeps its name.

The new name depends on the name alone. A folder gets the same new name at every depth, and a
reference in the content, faked with the same values, usually points at the renamed file.

Two names in one folder can come out the same. Names that didn't change keep theirs. A new name
that equals another, ignoring case and Unicode normalisation, gets `-2` (then `-3`) before the
extension, and everything inside a renamed folder follows it. A name over 255 bytes is cut at the
end of its stem. The stage log says how many paths changed and which names got a number.

The zip is built from copies in `<out>/zip/`, which is removed afterwards. On a disk that supports
clones, such as APFS or Btrfs, the copies share blocks with `out/`.

## Output

- `out/`: the de-identified tree, under the input's own names
- `out.zip`: `out/` with file and folder names rewritten
- `out/OBLIVIATE-SUMMARY.md`: one page for whoever receives the zip: the `--label` and the date, what was done (text files rewritten, scans repainted with pages, files copied), replacements by kind, the rules in force one line per group, how dates moved (the unit, never the offset), and what was left as it was (left in place, blanked, not written; overlaps are not listed). No values, no cost. Skipped with a `not-written` flag if the input already has a file of that name at its root
- `log.jsonl`: `{kind: "text", file, line, at, old, new, type}` and `{kind: "page", file, page, boxes, old, new, action, type}`; replaying it backwards must restore every text file
- `summary.json`: `counts {copied, rewritten, painted, binary, changes, textChanges, pageChanges, boxes}`, `files[{file, how, changes}]`
- `flags.jsonl`: `left-in-place`, `overlap`, `blanked` (a vertical stamp or an unreadable date patched without a fake), `not-written`
- `pages/<safe>-p<N>.png`, `paint-spec.json`

## Timing

A test sample of 100 text files and 552 pages (about 14,900 replacements): 1.5 to 3 minutes, nearly all of it painting and re-assembling. Progress counts files, then painted pages, then the zip (`files + pages + 1` units), so the bar moves through the painting.

## Known gaps

- A page assembled from several images, or one with real text, is flattened into one 200 dpi picture:
  softer, larger, and the text layer is lost. Lossless colour scans come back as JPEG at the same
  pixel size, and a page with only faint colour may be stored grey.
- A patch is padded a few pixels and on dense forms can clip a neighbouring label or the next column.
- Painted text is plain DejaVu Sans (Helvetica or Arial where that is missing) in a fitted size; a reader sees the patch.
- Names change only in the zip, and only where the same text was found in the content. These keep
  their real value in a name:
  - a date written one way in the name (`2025-07-08`) and another way in the files (`07/08/2025`)
  - a surname that appears only in file names
  - a value of 2 characters or fewer (`Ng` in `Ng_Anh.pdf`)
  - a value of several words with other separators (`Wrenfield_Neurology` when the content says
    `Wrenfield Neurology`)
  - a name glued to another (`SmithJohn.pdf`, `SMITHJ~1.PDF`)
  - the ending of a name that looks like an extension (`Smith` in `notes.Smith`)
- A faked value that is also a common word changes that word in every name. If the first name
  `Bill` was faked, `bill-2025.pdf` changes too.
- A reference in the content breaks when the name and the reference were read differently, when a
  name got `-2` or was cut at 255 bytes, when the fake held a slash (the reference has `05/2022`,
  the name has `05-2022`), and inside Word, Excel or zip files.
- Verify reads `out/`, so it doesn't check the names in the zip.
- `OBLIVIATE-SUMMARY.md` prints the `--label` as given. The app passes the repo's name, which is the
  name given at upload or else the uploaded zip's file name. A patient's name in it reaches the
  sheet.
