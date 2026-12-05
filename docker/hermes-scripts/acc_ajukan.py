#!/usr/bin/env python3
"""Ajukan hasil obrolan kantor 3D ke ACC Gate (menunggu ACC Owner / PioCheck).

    python3 /opt/data/scripts/acc_ajukan.py --jenis pgquo --judul "Quotation laptop Bu Rina" --file /tmp/hasil.md         --kepala piosales --diperiksa "Harga, S&K, garansi, dan identitas customer sudah dicek PioSales" --staf pgriset,pgquo

Jenis: pgquo (quotation), psdraft (brief konten), psmedia (aset), pspost (rencana posting), plmateri (materi kelas).
Jalur blueprint: staf -> kepala divisi (memeriksa) -> PioBot -> ACC. Hanya hasil yang sudah diperiksa kepala divisinya
yang boleh diajukan; --kepala harus kepala divisi jenis itu dan --diperiksa berisi catatan pemeriksaannya.
Ke Owner dan PioCheck sebut "pengajuan", bukan "tiket" (tiket = keluhan pelanggan itpio.id).
Dikirim ke webhook n8n 'pio-ajukan' memakai secret yang sama dengan cron PioBot; secret tidak pernah dicetak.
Mengajukan ulang isi yang sama persis tidak membuat pengajuan kedua.
"""
import argparse
import json
import sys
import urllib.error
import urllib.request

sys.path.insert(0, "/opt/data/scripts")
from piobot_common import parse_json, secret  # noqa: E402

KINDS = ("pgquo", "psdraft", "psmedia", "pspost", "plmateri")
HEAD = {"pgquo": "piosales", "plmateri": "piolearn", "psdraft": "piostudio", "psmedia": "piostudio", "pspost": "piostudio"}
WEBHOOK = "http://n8n:5678/webhook/pio-ajukan"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--jenis", required=True, choices=KINDS)
    ap.add_argument("--judul", required=True)
    ap.add_argument("--file", required=True, help="berkas Markdown berisi hasil lengkap")
    ap.add_argument("--brief", default="", help="permintaan awal pengguna, singkat")
    ap.add_argument("--kepala", required=True, choices=sorted(set(HEAD.values())), help="kepala divisi yang memeriksa hasil")
    ap.add_argument("--diperiksa", required=True, help="apa yang sudah diperiksa kepala divisi")
    ap.add_argument("--staf", default="", help="staf yang mengerjakan, dipisah koma (mis. pgriset,pgquo)")
    args = ap.parse_args()
    if args.kepala != HEAD[args.jenis]:
        sys.exit(f"DITOLAK: {args.jenis} harus diperiksa kepala divisi {HEAD[args.jenis]} dulu, bukan {args.kepala}. "
                 "Kembalikan ke kepala divisinya; jangan diajukan.")
    if len(args.diperiksa.strip()) < 10:
        sys.exit("DITOLAK: tulis apa saja yang sudah diperiksa kepala divisi (--diperiksa).")
    try:
        with open(args.file, encoding="utf-8") as fh:
            content = fh.read().strip()
    except OSError as err:
        sys.exit(f"Berkas tidak terbaca: {err}")
    if not content:
        sys.exit("Berkas kosong, tidak ada yang diajukan.")
    body = json.dumps({"kind": args.jenis, "title": args.judul[:200], "content": content[:40000], "brief": args.brief[:4000],
                       "kepala": args.kepala, "diperiksa": args.diperiksa.strip()[:2000], "staf": args.staf[:100]}).encode()
    req = urllib.request.Request(WEBHOOK, data=body, method="POST", headers={
        "x-piobot-webhook-secret": secret("PIOBOT_N8N_WEBHOOK_SECRET"), "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            answer = parse_json(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as err:
        sys.exit(f"GAGAL diajukan: HTTP {err.code}. Hasil BELUM diajukan ke ACC.")
    except Exception as err:  # jaringan / n8n mati
        sys.exit(f"GAGAL diajukan: {type(err).__name__}. Hasil BELUM diajukan ke ACC.")
    row = answer[0] if isinstance(answer, list) and answer else answer
    ticket = row.get("id") if isinstance(row, dict) else None
    if not ticket:
        sys.exit(f"GAGAL diajukan: {str(row)[:300]}. Hasil BELUM diajukan ke ACC.")
    print(f"Pengajuan ACC #{str(ticket)[:8]} dibuat ({args.jenis}, diperiksa {args.kepala}), menunggu ACC di https://pioassist.itpio.id/acc")


if __name__ == "__main__":
    main()
