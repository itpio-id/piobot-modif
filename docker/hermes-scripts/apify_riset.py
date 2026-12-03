#!/usr/bin/env python3
"""Riset web lewat Apify (actor apify/rag-web-browser): cari di Google lalu ambil isi halaman teratas.

Dipakai skill PioStudio / PioLearn sebelum menulis materi:
    python3 /opt/data/scripts/apify_riset.py "cara cek baterai laptop bekas"
    python3 /opt/data/scripts/apify_riset.py "AI untuk UMKM jualan online" --n 4

Kunci APIFY_TOKEN dibaca dari /opt/data/.env, tidak pernah dicetak. Batas hemat: maksimal 8 pencarian per
hari (akun Apify gratis USD 5/bulan); log di /opt/data/autopilot/riset-log.md.
"""
import argparse
import datetime
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, "/opt/data/scripts")
from piobot_common import secret  # noqa: E402

ACTOR = "https://api.apify.com/v2/acts/apify~rag-web-browser/run-sync-get-dataset-items"
LOG = "/opt/data/autopilot/riset-log.md"
DAILY_LIMIT = 8
EXCERPT = 2500
# Halaman media sosial hanya berisi dinding login saat di-scrape; dilewati supaya kuota tidak terbuang.
SKIP_HOSTS = ("instagram.com", "facebook.com", "tiktok.com", "x.com", "twitter.com", "threads.net", "linkedin.com")


def today_count(day):
    try:
        with open(LOG, encoding="utf-8") as fh:
            return sum(1 for line in fh if line.startswith(day))
    except FileNotFoundError:
        return 0


def log(day, query, n):
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as fh:
        fh.write(f"{day} | {query} | {n} hasil\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("query")
    ap.add_argument("--n", type=int, default=3)
    args = ap.parse_args()
    query = " ".join(args.query.split())[:200]
    if not query:
        sys.exit("Isi kata kunci pencarian.")
    n = max(1, min(args.n, 5))
    day = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=7))).strftime("%Y-%m-%d")
    if today_count(day) >= DAILY_LIMIT:
        print(f"BATAS HARIAN: sudah {DAILY_LIMIT} pencarian Apify hari ini. Tulis materi dari riset yang sudah ada "
              "dan sebutkan di 'Pertanyaan untuk Owner' bahwa riset tambahan ditunda.")
        return
    body = json.dumps({
        "query": query + " (bahasa Indonesia)",
        "maxResults": min(n + 2, 7),
        "outputFormats": ["markdown"],
        "requestTimeoutSecs": 40,
    }).encode()
    req = urllib.request.Request(
        ACTOR + "?timeout=150&memory=1024", data=body, method="POST",
        headers={"Authorization": "Bearer " + secret("APIFY_TOKEN"), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            items = json.loads(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as err:
        sys.exit(f"Apify gagal: HTTP {err.code} {err.read().decode('utf-8', 'replace')[:200]}")
    except Exception as err:  # jaringan / timeout
        sys.exit(f"Apify gagal: {type(err).__name__}: {err}")
    def host(item):
        url = (item.get("metadata") or {}).get("url") or (item.get("searchResult") or {}).get("url") or ""
        return urllib.parse.urlparse(url).netloc.lower()
    items = [i for i in items if isinstance(i, dict) and not any(host(i) == h or host(i).endswith("." + h) for h in SKIP_HOSTS)][:n]
    log(day, query, len(items))
    if not items:
        print("Tidak ada hasil. Coba kata kunci lain yang lebih umum.")
        return
    print(f"# Hasil riset Apify untuk: {query}\n")
    for k, item in enumerate(items, 1):
        meta = item.get("metadata") or {}
        serp = item.get("searchResult") or {}
        title = meta.get("title") or serp.get("title") or "(tanpa judul)"
        url = meta.get("url") or serp.get("url") or ""
        text = " ".join(str(item.get("markdown") or serp.get("description") or "").split())
        print(f"## [{k}] {title}\nURL: {url}\n{text[:EXCERPT]}\n")
    print("Pakai fakta dari hasil di atas, sebut URL-nya di bagian Sumber, jangan salin utuh.")


if __name__ == "__main__":
    main()
