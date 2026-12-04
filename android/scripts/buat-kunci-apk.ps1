# Membuat kunci tanda tangan APK PioBot SEKALI SAJA, lalu menyimpannya sebagai GitHub secret.
# Dijalankan Owner di laptop sendiri (lihat docs/aplikasi-android/PANDUAN-OWNER.md, Bagian B).
# Sandi dibuat acak di laptop ini dan tidak pernah ditampilkan di chat. Salinan kunci + sandi disimpan di
# Documents\PioBot-RAHASIA supaya Owner memindahkannya ke password manager.
# Butuh: Java (keytool) dan GitHub CLI (gh) yang sudah login.
# Belum ada Java? Jalankan sekali: winget install --id EclipseAdoptium.Temurin.17.JDK -e
#
# Aman dijalankan ulang:
# - Kunci lengkap (piobot-apk.jks + SANDI-KUNCI-APK.txt) sudah ada -> kunci TIDAK dibuat ulang,
#   hanya GitHub secret yang dikirim ulang.
# - Ada piobot-apk.jks tanpa SANDI-KUNCI-APK.txt (sisa percobaan gagal) -> file itu disisihkan
#   (diganti nama, tidak dihapus) lalu kunci baru dibuat.

# Windows PowerShell 5.1: program luar (keytool, gh) menulis info ke stderr. Dengan "Stop" itu dianggap
# error dan script berhenti di tengah jalan. Jadi "Continue", dan keberhasilan dicek lewat $LASTEXITCODE.
$ErrorActionPreference = "Continue"
$Repo = "itpio-id/piobot-modif"
$Folder = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "PioBot-RAHASIA"
$Keystore = Join-Path $Folder "piobot-apk.jks"
$Notes = Join-Path $Folder "SANDI-KUNCI-APK.txt"
$Alias = "piobot"

function Stop-Gagal([string]$Pesan) {
    Write-Host $Pesan -ForegroundColor Red
    exit 1
}

# --- Cek alat ---
$Keytool = (Get-Command keytool -ErrorAction SilentlyContinue).Source
if (-not $Keytool) {
    $Keytool = Get-ChildItem "C:\Program Files\Eclipse Adoptium", "C:\Program Files\Java", "C:\Program Files\Microsoft" -Filter keytool.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Keytool) {
    Write-Host "Java belum terpasang. Jalankan dulu perintah ini, tunggu selesai, tutup dan buka lagi PowerShell:" -ForegroundColor Yellow
    Write-Host "  winget install --id EclipseAdoptium.Temurin.17.JDK -e"
    exit 1
}
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    Stop-Gagal "GitHub CLI (gh) belum terpasang. Jalankan: winget install --id GitHub.cli -e  lalu buka lagi PowerShell."
}
gh auth status *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "GitHub CLI belum login. Jalankan: gh auth login" -ForegroundColor Yellow; exit 1 }

New-Item -ItemType Directory -Force $Folder | Out-Null

# --- Sisa percobaan gagal: kunci ada tapi sandinya tidak tercatat ---
if ((Test-Path $Keystore) -and -not (Test-Path $Notes)) {
    $Sisih = Join-Path $Folder ("piobot-apk.gagal-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".jks")
    Move-Item -LiteralPath $Keystore -Destination $Sisih
    Write-Host "Kunci dari percobaan sebelumnya tidak punya catatan sandi, jadi tidak bisa dipakai." -ForegroundColor Yellow
    Write-Host "File itu disisihkan (tidak dihapus): $Sisih"
    Write-Host "Membuat kunci baru..."
}

if (Test-Path $Keystore) {
    # --- Kunci lengkap sudah ada: pakai lagi, jangan buat ulang ---
    $Baris = Select-String -LiteralPath $Notes -Pattern '^\s*Sandi\s*:\s*(\S+)\s*$' | Select-Object -First 1
    if (-not $Baris) { Stop-Gagal "Kunci ada, tetapi sandi tidak terbaca di $Notes. Berhenti; kirim tangkapan layar ke Claude (jangan kirim isi file)." }
    $Password = $Baris.Matches[0].Groups[1].Value
    $env:PIOBOT_KS_PW = $Password
    try {
        & $Keytool -list -keystore $Keystore -storetype PKCS12 -alias $Alias -storepass:env PIOBOT_KS_PW *> $null
        $KodeCek = $LASTEXITCODE
    } finally {
        Remove-Item Env:PIOBOT_KS_PW -ErrorAction SilentlyContinue
    }
    if ($KodeCek -ne 0) { Stop-Gagal "Kunci ada, tetapi sandi di $Notes tidak cocok. Berhenti; kirim tangkapan layar ke Claude (jangan kirim isi file)." }
    Write-Host "Kunci APK sudah ada dan sandinya cocok. Kunci TIDAK dibuat ulang; hanya GitHub secret yang dikirim." -ForegroundColor Cyan
} else {
    # --- Buat kunci baru ---
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $Password = [Convert]::ToBase64String($bytes).Replace("+", "A").Replace("/", "B").Replace("=", "")

    # Catat sandi DULU, supaya kunci tidak pernah ada tanpa sandinya.
    @"
Kunci tanda tangan APK PioBot (dibuat $(Get-Date -Format "d MMM yyyy HH:mm"))
File kunci : piobot-apk.jks (folder ini)
Alias      : $Alias
Sandi      : $Password

SIMPAN di password manager: lampirkan file piobot-apk.jks dan catat sandi di atas.
Setelah tersimpan di password manager, folder ini boleh dihapus dari laptop.
Kunci ini TIDAK BOLEH hilang dan TIDAK BOLEH dibuat ulang: tanpa kunci yang sama,
versi baru aplikasi tidak bisa dipasang menimpa yang lama.
"@ | Out-File -Encoding utf8 $Notes

    Write-Host "Membuat kunci (sekitar 1 menit)..."
    $env:PIOBOT_KS_PW = $Password
    try {
        & $Keytool -genkeypair -keystore $Keystore -storetype PKCS12 -alias $Alias -keyalg RSA -keysize 4096 -validity 10000 `
            -storepass:env PIOBOT_KS_PW -keypass:env PIOBOT_KS_PW -dname "CN=ITPIO, O=ITPIO, C=ID" *> $null
        $KodeKeytool = $LASTEXITCODE
    } finally {
        Remove-Item Env:PIOBOT_KS_PW -ErrorAction SilentlyContinue
    }
    if ($KodeKeytool -ne 0 -or -not (Test-Path $Keystore)) {
        if (Test-Path $Keystore) {
            Move-Item -LiteralPath $Keystore -Destination (Join-Path $Folder ("piobot-apk.gagal-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".jks"))
        }
        Remove-Item -LiteralPath $Notes -ErrorAction SilentlyContinue
        Stop-Gagal "Gagal membuat kunci (kode $KodeKeytool). Belum ada yang dikirim ke GitHub. Kirim tangkapan layar ke Claude."
    }
    Write-Host "Kunci dibuat." -ForegroundColor Green
}

# --- Kirim ke GitHub secret, cek satu per satu ---
Write-Host "Menyimpan ke GitHub secret repo $Repo..."
$B64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($Keystore))
$Secrets = [ordered]@{
    "ANDROID_KEYSTORE_B64"      = $B64
    "ANDROID_KEYSTORE_PASSWORD" = $Password
    "ANDROID_KEY_ALIAS"         = $Alias
    "ANDROID_KEY_PASSWORD"      = $Password
}
$Gagal = @()
foreach ($Nama in $Secrets.Keys) {
    gh secret set $Nama --repo $Repo --body $Secrets[$Nama] *> $null
    if ($LASTEXITCODE -ne 0) { $Gagal += $Nama } else { Write-Host "  OK  $Nama" }
}
$Password = $null; $B64 = $null; $Secrets = $null

Write-Host ""
if ($Gagal.Count -gt 0) {
    Write-Host "KUNCI SUDAH AMAN di $Folder, tetapi GitHub secret ini GAGAL terisi:" -ForegroundColor Yellow
    $Gagal | ForEach-Object { Write-Host "  - $_" -ForegroundColor Yellow }
    Write-Host "Jangan hapus folder $Folder. Kirim tangkapan layar ke Claude."
    Write-Host "(Menjalankan script ini lagi aman: kunci lama dipakai, tidak dibuat ulang.)"
    exit 1
}
Write-Host "SELESAI." -ForegroundColor Green
Write-Host "1. Empat GitHub secret sudah terisi (ANDROID_KEYSTORE_B64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD)."
Write-Host "2. Buka folder $Folder lalu simpan isinya di password manager."
