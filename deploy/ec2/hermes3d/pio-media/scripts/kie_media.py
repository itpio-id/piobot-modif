#!/usr/bin/env python3
"""Produksi media PioStudio lewat KIE: carousel = GPT Image 2.6, video = Gemini Omni Flash 1.2.

Dipakai Hermes (skill pio-media). Perintah:
  kie_media.py gambar --prompt "slide 1" [--prompt "slide 2" ...] [--rasio 4:5] [--kualitas medium] [--resolusi 1K]
  kie_media.py video  --prompt "..." [--durasi 10] [--rasio 9:16] [--resolusi 720p]
  kie_media.py cek <taskId> [<taskId> ...]

Setiap hasil diberi logo ITPIO asli (file, bukan digambar AI) di pojok kanan atas, opacity 85%,
disimpan di /opt/data/media/pio-media/<tanggal>/ lalu diunggah ke penyimpanan file KIE supaya ada
tautan untuk ACC PioCheck (tautan KIE berlaku sementara). Tidak pernah memposting ke mana pun.

Batas biaya: maks 10 gambar per perintah, video 3-15 detik (bawaan 10), resolusi bawaan 1K / 720p.
Perintah `gambar`/`video` menunggu maks ~40 detik; yang belum selesai dicek lagi dengan `cek <taskId>`.
"""
import argparse
import datetime
import json
import mimetypes
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

API = "https://api.kie.ai"
UPLOAD_API = "https://kieai.redpandaai.co/api/file-stream-upload"
IMAGE_MODEL = "gpt-image-2-6/flare-text-to-image"
VIDEO_MODEL = "google/gemini-omni-flash-1-2"
HERE = os.path.dirname(os.path.abspath(__file__))
LOGO = os.path.join(HERE, "itpio-logo.png")
OUT_ROOT = os.environ.get("PIO_MEDIA_DIR", "/opt/data/media/pio-media")
ENV_FILE = os.environ.get("HERMES_ENV_FILE", "/opt/data/.env")
WAIT_SECONDS = 40
MAX_IMAGES = 10
IMAGE_RATIOS = {"auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21", "3:1", "1:3"}


def api_key():
    key = os.environ.get("KIE_API_KEY", "").strip()
    if not key and os.path.exists(ENV_FILE):
        with open(ENV_FILE, encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("KIE_API_KEY="):
                    key = line.split("=", 1)[1].strip().strip("\"'")
    if not key:
        fail("KIE_API_KEY tidak ditemukan.")
    return key


def fail(message, **extra):
    print(json.dumps({"ok": False, "error": message, **extra}, ensure_ascii=False))
    sys.exit(1)


def http_json(method, url, body=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {api_key()}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read().decode())
    except urllib.error.HTTPError as err:
        return {"code": err.code, "msg": err.read().decode(errors="replace")[:300]}


def create_task(model, payload):
    res = http_json("POST", f"{API}/api/v1/jobs/createTask", {"model": model, "input": payload})
    task_id = (res.get("data") or {}).get("taskId")
    if res.get("code") != 200 or not task_id:
        fail(f"KIE menolak tugas ({res.get('code')}): {res.get('msg')}")
    return task_id


def task_info(task_id):
    res = http_json("GET", f"{API}/api/v1/jobs/recordInfo?taskId={task_id}")
    return res.get("data") or {}


def download(url, path):
    with urllib.request.urlopen(url, timeout=300) as res, open(path, "wb") as fh:
        fh.write(res.read())


def stamp_image(src, dst):
    from PIL import Image
    base = Image.open(src).convert("RGBA")
    logo = Image.open(LOGO).convert("RGBA")
    width = max(48, int(base.width * 0.12))
    logo = logo.resize((width, int(logo.height * width / logo.width)), Image.LANCZOS)
    alpha = logo.getchannel("A").point(lambda a: int(a * 0.85))
    logo.putalpha(alpha)
    margin = int(base.width * 0.03)
    base.alpha_composite(logo, (base.width - logo.width - margin, margin))
    ext = os.path.splitext(dst)[1].lower()
    (base.convert("RGB") if ext in (".jpg", ".jpeg") else base).save(dst)


def stamp_video(src, dst):
    # Logo ~110 px (relatif ke lebar 1080), pojok kanan atas, opacity 85%.
    vf = ("[1:v]format=rgba,colorchannelmixer=aa=0.85[lg];"
          "[lg][0:v]scale2ref=w=iw*0.1:h=ow/mdar[lg2][v];"
          "[v][lg2]overlay=W-w-W*0.03:W*0.03")
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", src, "-i", LOGO, "-filter_complex", vf,
           "-c:a", "copy", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-movflags", "+faststart", dst]
    subprocess.run(cmd, check=True, timeout=600)


def upload(path):
    """Unggah ke penyimpanan file KIE untuk tautan ACC; gagal = tetap ada file lokal."""
    boundary = uuid.uuid4().hex
    name = os.path.basename(path)
    ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
    with open(path, "rb") as fh:
        content = fh.read()
    parts = []
    for field, value in (("uploadPath", "pio-media"), ("fileName", name)):
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"\r\n\r\n{value}\r\n".encode())
    parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
                 f"Content-Type: {ctype}\r\n\r\n".encode() + content + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(UPLOAD_API, data=b"".join(parts), method="POST", headers={
        "Authorization": f"Bearer {api_key()}", "Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        with urllib.request.urlopen(req, timeout=300) as res:
            data = json.loads(res.read().decode()).get("data") or {}
            return data.get("downloadUrl") or data.get("fileUrl")
    except Exception:  # noqa: BLE001 - tautan opsional
        return None


def finish(task_id, info):
    result = json.loads(info.get("resultJson") or "{}")
    urls = result.get("resultUrls") or []
    day = datetime.date.today().isoformat()
    out_dir = os.path.join(OUT_ROOT, day)
    os.makedirs(out_dir, exist_ok=True)
    files = []
    for i, url in enumerate(urls, 1):
        ext = os.path.splitext(url.split("?")[0])[1].lower() or ".bin"
        raw = os.path.join(out_dir, f"{task_id}-{i}-mentah{ext}")
        final = os.path.join(out_dir, f"{task_id}-{i}{ext}")
        if not os.path.exists(final):
            download(url, raw)
            if ext in (".mp4", ".mov", ".webm"):
                stamp_video(raw, final)
            elif ext in (".png", ".jpg", ".jpeg", ".webp"):
                stamp_image(raw, final)
            else:
                os.replace(raw, final)
        files.append({"file": final, "tautan_acc": upload(final), "tautan_mentah_tanpa_logo": url})
    return {"taskId": task_id, "status": "selesai", "hasil": files}


def poll(task_ids, wait=WAIT_SECONDS):
    deadline = time.time() + wait
    pending = list(task_ids)
    done = []
    while pending:
        for task_id in list(pending):
            info = task_info(task_id)
            state = info.get("state")
            if state == "success":
                done.append(finish(task_id, info))
                pending.remove(task_id)
            elif state == "fail":
                done.append({"taskId": task_id, "status": "gagal", "alasan": info.get("failMsg") or info.get("failCode")})
                pending.remove(task_id)
        if not pending or time.time() > deadline:
            break
        time.sleep(5)
    for task_id in pending:
        done.append({"taskId": task_id, "status": "masih diproses",
                     "lanjut": f"python3 {os.path.abspath(__file__)} cek {task_id}"})
    print(json.dumps({"ok": True, "tugas": done}, ensure_ascii=False, indent=1))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    g = sub.add_parser("gambar", help="carousel/gambar: GPT Image 2.6 (satu --prompt per slide)")
    g.add_argument("--prompt", action="append", required=True)
    g.add_argument("--rasio", default="4:5")
    g.add_argument("--kualitas", default="medium", choices=["low", "medium", "high"])
    g.add_argument("--resolusi", default="1K", choices=["1K", "2K"])
    v = sub.add_parser("video", help="video: Gemini Omni Flash 1.2")
    v.add_argument("--prompt", required=True)
    v.add_argument("--durasi", type=int, default=10)
    v.add_argument("--rasio", default="9:16", choices=["9:16", "16:9"])
    v.add_argument("--resolusi", default="720p", choices=["720p", "1080p"])
    c = sub.add_parser("cek", help="cek tugas yang masih diproses")
    c.add_argument("task_ids", nargs="+")
    args = parser.parse_args()

    if args.cmd == "gambar":
        prompts = [p.strip() for p in args.prompt if p and p.strip()]
        if not prompts or len(prompts) > MAX_IMAGES:
            fail(f"Butuh 1-{MAX_IMAGES} --prompt (satu per slide).")
        if args.rasio not in IMAGE_RATIOS:
            fail(f"Rasio tidak didukung: {args.rasio}")
        ids = [create_task(IMAGE_MODEL, {"prompt": p, "aspect_ratio": args.rasio, "resolution": args.resolusi,
                                         "quality": args.kualitas, "output_format": "png"}) for p in prompts]
        poll(ids)
    elif args.cmd == "video":
        if not 3 <= args.durasi <= 15:
            fail("Durasi video harus 3-15 detik.")
        task_id = create_task(VIDEO_MODEL, {"prompt": args.prompt.strip(), "duration": args.durasi,
                                            "aspect_ratio": args.rasio, "resolution": args.resolusi})
        poll([task_id])
    else:
        poll(args.task_ids)


if __name__ == "__main__":
    main()
