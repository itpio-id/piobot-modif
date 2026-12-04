#!/usr/bin/env python3
"""Ajukan hasil obrolan kantor 3D menjadi tiket ACC Gate yang menunggu ACC.

    python3 /opt/data/scripts/acc_ajukan.py --jenis pgquo --judul "Quotation laptop Bu Rina" --file /tmp/hasil.md

Jenis: pgquo (quotation), psdraft (brief konten), psmedia (aset), pspost (rencana posting), plmateri (materi kelas).
Dikirim ke webhook n8n 'pio-ajukan' memakai secret yang sama dengan cron PioBot; secret tidak pernah dicetak.
Mengajukan ulang isi yang sama persis tidak membuat tiket kedua.
"""
import argparse
import json
import sys
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/data/scripts")
from piobot_common import parse_json, secret  # noqa: E402

KINDS = ("pgquo", "psdraft", "psmedia", "pspost", "plmateri")
WEBHOOK = "http://n8n:5678/webhook/pio-ajukan"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jenis", required=True, choices=KINDS)
    ap.add_argument("--judul", required=True)
    ap.add_argument("--file", required=True, help="berkas Markdown berisi hasil lengkap")
    ap.add_argument("--brief", default="", help="permintaan awal pengguna, singkat")
    args = ap.parse_args()
    try:
        with open(args.file, encoding="utf-8") as fh:
            content = fh.read().strip()
    except OSError as err:
        sys.exit(f"Berkas tidak terbaca: {err}")
    if not content:
        sys.exit("Berkas kosong, tidak ada yang diajukan.")
    body = json.dumps({"kind": args.jenis, "title": args.judul[:200], "content": content[:40000], "brief": args.brief[:4000]}).encode()
    req = urllib.request.Request(WEBHOOK, data=body, method="POST", headers={
        "x-piobot-webhook-secret": secret("PIOBOT_N8N_WEBHOOK_SECRET"), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            answer = parse_json(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as err:
        sys.exit(f"GAGAL diajukan: HTTP {err.code}. Hasil BELUM masuk ACC Gate.")
    except Exception as err:  # jaringan / n8n mati
        sys.exit(f"GAGAL diajukan: {type(err).__name__}. Hasil BELUM masuk ACC Gate.")
    row = answer[0] if isinstance(answer, list) and answer else answer
    ticket = row.get("id") if isinstance(row, dict) else None
    if not ticket:
        sys.exit(f"GAGAL diajukan: {str(row)[:300]}. Hasil BELUM masuk ACC Gate.")
    print(f"Tiket ACC Gate #{str(ticket)[:8]} dibuat ({args.jenis}), menunggu ACC di https://pioassist.itpio.id/acc")


if __name__ == "__main__":
    main()
