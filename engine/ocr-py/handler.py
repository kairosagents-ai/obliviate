import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from urllib.parse import quote

TIMEOUT = 120


def call(method, url, token, data=None, content_type=None):
    headers = {"X-Token": token}
    if content_type:
        headers["Content-Type"] = content_type
    return urllib.request.urlopen(urllib.request.Request(url, data=data, method=method, headers=headers), timeout=TIMEOUT)


def handler(event, context):
    t0 = time.time()
    base, token, safe, name = event["base"], event["token"], event["safe"], event["name"]
    first, last = event["pages"]
    work = Path("/tmp/work")
    shutil.rmtree(work, ignore_errors=True)
    (work / "in").mkdir(parents=True)
    out = work / "out"
    (out / "pages").mkdir(parents=True)
    f = work / "in" / name
    with call("GET", f"{base}/file/{quote(safe)}", token) as r, open(f, "wb") as w:
        shutil.copyfileobj(r, w)
    t1 = time.time()
    r = subprocess.run([sys.executable, "worker.py", "ocr", str(out), str(f), f"--png-dir={out / 'pages'}", f"--png-prefix={safe}", f"--pages={first}-{last}"], capture_output=True, text=True, cwd=os.environ["LAMBDA_TASK_ROOT"], env={**os.environ, "HOME": "/tmp"})
    t2 = time.time()
    if r.returncode:
        raise RuntimeError(f"worker exited {r.returncode}: {r.stderr[-3000:]}")
    call("PUT", f"{base}/result/{quote(safe)}/{first}-{last}.json", token, (out / f"{name}.json").read_bytes(), "application/json").close()
    pngs = sorted((out / "pages").glob("*.png"))
    for png in pngs:
        call("PUT", f"{base}/result/{quote(safe)}/{png.name[len(safe) + 1:]}", token, png.read_bytes(), "image/png").close()
    t3 = time.time()
    return {"file": safe, "pages": len(pngs), "download_s": round(t1 - t0, 2), "ocr_s": round(t2 - t1, 2), "upload_s": round(t3 - t2, 2), "memory_mb": context.memory_limit_in_mb}
