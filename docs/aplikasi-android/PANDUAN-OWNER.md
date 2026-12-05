# Panduan Owner: menyiapkan aplikasi Android PioBot

Panduan ini untuk bagian yang **hanya bisa dikerjakan Owner** dengan akun Google dan GitHub milik Owner.
Kerjakan **satu langkah saja**, lalu cek kalimat "Berhasil bila…". Kalau tidak sama, berhenti dan kirim
tangkapan layar ke Claude. **Jangan pernah menempel isi file rahasia, sandi, atau kunci ke chat.**

Urutan:

- Bagian A: membuat proyek Firebase (untuk notifikasi HP)
- Bagian B: membuat kunci tanda tangan APK
- Bagian C: membuat APK di GitHub
- Bagian D: mengizinkan login Google di aplikasi
- Bagian E: memasang di server dan HP (dikerjakan bersama Claude, dengan izin Owner)

---

## Bagian A — Proyek Firebase

**A1.** Di laptop, buka Chrome lalu buka alamat `https://console.firebase.google.com`.
Masuk dengan akun Google Owner (yang dipakai untuk login PioAssist).
Berhasil bila: tampil halaman "Welcome to Firebase" atau daftar proyek.

**A2.** Klik **Create a project** (atau **Add project**).
Berhasil bila: muncul kotak "Enter your project name".

**A3.** Ketik nama proyek `PioBot`. Centang persetujuan bila diminta, lalu klik **Continue**.
Pada layar Google Analytics, matikan tombol **Enable Google Analytics**, lalu klik **Create project**.
Tunggu sampai muncul tulisan "Your new project is ready", klik **Continue**.
Berhasil bila: tampil halaman proyek PioBot.

**A4.** Di tengah halaman, klik ikon **Android** (robot hijau) bertuliskan "Add app".
Berhasil bila: muncul formulir "Register app".

**A5.** Di kolom **Android package name** ketik persis: `id.itpio.piobot`
Kolom **App nickname** isi `PioBot`. Kolom **SHA-1** biarkan kosong. Klik **Register app**.
Berhasil bila: muncul tombol **Download google-services.json**.

**A6.** Klik **Download google-services.json**. File tersimpan di folder Unduhan (Downloads).
Berhasil bila: di folder Downloads ada file `google-services.json`.

**A7.** Klik **Next**, **Next**, lalu **Continue to console**. (Langkah tambahan di layar itu sudah dikerjakan Claude di kode.)
Berhasil bila: kembali ke halaman proyek PioBot.

**A8.** Buka PowerShell di folder proyek PioBot di laptop, lalu jalankan satu perintah ini:

```powershell
.\android\scripts\simpan-firebase.ps1
```

Berhasil bila: tertulis hijau "SELESAI. GitHub secret GOOGLE_SERVICES_JSON_B64 sudah terisi".
(Kalau file ada di tempat lain: `.\android\scripts\simpan-firebase.ps1 -Path "C:\lokasi\google-services.json"`.)

**A9.** Kunci server untuk mengirim notifikasi. Di Firebase, klik ikon roda gigi (kiri atas) →
**Project settings** → tab **Service accounts** → tombol **Generate new private key** → **Generate key**.
Sebuah file `.json` terunduh.
Pindahkan file itu ke folder `Documents\PioBot-RAHASIA` dan **jangan dibuka/dikirim ke siapa pun**.
Berhasil bila: file `piobot-firebase-adminsdk-....json` ada di `Documents\PioBot-RAHASIA`.
File ini dipasang ke server di Bagian E.

---

## Bagian B — Kunci tanda tangan APK (sekali seumur aplikasi)

Kunci ini membuktikan bahwa APK baru benar-benar dari ITPIO. **Dibuat sekali saja dan tidak boleh hilang.**

**B1.** Pasang Java (sekali saja). Di PowerShell jalankan:

```powershell
winget install --id EclipseAdoptium.Temurin.17.JDK -e
```

Tunggu sampai selesai, lalu tutup PowerShell dan buka lagi di folder proyek PioBot.
Berhasil bila: perintah `keytool -help` menampilkan daftar perintah (bukan "not recognized").

**B2.** Di PowerShell (folder proyek PioBot), jalankan:

```powershell
.\android\scripts\buat-kunci-apk.ps1
```

Tunggu sekitar 1–3 menit.
Berhasil bila: tertulis hijau "SELESAI." dan "Empat GitHub secret sudah terisi".

**B3.** Buka folder `Documents\PioBot-RAHASIA`. Di password manager, buat catatan baru "Kunci APK PioBot":
lampirkan file `piobot-apk.jks` dan salin isi file `SANDI-KUNCI-APK.txt`.
Berhasil bila: catatan di password manager berisi file kunci dan sandinya.

**B4.** Cek di GitHub: buka `https://github.com/itpio-id/piobot-modif/settings/secrets/actions`.
Berhasil bila: terlihat 5 nama secret: `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `GOOGLE_SERVICES_JSON_B64`. (Isinya memang tidak bisa dilihat.)

---

## Bagian C — Membuat APK di GitHub

Bagian ini baru bisa setelah Owner mengizinkan Claude mengirim (push) kode aplikasi ke GitHub.

**C1.** Buka `https://github.com/itpio-id/piobot-modif/actions/workflows/android-apk.yml`.
Klik tombol **Run workflow**, pilih cabang yang disebut Claude, lalu klik **Run workflow** hijau.
Berhasil bila: muncul baris baru berwarna kuning (sedang berjalan).

**C2.** Tunggu 5–10 menit sampai baris itu berubah hijau ✓. Klik baris itu.
Berhasil bila: di bawah, bagian **Artifacts**, ada `PioBotAssist-<versi>.apk` (mis. `PioBotAssist-1.1.0.apk`).
(Kalau namanya berakhiran `-uji-debug`, berarti Bagian B belum selesai.)

**C3.** Di halaman yang sama, lihat kotak **PioBotAssist-<versi>.apk (rilis)**. Salin baris `SHA-1` (huruf dan angka dipisah titik dua) ke Notepad.
Nilai ini bukan rahasia; dipakai di Bagian D.
Berhasil bila: Notepad berisi satu baris SHA-1.

---

## Bagian D — Mengizinkan login Google di aplikasi

**D1.** Buka `https://console.cloud.google.com/apis/credentials` dengan akun Google Owner.
Di atas, pilih proyek Google Cloud yang **sama dengan login web PioAssist** (yang memiliki "Web client" PioAssist).
Berhasil bila: di daftar "OAuth 2.0 Client IDs" terlihat client Web yang dipakai PioAssist.

**D2.** Klik **+ Create credentials** → **OAuth client ID**.
Pada **Application type** pilih **Android**.
Berhasil bila: muncul kolom "Package name" dan "SHA-1 certificate fingerprint".

**D3.** Isi **Name** `PioBot Android`, **Package name** `id.itpio.piobot`, dan **SHA-1** dari Notepad (C3).
Klik **Create**.
Berhasil bila: muncul "OAuth client created". Tidak ada yang perlu disalin; cukup tutup kotaknya.

---

## Bagian E — Server dan HP (bersama Claude, dengan izin Owner)

Claude tidak mengerjakan langkah ini tanpa izin Owner.

**E1.** Jalankan `supabase/piobot_app.sql` di Supabase SQL Editor (tabel HP, notifikasi, catatan tindakan).
**E2.** Pasang kunci Firebase dari A9 ke `.env` server sebagai `FCM_SERVICE_ACCOUNT_B64` (Claude memandu, isi file tidak lewat chat), lalu pasang versi web baru.
**E3.** Di HP: unduh APK dari GitHub (C2), buka file zip, ketuk file `.apk`, izinkan "Instal aplikasi tak dikenal" untuk Chrome/File, lalu **Instal**.
**E4.** Buka PioBot, buka dengan sidik jari, **Masuk dengan Google**, izinkan notifikasi, lalu ikuti panduan baterai di layar.
Berhasil bila: di PioAssist web halaman `/acc`, kartu **HP terdaftar** menampilkan HP Owner dengan status "aktif".
