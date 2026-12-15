import io
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageSequence

MAX_SIDE = 1568
PDF_DPI = 200
DARK = 160


def fail(msg):
    print(msg, file=sys.stderr)
    sys.exit(1)


def page_count(path):
    if path.suffix.lower() == ".pdf":
        import pypdfium2 as pdfium
        return len(pdfium.PdfDocument(str(path)))
    return getattr(Image.open(path), "n_frames", 1)


def render_pages(path, first=1, last=None):
    ext = path.suffix.lower()
    if ext == ".pdf":
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument(str(path))
        for i in range(first - 1, len(doc) if last is None else min(last, len(doc))):
            yield i, doc[i].render(scale=PDF_DPI / 72).to_pil().convert("RGB")
    else:
        im = Image.open(path)
        n = getattr(im, "n_frames", 1)
        for i in range(first - 1, n if last is None else min(last, n)):
            im.seek(i)
            yield i, im.convert("RGB")


def parse_pages(text):
    first, last = text.split("-")
    return int(first), int(last)


def downscale(im):
    s = min(1.0, MAX_SIDE / max(im.size))
    return im if s == 1.0 else im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)


def corners(q):
    pts = sorted(((float(p[0]), float(p[1])) for p in q), key=lambda p: p[0])
    (tl, bl), (tr, br) = sorted(pts[:2], key=lambda p: p[1]), sorted(pts[2:], key=lambda p: p[1])
    return tl, tr, br, bl


def snap(gray, box, quad, nchars):
    import cv2
    x, y, w, h = box
    H, W = gray.shape
    (tlx, tly), (trx, try_), (brx, bry), (blx, bly) = corners(quad)

    def band(px):
        t = 0 if trx == tlx else min(1, max(0, (px - tlx) / (trx - tlx)))
        return tly + t * (try_ - tly), bly + t * (bry - bly)

    def grow(edge, step):
        top, bot = band(edge)
        lh = max(4.0, bot - top)
        gap, near = max(2, int(round(0.18 * lh))), max(1, int(round(0.08 * lh)))
        reach = int(round(min(1.2 * lh, 1.6 * w / max(1, nchars))))
        r0, r1 = max(0, int(round(top + 0.2 * lh))), min(H, int(round(bot - 0.2 * lh)))
        if r1 <= r0:
            return edge
        lo, hi = max(0, edge - reach - 1), min(W, edge + reach + 2)
        ink = (gray[r0:r1, lo:hi] < DARK).any(axis=0)

        def at(c):
            return bool(ink[c - lo]) if lo <= c < hi else False

        if not any(at(c) for c in range(edge - (near if step < 0 else 0), edge + (near if step > 0 else 0) + 1)):
            return edge
        blank, last = 0, edge
        for k in range(1, reach + 1):
            c = edge + step * k
            if c < 0 or c >= W:
                break
            if at(c):
                blank, last = 0, c
            else:
                blank += 1
                if blank >= gap:
                    return last
        return edge

    left, right = grow(max(0, int(round(x))), -1), grow(min(W - 1, int(round(x + w)) - 1), 1)
    if right <= left:
        return box
    mid = band((left + right) / 2)
    width = max(8, int(round(3 * max(4.0, mid[1] - mid[0]))))
    x0s, y0s, x1s, y1s = [], [], [], []
    for s0 in range(left, right + 1, width):
        s1 = min(right, s0 + width - 1)
        top, bot = band((s0 + s1) / 2)
        lh = max(4.0, bot - top)
        e0, e1 = max(0, int(round(top - 0.35 * lh))), min(H, int(round(bot + 0.35 * lh)))
        if e1 <= e0:
            continue
        n, _, stats, _ = cv2.connectedComponentsWithStats((gray[e0:e1, s0:s1 + 1] < DARK).astype(np.uint8), connectivity=8)
        c0, c1 = top + 0.25 * lh - e0, bot - 0.25 * lh - e0
        for k in range(1, n):
            cx, cy, cw, ch, area = (int(v) for v in stats[k])
            body = cy <= c1 and cy + ch >= c0
            mark = area <= (0.3 * lh) ** 2 and top - e0 <= cy + ch / 2 <= bot - e0
            if body or mark:
                x0s.append(s0 + cx)
                y0s.append(e0 + cy)
                x1s.append(s0 + cx + cw)
                y1s.append(e0 + cy + ch)
    if not x0s:
        return box
    nb = [min(x0s), min(y0s), max(x1s) - min(x0s), max(y1s) - min(y0s)]
    if nb[2] * nb[3] < 0.15 * max(1, w * h):
        return box
    return nb


def quad_to_box(q):
    xs = [float(p[0]) for p in q]
    ys = [float(p[1]) for p in q]
    return [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)]


def read_lines(engine, arr, use_cls):
    res = engine(arr, return_word_box=True, use_cls=use_cls)
    if res.boxes is None:
        return []
    word_results = getattr(res, "word_results", None) or ()
    return [{"quad": quad, "text": text, "score": float(score), "words": word_results[i] if i < len(word_results) else ()} for i, (quad, text, score) in enumerate(zip(res.boxes, res.txts, res.scores))]


def quad_key(quad):
    return tuple(round(float(v), 1) for p in quad for v in p)


def best_of(checked, plain):
    in_plain = {quad_key(line["quad"]) for line in plain}
    out, j = [], 0
    for line in checked:
        key = quad_key(line["quad"])
        if key not in in_plain:
            out.append(line)
            continue
        while quad_key(plain[j]["quad"]) != key:
            out.append(plain[j])
            j += 1
        out.append(line if line["score"] >= plain[j]["score"] else plain[j])
        j += 1
    return out + plain[j:]


def ocr_image(engine, im, no_snap):
    arr = np.array(im)
    gray = np.array(im.convert("L"))
    lines = []
    for line in best_of(read_lines(engine, arr, True), read_lines(engine, arr, False)):
        quad, text, score = line["quad"], line["text"], line["score"]
        lbox = quad_to_box(quad)
        words = []
        wr = line["words"]
        items = [wr] if (len(wr) == 3 and isinstance(wr[0], str)) else list(wr)
        cursor = 0
        for item in items:
            if not (isinstance(item, (tuple, list)) and len(item) >= 3 and isinstance(item[0], str)):
                continue
            wtext, wbox = item[0], quad_to_box(item[2])
            at = text.find(wtext, cursor)
            if at < 0:
                at = cursor
            start, end = at, at + len(wtext)
            cursor = end
            words.append({"text": wtext, "start": start, "end": end, "box": [round(v) for v in (wbox if no_snap else snap(gray, wbox, quad, len(wtext)))]})
        lines.append({"text": text, "confidence": score, "box": [round(v) for v in lbox], "words": words})
    return lines


def ocr_file(engine, path, json_path, png_dir, png_prefix, no_snap, pages=None, quiet=False):
    started = time.time()
    first, last = pages if pages else (1, None)
    done = []
    for index, page in render_pages(path, first, last):
        im = downscale(page)
        if png_dir and png_prefix:
            Path(png_dir).mkdir(parents=True, exist_ok=True)
            im.save(Path(png_dir) / f"{png_prefix}-p{index + 1}.png")
        lines = ocr_image(engine, im, no_snap)
        done.append({"index": index, "width": im.width, "height": im.height, "lines": lines, "barcodes": [], "ink": None})
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(json.dumps({"file": path.name, "pages": done}))
    if not quiet:
        words = sum(len(l["words"]) for p in done for l in p["lines"])
        print(f"{path.name}: {len(done)} pages, {words} words, {time.time() - started:.1f}s", flush=True)
    return len(done)


def cmd_ocr(args):
    no_snap = "--no-snap" in args
    pages = next((parse_pages(a.split("=", 1)[1]) for a in args if a.startswith("--pages=")), None)
    args = [a for a in args if not a.startswith("--")]
    png_prefix = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--png-prefix=")), None)
    png_dir = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--png-dir=")), None)
    if len(args) < 2:
        fail("usage: worker.py ocr <out dir> <file> [--png-dir=DIR --png-prefix=NAME] [--pages=A-B] [--no-snap]")
    out, path = Path(args[0]), Path(args[1])
    from rapidocr import RapidOCR
    ocr_file(RapidOCR(), path, out / f"{path.name}.json", png_dir, png_prefix, no_snap, pages)


def cmd_ocr_batch(args):
    no_snap = "--no-snap" in args
    args = [a for a in args if not a.startswith("--")]
    if len(args) < 1:
        fail("usage: worker.py ocr-batch <jobs.json> [--no-snap]   jobs: [{file, json, png_dir, png_prefix, pages?: [A, B]}]")
    jobs = json.loads(Path(args[0]).read_text())
    from rapidocr import RapidOCR
    engine = RapidOCR()
    for job in jobs:
        ocr_file(engine, Path(job["file"]), Path(job["json"]), job.get("png_dir"), job.get("png_prefix"), no_snap, job.get("pages"))


def cmd_serve(args):
    no_snap = "--no-snap" in args
    from rapidocr import RapidOCR
    engine = RapidOCR()
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        if not line.strip():
            continue
        job = json.loads(line)
        try:
            n = ocr_file(engine, Path(job["file"]), Path(job["json"]), job.get("png_dir"), job.get("png_prefix"), no_snap, job.get("pages"), quiet=True)
            print(json.dumps({"done": job["json"], "pages": n}), flush=True)
        except Exception as e:
            print(json.dumps({"error": f"{job.get('file')}: {e!r}"}), flush=True)


def cmd_pages(args):
    if len(args) < 1:
        fail("usage: worker.py pages <files.json>   prints {path: page count}")
    files = json.loads(Path(args[0]).read_text())
    print(json.dumps({f: page_count(Path(f)) for f in files}))


def cmd_render(args):
    if len(args) < 3:
        fail("usage: worker.py render <file> <page, 1-based> <png>")
    path, page, png = Path(args[0]), int(args[1]), Path(args[2])
    for _, im in render_pages(path, page, page):
        png.parent.mkdir(parents=True, exist_ok=True)
        downscale(im).save(png)
        return
    fail(f"{path.name} has no page {page}")


def font_for(size):
    for cand in ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/System/Library/Fonts/Helvetica.ttc", "/Library/Fonts/Arial.ttf"):
        if os.path.exists(cand):
            try:
                font = ImageFont.truetype(cand, size)
                font.getlength("A")
                return font
            except Exception:
                pass
    return ImageFont.load_default(size=size)


def tones(arr, x, y, w, h):
    H, W = arr.shape[:2]
    m = max(2, int(h * 0.3))
    x0, y0, x1, y1 = max(0, int(x) - m), max(0, int(y) - m), min(W, int(x + w) + m), min(H, int(y + h) + m)
    px = arr[y0:y1, x0:x1].reshape(-1, 3).astype(np.int32)
    if len(px) == 0:
        return (255, 255, 255), (13, 13, 13)
    lum = px.mean(axis=1)
    paper = np.median(px[lum >= np.percentile(lum, 50)], axis=0)
    dark = px[lum <= np.percentile(lum, 10)]
    ink = np.median(dark, axis=0) if len(dark) else paper
    if paper.mean() - ink.mean() < 40:
        ink = np.array([13, 13, 13])
    return tuple(int(v) for v in paper), tuple(int(v) for v in ink)


def native_page(src, index):
    path = Path(src)
    if path.suffix.lower() == ".pdf":
        import pypdfium2 as pdfium
        import pypdfium2.raw as raw
        page = pdfium.PdfDocument(str(path))[index]
        pw, ph = page.get_size()
        images = list(page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE], max_depth=2))
        if len(images) == 1 and page.get_rotation() == 0:
            l, b, r, t = images[0].get_bounds()
            m = images[0].get_matrix().get()
            px, py = images[0].get_px_size()
            upright = m[0] > 0 and m[3] > 0 and abs(m[1]) < 1e-6 and abs(m[2]) < 1e-6
            if upright and (r - l) >= 0.97 * pw and (t - b) >= 0.97 * ph and px > 0 and py > 0:
                im = images[0].get_bitmap(render=False).to_pil()
                seen = np.asarray(page.render(scale=0.15, grayscale=True).to_pil()).mean()
                if (np.asarray(im.convert("L").resize((64, 64))).mean() >= 128) != (seen >= 128):
                    from PIL import ImageOps
                    im = ImageOps.invert(im.convert("L"))
                bpp = images[0].get_metadata().bits_per_pixel
                if bpp == 1:
                    im = im.convert("L").point(lambda v: 255 if v >= 128 else 0).convert("1", dither=Image.Dither.NONE)
                return im, (px / ((r - l) / 72), py / ((t - b) / 72)), {}
        return page.render(scale=PDF_DPI / 72).to_pil(), (PDF_DPI, PDF_DPI), {}
    im = Image.open(path)
    im.seek(index)
    dpi = im.info.get("dpi", (PDF_DPI, PDF_DPI))
    keep = {}
    if im.format == "JPEG":
        from PIL import JpegImagePlugin
        keep = {"qtables": im.quantization, "subsampling": JpegImagePlugin.get_sampling(im)}
    return im.copy(), (float(dpi[0] or PDF_DPI), float(dpi[1] or PDF_DPI)), keep


def depth_of(im):
    if im.mode == "1":
        return "1"
    gray = np.asarray(im.convert("L"))
    mid = np.count_nonzero((gray > 24) & (gray < 232)) / gray.size
    if mid < 0.004:
        return "1"
    if im.mode in ("L", "LA", "I;16", "I"):
        return "L"
    rgb = np.asarray(im.convert("RGB")).astype(np.int16)
    tinted = np.count_nonzero((np.abs(rgb[..., 0] - rgb[..., 1]) > 12) | (np.abs(rgb[..., 1] - rgb[..., 2]) > 12)) / gray.size
    return "L" if tinted < 0.001 else "RGB"


def paint_page(page, src=None):
    reading = Image.open(page["png"])
    native, kx, ky = None, 1.0, 1.0
    if src is not None and page.get("index") is not None:
        native, dpi, keep = native_page(src, page["index"])
        depth = depth_of(native)
        kx, ky = native.width / reading.width, native.height / reading.height
        page = {**page, "boxes": [{**b, **{f: b[f] * (kx if f in ("x", "w", "iw") else ky) for f in ("x", "y", "w", "h", "iw", "ih", "lh") if f in b}} for b in page["boxes"]]}
    im = (native if native is not None else reading).convert("RGB")
    arr = np.array(im)
    d = ImageDraw.Draw(im)
    inks = []
    for b in page["boxes"]:
        x, y, w, h = b["x"], b["y"], b["w"], b["h"]
        paper, ink = tones(arr, x, y, w, h)
        inks.append(ink)
        d.rectangle([x, y, x + w, y + h], fill=(0, 0, 0) if b.get("fill") == "black" else paper)
    sq = kx / ky
    heights = sorted(b.get("lh", b.get("ih", b["h"])) * sq for b in page["boxes"] if b.get("text"))
    cap = heights[len(heights) // 2] * 1.1 if heights else 0
    for b, ink in zip(page["boxes"], inks):
        x, y, w, h = b["x"], b["y"], b["w"], b["h"]
        text = b.get("text")
        if not text:
            continue
        ih, iw = b.get("lh", b.get("ih", h)) * sq, b.get("iw", w)
        size = max(4, int(min(ih * 1.0, cap)))
        avail = iw - 2
        while size > 4:
            f = font_for(size)
            tw = d.textlength(text, font=f)
            if tw <= avail:
                break
            size = int(size * 0.9)
        if size < 7:
            continue
        f = font_for(size)
        tw = d.textlength(text, font=f)
        asc, desc = f.getmetrics()
        bw, bh = max(1, int(round(w))), max(1, int(round(h)))
        lh = max(1, int(round(h * sq)))
        layer = Image.new("RGBA", (bw, lh), (0, 0, 0, 0))
        ImageDraw.Draw(layer).text((max(1, (bw - tw) / 2), (lh - (asc + desc)) / 2), text, fill=tuple(ink) + (255,), font=f)
        if lh != bh:
            layer = layer.resize((bw, bh), Image.LANCZOS)
        im.paste(layer, (int(round(x)), int(round(y))), layer)
    if native is not None:
        im = im.convert("L").point(lambda v: 255 if v >= 128 else 0).convert("1", dither=Image.Dither.NONE) if depth == "1" else im.convert("L") if depth == "L" else im
        im.info["dpi"] = dpi
        im.info["keep"] = keep
    if page.get("out"):
        Path(page["out"]).parent.mkdir(parents=True, exist_ok=True)
        (im.convert("RGB").resize(reading.size, Image.LANCZOS) if native is not None else im.copy()).save(page["out"])
    return im


def cmd_paint(args):
    if not args:
        fail("usage: worker.py paint <spec.json>")
    spec = json.loads(Path(args[0]).read_text())
    for job in spec["jobs"]:
        images = []
        for p in job["pages"]:
            images.append(paint_page(p, job.get("src")))
            print("page", flush=True)
        out = Path(job["out"])
        out.parent.mkdir(parents=True, exist_ok=True)
        fmt = job["format"]
        if job.get("src"):
            dpi = images[0].info.get("dpi", (PDF_DPI, PDF_DPI))
            if fmt == "pdf":
                parts = []
                for im in images:
                    buf = io.BytesIO()
                    im.save(buf, "PDF", dpi=im.info.get("dpi", dpi), **({} if im.mode == "1" else {"quality": 85}))
                    parts.append(buf.getvalue())
                if len(parts) == 1:
                    out.write_bytes(parts[0])
                else:
                    import pypdfium2 as pdfium
                    merged = pdfium.PdfDocument.new()
                    for part in parts:
                        merged.import_pages(pdfium.PdfDocument(part))
                    merged.save(str(out))
            elif fmt == "tiff":
                bilevel = all(im.mode == "1" for im in images)
                frames = images if bilevel else [im if im.mode != "1" else im.convert("L") for im in images]
                frames[0].save(out, "TIFF", save_all=True, append_images=frames[1:], compression="group4" if bilevel else "tiff_lzw", dpi=dpi)
            elif fmt == "jpeg":
                keep = images[0].info.get("keep") or {"quality": 90}
                images[0].convert("L" if images[0].mode in ("1", "L") else "RGB").save(out, "JPEG", dpi=(int(dpi[0]), int(dpi[1])), **keep)
            elif fmt == "png":
                images[0].save(out, "PNG", dpi=dpi)
            else:
                fail(f"unknown format {fmt}")
        elif fmt == "pdf":
            images[0].save(out, "PDF", save_all=True, append_images=images[1:], resolution=PDF_DPI)
        elif fmt == "tiff":
            gray = [im.convert("L") for im in images]
            gray[0].save(out, "TIFF", save_all=True, append_images=gray[1:], compression="tiff_lzw")
        elif fmt == "jpeg":
            images[0].save(out, "JPEG", quality=90)
        elif fmt == "png":
            images[0].save(out, "PNG")
        else:
            fail(f"unknown format {fmt}")
        print(f"wrote {out} ({len(images)} pages)")


if __name__ == "__main__":
    cmd, rest = (sys.argv[1] if len(sys.argv) > 1 else ""), sys.argv[2:]
    if cmd == "ocr":
        cmd_ocr(rest)
    elif cmd == "ocr-batch":
        cmd_ocr_batch(rest)
    elif cmd == "serve":
        cmd_serve(rest)
    elif cmd == "pages":
        cmd_pages(rest)
    elif cmd == "paint":
        cmd_paint(rest)
    elif cmd == "render":
        cmd_render(rest)
    else:
        fail("usage: worker.py ocr|ocr-batch|serve|pages|paint|render ...")
