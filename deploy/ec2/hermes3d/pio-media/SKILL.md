---
name: pio-media
description: "PioStudio: produksi carousel (GPT Image 2.6) dan video pendek (Omni Flash 1.2) lewat KIE, logo ITPIO asli otomatis. Hanya bila diminta produksi."
version: 1.0.0
author: ITPIO PioAssist
metadata:
  hermes:
    tags: [PioBot, PioStudio, Media, Carousel, Video, ITPIO]
    related_skills: [piostudio-psmedia, piostudio-psdraft]
---

# Pio Media · Produksi Carousel dan Video

## Kapan dipakai

Hanya bila tugas dari PioStudio, PioBot, atau Owner meminta **membuat** gambar, carousel, atau video
sungguhan. Untuk naskah, ide, dan prompt saja, pakai `piostudio-psmedia`; skill ini memakai kredit.

- Carousel / gambar: GPT Image 2.6 (`gambar`).
- Video pendek: Omni Flash 1.2 (`video`).
- Logo ITPIO asli (file `scripts/itpio-logo.png`) ditempel otomatis di pojok kanan atas.
  Jangan minta model AI menggambar logo atau tulisan "ITPIO" di prompt.

## Perintah

Jalankan dengan terminal. Skrip menunggu maks ~40 detik lalu mengembalikan JSON.

```bash
S=/opt/data/skills/media/pio-media/scripts/kie_media.py

# Carousel: satu --prompt per slide (maks 10), rasio bawaan 4:5
python3 $S gambar --prompt "Slide 1: ..." --prompt "Slide 2: ..." --rasio 4:5

# Video: durasi 3-15 detik (bawaan 10), rasio bawaan 9:16 (TikTok / YouTube Shorts), 720p
python3 $S video --prompt "..." --durasi 10

# Tugas yang statusnya "masih diproses" (video biasanya 1-5 menit): cek lagi
python3 $S cek <taskId>
```

Opsi: `--kualitas low|medium|high` dan `--resolusi 1K|2K` (gambar), `--resolusi 720p|1080p` dan
`--rasio 9:16|16:9` (video). Pakai bawaan kecuali brief meminta lain; kualitas lebih tinggi = lebih mahal.

## Aturan

- Maks 3 konten per minggu (aturan PioStudio). Jangan membuat ulang berkali-kali; satu kali produksi per
  brief, revisi hanya bila diminta.
- Prompt dalam bahasa Inggris boleh; teks yang tampil di gambar pakai bahasa Indonesia gaya "aku/kamu",
  tanpa tanda pisah panjang. Jangan menyebut nama model AI di konten. Jangan menyebut Surabaya/Sidoarjo.
- Hasil = **draf untuk ACC PioCheck**. Jangan pernah memposting atau mengirim ke kanal mana pun.
- Laporkan untuk tiap hasil: `file` (di server), `tautan_acc` (tautan sementara berlogo), dan taskId.
  Kalau statusnya `masih diproses`, laporkan taskId dan perintah `cek` agar bisa dilanjutkan.
- Kalau KIE menolak (saldo habis, prompt ditolak), laporkan pesan errornya apa adanya.
