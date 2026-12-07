# Hermes Office (Hermes3D) di server EC2

Kantor 3D untuk memantau dan chat dengan Hermes PioBot lewat satu alamat HTTPS tetap
(`https://hermes-office.<tailnet>.ts.net`) yang dikunci dengan login.

## Susunan

```
HP / laptop ──HTTPS──▶ Tailscale Funnel ──▶ 127.0.0.1:3000  Hermes3D + login (systemd: hermes3d)
                                              │ WebSocket /api/gateway/ws (wajib login)
                                              ▼
                                         127.0.0.1:18789 adapter (systemd: hermes3d-adapter)
                                              │ HTTP + HERMES_API_KEY (hanya di server)
                                              ▼
                                         172.30.10.12:8642  API Hermes PioBot (container hermes-agent,
                                                            jaringan Docker internal, tidak dipublish)
```

- Kode: `/opt/hermes3d/app` (Hermes3D commit `beb76292747b816ef317aa6f9a3992e0014f81d9` + `login.patch` + `team.patch` + `workspace.patch`,
  Next.js dinaikkan dari 16.1.7 ke 16.4.6 karena celah keamanan; `npm audit` = 0), dijalankan user sistem
  `hermes3d` tanpa sudo. Versi sebelum naik Next.js disimpan di `/opt/hermes3d/app-old` untuk rollback.
- Kit ini di server: `/opt/hermes3d-kit` (milik root).
- Kunci: `/etc/hermes3d/hermes3d.env` (kunci login) dan `/etc/hermes3d/adapter.env` (kunci API Hermes).
  Keduanya tidak ada di repo.
- Tailscale: mode userspace, hostname `hermes-office`, akun Tailscale milik Owner.
- Keepalive: `/etc/cron.d/hermes3d-keepalive` (tiap menit + saat boot; jadwal 5 menit terbukti bisa
  pulih sedikit lewat 5 menit) menjalankan
  `/usr/local/sbin/hermes3d-keepalive`; log di `/var/log/hermes3d-keepalive.log`.

## Isi `login.patch`

- `/login` (form kunci) dan `/logout`. Tanpa cookie: halaman diarahkan ke `/login`, `/api/*` dapat 401,
  WebSocket ditolak.
- Cookie `studio_access` HttpOnly + Secure + SameSite=Lax, 30 hari. Isinya HMAC dari kunci, bukan kuncinya.
- Salah kunci (atau cookie palsu) dibatasi 10 kali per menit per IP.
- WebSocket wajib login dan berasal dari situs yang sama; jalur WebSocket selain `/api/gateway/ws` ditutup.
- `HERMES3D_LOOPBACK_ONLY=1`: server menolak listen selain di loopback.
- Kunci minimal 24 karakter (yang dibuat script: 32 karakter acak).

## Kantor ITPIOworkspace (`workspace.patch` + `itpio-logo.png`)

Mengganti kantor bawaan ("Luke Headquarters") dengan ITPIOworkspace bergaya futuristik gelap: lantai mengkilap,
garis neon per ruangan, partisi kaca, papan nama tiap ruangan, dan papan besar "ITPIOworkspace" dengan logo.
`itpio-logo.png` adalah salinan persis `assets/logo.png` (logo asli, tidak digambar ulang), dipasang ke
`public/office-assets/` oleh `pasang-ulang.sh`. Ikon tab browser (`favicon.ico`, `icon.png`, `apple-icon.png`)
dibuat dari logo yang sama dan dipasang ke `src/app/`, menimpa favicon bawaan Next.js (segitiga Vercel).

| Ruang | Isi |
|---|---|
| PioBot (besar, kiri atas) | meja PioBot, meja hologram bundar + kursi pod, TV, papan kanban, jukebox, sofa LED + meja kopi kaca, kursi pijat, kulkas kaca, lemari kopi, arcade, rak buku penuh |
| Ruang istirahat | lemari kopi + microwave, kulkas kaca, vending, snack bar, meja makan kaca + kursi pod, TV + sofa LED, 2 egg pod, rak buku, 2 arcade, 2 kursi pijat |
| Gym | treadmill, bench, dumbbell, rowing, kettlebell, sepeda, samsak, matras (meja pingpong dihapus) |
| Ruang meeting (kanan atas, bekas PioOwner) | meja rapat kaca panjang, 13 kursi eksekutif (PioBot di ujung barat, 6 kursi tiap sisi), TV, AC, kulkas kaca, logo |
| PioSales / PioLearn / PioStudio | meja kepala divisi (walnut, lis emas, 3 monitor, lampu) di sudut timur laut dekat pintu, menghadap selatan ke 3 meja staf di sisi selatan; staf menghadap utara ke kepala. Rak buku penuh berlampu di sudut barat laut. Tiap meja bernama pemiliknya (`agent:<id>`), area depan pintu dibiarkan kosong |
| PioCheck | minimalis: karpet terang, meja adjustable, kursi di sisi keyboard menghadap meja, egg pod, lampu tiang, rak buku |
| Toilet (bekas lobi, kiri, tepat di atas ruang server) | 3 bilik toilet berpanel kaca buram di dinding utara + 3 wastafel bercermin di dinding selatan, pintu di sisi timur; logo ITPIO pindah ke dinding selatan ruang PioBot (lorong) |

- Agent yang sedang bekerja duduk di mejanya sendiri. PioBot menganggur tetap di ruangannya.
- Staf yang menganggur ikut jadwal harian (WIB, tiap hari). Tiap 15 menit tiap staf memilih ulang tempatnya
  bila jamnya memberi pilihan:

  | Jam WIB | Tempat |
  |---|---|
  | 06.00–07.00 | gym (semua, olahraga di tempat) |
  | 07.00–08.00 | ruang istirahat / toilet |
  | 08.00–10.00, 10.30–12.00, 13.00–15.00, 15.30–18.00, 21.00–22.00 | duduk di meja masing-masing |
  | 19.00–21.00 | rapat harian di ruang meeting, semua staf + kepala, dipimpin PioBot (2 jam sebelum laporan harian 21.00) |
  | 10.00–10.30, 18.00–19.00 | ruang istirahat |
  | 12.00–13.00, 15.00–15.30 | ruang istirahat / gym / toilet |
  | 22.00–06.00 | tidur di kursi meja masing-masing (±70%), sisanya ke toilet / gym / ruang istirahat |
- Semua perabot bergaya sci-fi (digambar prosedural di `objects/itpio.tsx`, tipe aslinya tetap): kursi pod,
  sofa LED, egg pod, rak buku penuh (buku, bola cahaya, tablet), lemari kaca berlampu, meja kaca, meja
  hologram, lampu tiang, pot tanaman bercahaya, pintu kaca geser. Layar monitor dan TV menyala.
- Tidak ada yang keluar gedung: area di luar dinding selatan ditutup di peta jalan, dan posisi/tujuan/rute
  setiap agent selalu dijepit ke dalam gedung (`keepInsideItpioBuilding`). Selesai aktivitas, agent langsung
  jalan kembali ke tempat jadwalnya. (Dulu kursi staf divisi hanya bisa dicapai lewat luar gedung karena
  tertutup pot tanaman; pot itu dihapus.)
- Meja tim digambar sebagai meja futuristik prosedural; titik duduk = kursi di sisi keyboard, dan agent yang
  duduk (bekerja, jam kerja, rapat) selalu menghadap meja. Sofa menghadap meja/TV, toilet & wastafel menempel
  dinding.
- Tata letak tersimpan di browser dengan kunci `itpio-workspace-furniture-v4` (v4: toilet di sebelah server,
  perabot sci-fi), jadi tata letak lama otomatis diganti.
- PioBot memakai tampilan maskot ITPIO: rambut bob cokelat, kemeja putih lengan digulung, dasi teal,
  logo ITPIO di dada kiri, celana navy.
- Bendera, meja pingpong, QA lab, ruang seni, ATM, dan booth telepon/SMS dihapus.
- Tes: `tests/unit/itpioWorkspace.test.ts` (setiap anggota tim punya 1 meja, rute ruang istirahat ↔ meja
  bisa dilalui, meja ↔ toilet/gym bisa dilalui, tidak ada rute keluar gedung, toilet di sebelah server, jadwal per jam WIB) dan `tests/unit/accessGate.test.ts` (aturan login sekarang).

## Tim di kantor (`team.patch` + `tim-pio.json`)

13 agent tetap, dibaca adapter dari `/etc/hermes3d/tim-pio.json` (salinan `tim-pio.json`, sumber struktur:
`blueprint.tsx`):

```
PioBot ─┬─ PioSales  ── PGAsk, PGRiset, PGQuo
        ├─ PioLearn  ── PLScan, PLBuild, PLNote
        └─ PioStudio ── PSDraft, PSMedia, PSPost
```

- Semua agent memakai Hermes PioBot yang sama (skill dan akses alat sama); bedanya peran, instruksi, dan
  otak (model), lihat bagian berikut.
- API Hermes mengabaikan tools dari klien, jadi alat bawaan Hermes3D (`spawn_agent`, `delegate_task`) tidak
  jalan. Penggantinya: atasan menulis baris `@tugas <id>: <instruksi>`, adapter meneruskan ke bawahan itu,
  lalu laporan bawahan dikembalikan ke atasan untuk jawaban akhir. Atasan hanya bisa menugaskan bawahannya
  sendiri; maksimal 5 tugas per giliran, 4 panggilan Hermes bersamaan (`HERMES3D_TEAM_MAX_PARALLEL`).
- Chat langsung ke kepala divisi atau staf di kantor juga bisa; kepala divisi tetap bisa menugaskan stafnya.
- Ini bukan alur tiket n8n (PSDraft/PSMedia/PSPost di n8n tetap jalan sendiri; kantor hanya menampilkan gelembungnya).
- Gelembung chat di atas agent = balasan terakhirnya, muncul hanya saat ada balasan baru. Waktu tiap sesi
  disimpan di `~/.hermes/hermes3d-history-times.json` (di luar isi pesan, karena pesan dikirim apa adanya ke
  model). Dulu preview diberi waktu "sekarang" tiap dimuat, sehingga balasan lama terus muncul lagi.
- Gelembung kerja tim (event `office.speech`): tiap kegiatan diucapkan agen yang melakukannya, misalnya
  "PioStudio: Tugas untuk PSDraft: …", "PSDraft: Laporan ke PioStudio: …", "PioLearn: Memeriksa laporan …".
  - Dari kantor: semua kegiatan yang dicatat adapter (tugas, laporan, periksa, final, izin, teguran).
  - Dari n8n: Router Tiket mengabarkan siapa yang mulai mengerjakan tiket (PSDraft/PSMedia/PSPost/PGQuo,
    tiap tahap PioLearn, PioBot CS) dan hasilnya, lewat `POST http://172.30.10.1:18790/kegiatan` (adapter,
    hanya di gateway jaringan Docker, header `x-piobot-webhook-secret`). Node "Kabar kantor 3D" tidak pernah
    menggagalkan tiket bila adapter mati.
  - Hanya tampil bila kantor sedang dibuka; kegiatan yang lebih tua dari 20 detik dibuang Hermes3D.
  - Cek: `sudo journalctl -u hermes3d-adapter | grep "Kotak kegiatan"`.
- Ubah tim: edit `tim-pio.json`, salin ke `/etc/hermes3d/tim-pio.json`, `sudo systemctl restart hermes3d-adapter`.

## Otak per agent (`atur-otak.sh`) dan produksi media (`pio-media/`)

Field `model` di `tim-pio.json` = nama rute di config Hermes (`platforms.api_server.extra.model_routes`):

| Agent | Rute | Model |
|---|---|---|
| PioBot | `pio-gpt` | GPT-6.2 Sol lewat login ChatGPT Owner (provider `openai-codex`, OAuth, tanpa API key) |
| PioSales, PioLearn, PioStudio | `pio-deepseek` | DeepSeek V4.1 Flash (gratis) lewat 9Router |
| 9 staf | `pio-gemini` | Gemini 3.5 Flash-Lite lewat 9Router |

Rute `pio-opus` (Claude Opus 5.5 lewat KIE di 9Router) tetap ada sebagai cadangan manual; KIE macet bila dipakai
dengan tools, jadi PioBot dipindah ke `pio-gpt` (3 Des 2026). Login ChatGPT disimpan sebagai credential OAuth
`openai-codex` "chatgpt-owner" di volume Hermes; cek dengan `hermes auth status openai-codex`. Kalau login
kedaluwarsa, Owner login ulang lewat `hermes auth add openai-codex` di container.

Kalau rute gagal, Hermes memakai `fallback_providers` (blok `# >>> hermes-office fallback` di
`/opt/data/config.yaml`, disetujui Owner 3 Des 2026): DeepSeek V4.1 Flash → MiMo V2.6 Flash → Gemini 3.8 Flash
(kuota gratis 20/hari) → GPT-6 Luna (login ChatGPT). Rute tidak boleh memakai `api_key` langsung (Hermes
menolak dengan `permission_denied`).

KIE di 9Router: node **KIE Claude** jenis `anthropic-compatible`, base URL `https://api.kie.ai/anthropic/v1`,
prefix `kieclaude`, kunci = isi `KIE_ANTHROPIC_AUTH` (`Bearer <kunci KIE>`). Dibuat di tabel `providerNodes` +
`providerConnections` database 9Router (cadangan sebelum diubah: `/root/9router-data.sqlite.bak-*`). Provider `kie`
langsung di config Hermes tetap ada sebagai jalur cadangan manual dan untuk skill `pio-media`.

Skill `pio-media` (dipasang ke `/opt/data/skills/media/pio-media` di container Hermes) dipakai PSMedia hanya
bila tugas meminta produksi: carousel `gpt-image-2-6/flare-text-to-image`, video `google/gemini-omni-flash-1-2`
(9:16, 10 detik, 720p bawaan). Logo ITPIO asli (`pio-media/scripts/itpio-logo.png`, salinan `assets/logo.png`)
ditempel otomatis; hasil di `/opt/data/media/pio-media/<tanggal>/`, draf untuk ACC PioCheck, tidak diposting.

## Hasil kantor masuk ACC Gate

Obrolan di kantor tidak dihitung sebagai ACC. Jalur kerja: staf → kepala divisi (memeriksa) → PioBot → Owner/PioCheck.
PioBot mengajukan hasil akhir yang sudah diperiksa kepala divisinya dengan
`python3 /opt/data/scripts/acc_ajukan.py --jenis pgquo --judul "..." --file hasil.md --kepala piosales --diperiksa "..." --staf pgriset,pgquo`
(webhook n8n `pio-ajukan`, RPC `piobot_agent_submit` di `supabase/piobot_kegiatan_agen.sql`). Pengajuan tanpa kepala divisi
yang benar ditolak skrip, n8n, dan database. Ke Owner dan PioCheck hasil agen disebut "pengajuan"; "tiket" hanya untuk
keluhan pelanggan itpio.id. Kewajiban mengajukan masih berupa instruksi agen; yang dikunci sistem adalah ACC-nya.

## Kegiatan per agen untuk Laporan harian 21.00

Adapter mencatat setiap kegiatan tim ke webhook n8n `pio-kegiatan` (workflow `pbKegiatan000001`, RPC
`piobot_agent_activity_log`, tabel `piobot_agent_activity`): tugas, laporan, pemeriksaan kepala divisi, tugas final,
izin kecil, teguran, dan chat pengguna yang langsung ke kepala divisi atau staf (melompati PioBot). Penanda di jawaban agen:

| Penanda | Siapa | Arti |
|---|---|---|
| `@tugas <id>: ...` | PioBot, kepala divisi | menugaskan bawahan langsung |
| `@final <judul>` | kepala divisi, PioBot | tugas selesai sampai final; ikut dicatat untuk staf yang melapor di giliran itu |
| `@izin <hal>` | kepala divisi | izin kecil diputuskan sendiri, tanpa Owner/PioCheck (tercatat untuk audit) |
| `@teguran <id kepala>: <alasan>` | PioBot | alur kerja kepala divisi salah; kepala wajib melapor perbaikannya |

Menu Laporan harian di `/acc` menampilkan 13 agen dengan ✅/⚠️ (tanpa notifikasi) dan menandai divisi yang belum punya
minimal 1 tugas final hari itu. Butuh `PIOBOT_N8N_WEBHOOK_SECRET` di `/etc/hermes3d/adapter.env` (diisi `pasang-ulang.sh`
dari `/opt/data/.env` container Hermes); tanpa itu adapter tetap jalan tetapi kegiatan tidak tercatat.

## Autopilot PioStudio + PioLearn

Tanpa perintah siapa pun, cron Hermes `piobot_autopilot.py` (08.00 WIB) memicu workflow n8n
`pbAutopilot00001`, yang membuka tiket lewat RPC `piobot_agent_autopilot` (`supabase/piobot_autopilot.sql`):

| Hari | Divisi | Jenis tiket | Skill | Otak |
|---|---|---|---|---|
| Senin, Rabu, Jumat | PioStudio | `psdraft` | `piostudio-psdraft` | otak default Hermes |
| Selasa, Kamis | PioLearn | `plmateri` | `piolearn-plscan` → `piolearn-plbuild` → `piolearn-plnote` → `piolearn-periksa` | `pio-deepseek` |
| Senin 07.00 (cron `piobot_tren_mingguan.py`, workflow `pbPSTrenMinggu01`) | PioStudio | `psdraft` mode tren | `piostudio-psdraft` (Mode RISET TREN) | otak default Hermes |

- PioLearn tidak berdiri sendiri (Blueprint): PioBot meneruskan tiap `plmateri` ke PioLearn, yang lebih dulu memutuskan
  kelas dan memberi arahan per staf (skill `piolearn-arahan`). Lalu staf mengerjakan berurutan: PLScan (asesmen), PLBuild (riset Apify, materi, latihan), PLNote (rundown, referensi, usulan jadwal, biaya, info peserta),
  lalu PioLearn memeriksa (putusan `Layak diajukan` / `Perlu perbaikan`). Hasil dirangkai jadi satu paket kelas di
  ACC Gate; tiap tahap tercatat di kegiatan agen (laporan harian). Tahap gagal → tiket `failed` dengan nama tahapnya.
- Riset wajib lewat Apify sebelum menulis: `docker/hermes-scripts/apify_riset.py` (actor `apify/rag-web-browser`,
  cari Google lalu ambil isi halaman; halaman media sosial dilewati). Kunci `APIFY_TOKEN` disalin dari `.env` kit
  ke `/opt/data/.env` Hermes. Batas 8 pencarian/hari (akun Apify gratis USD 5/bulan), log
  `/opt/data/autopilot/riset-log.md`. URL dicantumkan di bagian "Sumber riset (Apify)".
- Pilar/jalur bergilir tiap hari; agen mencatat topik di `/opt/data/autopilot/*-topik.md` agar tidak mengulang
  topik 30 hari terakhir.
- Maksimal 2 tiket otomatis per jenis yang belum selesai; selebihnya dilewati sampai Owner/PioCheck memutuskan.
- Bila ragu, agen menulis bagian "Pertanyaan untuk Owner". Router menyimpannya di `result.questions`, ACC Gate
  menampilkannya di kotak kuning, dan cron pengingat mengirim notifikasi HP dari PioBot ke Owner + PioCheck.
  Jawaban dikirim lewat tombol revisi; jawaban dari PioCheck diteruskan dulu ke Owner untuk ACC.
- Notifikasi HP diaktifkan sendiri di tiap perangkat: buka `/acc`, tekan **Aktifkan notifikasi HP**. Perangkat
  PioCheck hanya menerima kabar tiket, bukan kalender Owner.
- Uji manual: POST `http://n8n:5678/webhook/pio-autopilot` dengan body `{"kind":"plmateri"}` atau `{"kind":"psdraft"}`
  dan header `x-piobot-webhook-secret` (dari dalam container Hermes).

Pasang / ulang (mencadangkan config dan .env, restart container Hermes ±15 detik):

```bash
sudo bash /opt/hermes3d-kit/atur-otak.sh                      # kunci KIE yang sudah ada
KIE_API_KEY=... sudo -E bash /opt/hermes3d-kit/atur-otak.sh   # ganti kunci KIE
```

## Chat web dan chat keluhan (bukan lewat Hermes)

- Chat web PioBot (`/api/chat`) dan chat keluhan pelanggan (`/bantuan`, `/api/help/chat`) memakai GPT lewat 9Router
  (`PIOBOT_CHAT_URL=http://9router:20128/v1/messages`, login ChatGPT di dashboard 9Router): mode biasa `cx/gpt-5.6-luna`,
  tombol **High** di chat `cx/gpt-6.1-sol`; chat keluhan selalu Luna,
  dengan Kie sebagai cadangan. Sengaja **tidak** lewat Hermes: agen Hermes punya akses terminal server.
- `PIOBOT_CHAT_KEY` di `.env` kit = `NINEROUTER_API_KEY` di `/opt/data/.env` Hermes (disalin lewat pipa, tidak dicetak).
- Chat keluhan hanya menjawab dari tabel `piobot_policies` (diisi Owner di ACC Gate → Data kebijakan). Di luar itu
  tiket dialihkan ke Admin dan dikabarkan ke HP Owner/PioCheck lewat jadwal pengingat tiap menit.
- Login gabungan itpio.id: `ITPIO_SUPABASE_URL` + `ITPIO_SUPABASE_PUBLISHABLE_KEY` (Supabase website itpio.id).

## Model pembantu Hermes (hanya di server)

Semua `auxiliary` di `/opt/data/config.yaml` sudah tidak memakai Nous (belum login, membuat "Smart approvals" gagal dan
perintah terminal agen menggantung 300 detik menunggu manusia):
`approval` = openai-codex `gpt-6-luna`, `vision` = 9router `gemini/gemini-3.5-flash-lite`, sisanya = 9router
`oc/deepseek-v4.1-flash-free`. Cadangan config lama: `config.yaml.bak-auxiliary-*`.

## Perintah

Pasang / pasang ulang (aman diulang, kunci lama tetap dipakai):

```bash
sudo bash /opt/hermes3d-kit/pasang-ulang.sh
```

Login Tailscale pertama kali, lalu nyalakan Funnel:

```bash
sudo tailscale up --hostname=hermes-office
sudo tailscale funnel --bg http://127.0.0.1:3000
```

Ganti kunci login (semua browser otomatis keluar; kunci baru tampil sekali):

```bash
sudo bash /opt/hermes3d-kit/ganti-kunci.sh
```

Cek status:

```bash
systemctl status hermes3d hermes3d-adapter tailscaled --no-pager
tailscale funnel status
sudo tail -20 /var/log/hermes3d-keepalive.log
```

Matikan alamat publik (kantor tetap jalan di dalam server): `sudo tailscale funnel reset`, lalu hapus
`/etc/cron.d/hermes3d-keepalive` supaya tidak dinyalakan lagi.

## Alamat utama `https://workspace.itpio.id` (Cloudflare Tunnel + Access)

Alamat `*.ts.net` di atas tetap hidup sebagai cadangan. Alamat utama lewat Cloudflare (DNS itpio.id
dikelola di Cloudflare):

```
browser ─▶ Cloudflare Access (izin email, aplikasi `itpioworkspace`) ─▶ Tunnel `itpio-workspace`
        ─▶ cloudflared di server (keluar ke Cloudflare, tanpa port terbuka) ─▶ 127.0.0.1:3000 (login kantor)
```

- Dua lapis: Cloudflare Access dulu (hanya email di policy `owner`), lalu kunci login kantor.
  WebSocket juga melewati keduanya.
- Di server: `/etc/cloudflared/` (`cert.pem`, `itpio-workspace.json`, `config.yml`, milik root, grup
  `cloudflared`, 640), layanan `cloudflared-itpio` (user `cloudflared`, tanpa hak root), metrics hanya
  127.0.0.1:20241. Keepalive ikut menghidupkannya.
- Pasang ulang: `sudo bash /opt/hermes3d-kit/pasang-cloudflare.sh` (DNS tidak diarahkan kecuali
  `ARAHKAN_DNS=1`, supaya aplikasi Access dibuat dulu oleh Owner di Zero Trust → Access controls →
  Applications: Self-hosted, `workspace.itpio.id`, policy Allow untuk email Owner).
- Metode login Access diatur di Zero Trust (Integrations → Identity providers). One-time PIN = kode ke email.
- Matikan alamat ini: `sudo systemctl disable --now cloudflared-itpio` lalu hapus record DNS
  `workspace` di Cloudflare.

## Catatan

- Hermes hanya punya satu `API_SERVER_KEY`. Adapter memakai kunci yang sama dengan n8n (PioStudio).
  Kalau kunci itu dirotasi (lihat `../RAHASIA.md`), perbarui juga `/etc/hermes3d/adapter.env` lalu
  `sudo systemctl restart hermes3d-adapter`.
- Adapter Hermes3D tidak memeriksa token; karena itu ia hanya boleh listen di 127.0.0.1 (dicek keepalive).
- Saat pindah ke VPS: salin kit ini, jalankan `pasang-ulang.sh`, login Tailscale lagi. Alamat `*.ts.net`
  tetap sama selama nama mesin `hermes-office` dipakai (hapus mesin lama dari admin Tailscale dulu).
