# ocr-py

The OCR and painting worker: `worker.py ocr` renders a scan's pages, runs RapidOCR (PaddleOCR PP-OCRv6 small models, ONNX, CPU) and writes the OCR contract (`engine/lib/ocr.ts`) plus page PNGs; `worker.py paint` paints patches and re-assembles PDF, TIFF, JPEG or PNG from a paint spec; `worker.py render` writes one page as a PNG for the survey. Every page is read twice, once with RapidOCR's line-direction check and once without, and each line keeps the reading the recogniser is more sure of: the check turns upside-down lines the right way up, but on noisy pages it also flips upright lines, which then read as garbage (204 of 6,916 lines on the *Paint It, Black* hard tier, 81 of 138 pages). Word boxes are snapped to the word's own ink (`--no-snap` turns that off): the recogniser only gives a rough column range per word, so an edge that sits on or right next to ink is extended to the word gap, by at most about a letter and a half, and the height is taken from the ink connected to the word's body, following the line's tilt through the line's quad.

Venv (Python 3.12):

```bash
python3 -m venv .venv
.venv/bin/pip install -r engine/ocr-py/requirements.txt
```

The stages find it through `--python=` or `OCR_PY`; default `.venv/bin/python`.

```bash
.venv/bin/python engine/ocr-py/worker.py ocr <out dir> <scan file> --png-dir=<out dir>/pages --png-prefix=<safe name> [--pages=A-B]
.venv/bin/python engine/ocr-py/worker.py ocr-batch <jobs.json>     # [{file, json, png_dir, png_prefix, pages?: [A, B]}], models loaded once; what verify's re-read runs
.venv/bin/python engine/ocr-py/worker.py serve                     # models loaded once, then one job per stdin line (same fields), one JSON line back per job; the ocr stage's local pool
.venv/bin/python engine/ocr-py/worker.py pages <files.json>        # page count per file without rendering; how the stage cuts blocks
.venv/bin/python engine/ocr-py/worker.py paint <spec.json>
.venv/bin/python engine/ocr-py/worker.py render <file> <page, 1-based> <png>   # one page as a PNG; what the survey's previews run
```

`--pages=A-B` renders and reads only that range (1-based, inclusive); the JSON keeps the pages'
absolute `index`, so the stage can merge blocks of one file by index.

`requirements.txt` is pinned to exact versions, so a rebuild cannot change what OCR returns.

`worker.py paint` paints on the source's own pixels when the spec names the source file (`src` on a job, `index` on a page): for a PDF page that is one upright full-page image it takes that embedded image, scales the boxes to its grid, and writes it back at the same pixel and page size, 1-bit as Group 4; a JPG keeps its quantisation tables; any other page is rendered at 200 dpi. Without `src` it paints on the page PNG. It prints one `page` line per painted page for write's progress.

Measured on 162 hand-labeled pages (966 labeled spans): reads 85% of the labeled values and covers 90% of their boxes before snapping, 0.74 s/page on an M4 Pro.
