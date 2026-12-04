# Membuat kunci tanda tangan APK PioBot SEKALI SAJA, lalu menyimpannya sebagai GitHub secret.
# Dijalankan Owner di laptop sendiri (lihat docs/aplikasi-android/PANDUAN-OWNER.md, Bagian B).
# Sandi dibuat acak di laptop ini dan tidak pernah ditampilkan di chat. Salinan kunci + sandi disimpan di
# Documents\PioBot-RAHASIA supaya Owner memindahkannya ke password manager.
# Butuh: Java (keytool) dan GitHub CLI (gh) yang sudah login.
# Belum ada Java? Jalankan sekali: winget install --id EclipseAdoptium.Temurin.17.JDK -e
$ErrorActionPreference = "Stop"
$Repo = "itpio-id/piobot-modif"
$Folder = Join-Path ([Environment]::GetFolderPath("MyDocuments")) "PioBot-RAHASIA"
$Keystore = Join-Path $Folder "piobot-apk.jks"

if (Test-Path $Keystore) {
    Write-Host "BERHENTI: kunci sudah ada di $Keystore." -ForegroundColor Yellow
    Write-Host "Kunci APK tidak boleh dibuat ulang; APK baru tidak akan bisa menimpa aplikasi lama."
    exit 1
}
$Keytool = (Get-Command keytool -ErrorAction SilentlyContinue).Source
if (-not $Keytool) {
    $Keytool = Get-ChildItem "C:\Program Files\Eclipse Adoptium", "C:\Program Files\Java", "C:\Program Files\Microsoft" -Filter keytool.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Keytool) {
    Write-Host "Java belum terpasang. Jalankan dulu perintah ini, tunggu selesai, tutup dan buka lagi PowerShell:" -ForegroundColor Yellow
    Write-Host "  winget install --id EclipseAdoptium.Temurin.17.JDK -e"
    exit 1
}
gh auth status *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "GitHub CLI belum login. Jalankan: gh auth login" -ForegroundColor Yellow; exit 1 }

New-Item -ItemType Directory -Force $Folder | Out-Null
$bytes = New-Object byte[] 24
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$Password = [Convert]::ToBase64String($bytes).Replace("+", "A").Replace("/", "B").Replace("=", "")

Write-Host "Membuat kunci (sekitar 1 menit)..."
$env:PIOBOT_KS_PW = $Password
& $Keytool -genkeypair -keystore $Keystore -storetype PKCS12 -alias piobot -keyalg RSA -keysize 4096 -validity 10000 `
    -storepass:env PIOBOT_KS_PW -keypass:env PIOBOT_KS_PW -dname "CN=ITPIO, O=ITPIO, C=ID" *> $null
Remove-Item Env:PIOBOT_KS_PW
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $Keystore)) { Write-Host "Gagal membuat kunci." -ForegroundColor Red; exit 1 }

$Notes = Join-Path $Folder "SANDI-KUNCI-APK.txt"
@"
Kunci tanda tangan APK PioBot (dibuat $(Get-Date -Format "d MMM yyyy HH:mm"))
File kunci : piobot-apk.jks (folder ini)
Alias      : piobot
Sandi      : $Password

SIMPAN di password manager: lampirkan file piobot-apk.jks dan catat sandi di atas.
Setelah tersimpan di password manager, folder ini boleh dihapus dari laptop.
Kunci ini TIDAK BOLEH hilang dan TIDAK BOLEH dibuat ulang: tanpa kunci yang sama,
versi baru aplikasi tidak bisa dipasang menimpa yang lama.
"@ | Out-File -Encoding utf8 $Notes

Write-Host "Menyimpan ke GitHub secret repo $Repo..."
$B64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($Keystore))
gh secret set ANDROID_KEYSTORE_B64 --repo $Repo --body $B64 | Out-Null
gh secret set ANDROID_KEYSTORE_PASSWORD --repo $Repo --body $Password | Out-Null
gh secret set ANDROID_KEY_ALIAS --repo $Repo --body "piobot" | Out-Null
gh secret set ANDROID_KEY_PASSWORD --repo $Repo --body $Password | Out-Null
$Password = $null; $B64 = $null

Write-Host ""
Write-Host "SELESAI." -ForegroundColor Green
Write-Host "1. Empat GitHub secret sudah terisi (ANDROID_KEYSTORE_B64, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD)."
Write-Host "2. Buka folder $Folder lalu simpan isinya di password manager."
