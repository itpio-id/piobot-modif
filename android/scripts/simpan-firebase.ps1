# Menyimpan google-services.json (dari Firebase) sebagai GitHub secret GOOGLE_SERVICES_JSON_B64.
# Dijalankan Owner di laptop sendiri (lihat docs/aplikasi-android/PANDUAN-OWNER.md, Bagian A).
# Isi file tidak ditampilkan dan tidak lewat chat.
param([string]$Path = (Join-Path ([Environment]::GetFolderPath("UserProfile")) "Downloads\google-services.json"))
$ErrorActionPreference = "Stop"
$Repo = "itpio-id/piobot-modif"

if (-not (Test-Path $Path)) {
    Write-Host "File tidak ditemukan: $Path" -ForegroundColor Yellow
    Write-Host "Unduh google-services.json dari Firebase dulu (Bagian A langkah A7), atau jalankan:"
    Write-Host '  .\android\scripts\simpan-firebase.ps1 -Path "C:\lokasi\google-services.json"'
    exit 1
}
$json = Get-Content -Raw -Encoding utf8 $Path | ConvertFrom-Json
$packages = @($json.client | ForEach-Object { $_.client_info.android_client_info.package_name })
if ($packages -notcontains "id.itpio.piobot") {
    Write-Host "File ini bukan untuk aplikasi id.itpio.piobot (isinya: $($packages -join ', '))." -ForegroundColor Yellow
    Write-Host "Ulangi Bagian A langkah A5: nama paket harus persis id.itpio.piobot"
    exit 1
}
gh auth status *> $null
if ($LASTEXITCODE -ne 0) { Write-Host "GitHub CLI belum login. Jalankan: gh auth login" -ForegroundColor Yellow; exit 1 }

$B64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path $Path)))
gh secret set GOOGLE_SERVICES_JSON_B64 --repo $Repo --body $B64 | Out-Null
$B64 = $null
Write-Host "SELESAI. GitHub secret GOOGLE_SERVICES_JSON_B64 sudah terisi untuk proyek Firebase $($json.project_info.project_id)." -ForegroundColor Green
