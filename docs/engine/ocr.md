# ocr

Stage 2. No model, free. Turns every scan file in a `transform` group into words with boxes per
page plus a page image, so a page can be addressed like text: locate points at words, write
paints over their boxes (scaled onto the source's own pixels), verify reads the repainted page back.

```bash
node engine/ocr/ocr.ts <folder> <survey.json> <out dir> [--python=<venv python>] [--block-pages=<n>] [--concurrency=<n>]
```

Every flag falls back to an environment variable (`OCR_PY`, `OCR_BLOCK_PAGES`,
`OCR_CONCURRENCY`), which is how the app sets them.

## Blocks and the window

The stage is one loop over blocks. Each scan file is first counted (`worker.py pages`, no rendering)
and cut into blocks of `--block-pages` pages (default 10; a 3-page file is one block of 3). Blocks go
through a sliding window of `--concurrency` slots: as one block returns the next starts, so the
window stays full and there are no waves. A file is merged as soon as its last block is back (blocks
by page index, the count must match, every page needs its PNG) and its OCR JSON written, so a stage
that dies part way resumes from the blocks already on disk. The blocks run in a pool of
`--concurrency` `worker.py serve` processes (default one per 4 vCPUs), models loaded once each, one
block per stdin line.

Measured on a c6i.2xlarge (4 cores, 8 vCPUs) with a synthetic page: one process runs
one onnxruntime thread per physical core and gives 0.50 pages/s at 49% CPU, two processes 0.60
pages/s at 93%, four 0.50 pages/s at 98%. OCR is CPU-bound, so past two workers only a bigger machine
helps.

The synthetic set for this stage is `node test/synth/gen-scans.ts <dir>` (100 files, about 570 pages,
every page carries a FILE/PAGE marker) with `node test/synth/check-ocr.ts <dir> <ocr dir>`, which
reads every marker back and fails on a page merged at the wrong index, a missing block or a result
attached to the wrong file.

## Word boxes

RapidOCR recognises a line and gives each word only a rough column range, so the worker fits every
word box to the ink (`snap` in `worker.py`). An edge that sits on or right next to ink is extended
outward to the word gap, by at most about a letter and a half; an edge in white space is pulled in
to the ink. The height comes from the connected ink that touches the word's body (plus small marks
such as dots inside the line's band), taken in slices along the word with the line's own top and
bottom read off its quad at that position, so a tilted line does not make its words taller.
Disconnected stroke tips of handwriting stay as specks outside a patch; they carry no identifier.

## Engine

RapidOCR: `engine/ocr-py/worker.py` in the venv at `OCR_PY` or `--python=` (PaddleOCR PP-OCRv6
small models on CPU, pypdfium2 for PDFs, Pillow for images). See `engine/ocr-py/README.md`.
Measured on 162 pages of a private synthetic test set, labeled by hand, with 966 labeled spans, RapidOCR reads 85% of the labeled values
and covers 90% of their boxes.

## Output

The OCR contract in `engine/lib/ocr.ts`, version 1:

- `<out>/pages.json`: `{contract, engine, created, pages[{file, page, width, height, lines, ocr, png}]}`
- `<out>/<safe>.json` per scan file: pages with `lines[{text, confidence, box, words[{text, start, end, box}]}]`, boxes in page pixel space
- `<out>/pages/<safe>-p<N>.png`: the page image the model reads and the viewer shows; the painter only takes its size

`<safe>` is the relative path with `/` replaced by `__`. A file whose OCR JSON already exists is
skipped, so a run that failed halfway picks up where it stopped and a run after adding files only
processes the new ones. To redo everything, delete the folder. The app does that when Re-run is
clicked on a finished OCR, which is how an existing repo picks up new OCR code (new word boxes, for
example); the stage itself never deletes.

## Known gaps

- Page PNGs are screen resolution (about 1200 px wide for a letter page). That is the reading image;
  the output keeps the source's own pixels for pages that are one image (`write.md`).
- Dense forms and handwriting are where OCR drops words; locate compensates by looking at the
  image, verify by re-reading the output.
