# Setup sekali: login Cloudflare, buat tunnel "pioassist", arahkan pioassist.itpio.id ke tunnel.
# Syarat: itpio.id sudah ditambahkan di dashboard Cloudflare (status zona boleh masih Pending).
# Jalankan dari root repo:  powershell -ExecutionPolicy Bypass -File cloudflare\setup-tunnel.ps1

$ErrorActionPreference = "Stop"
$dir = $PSScriptRoot
$img = "cloudflare/cloudflared:2026.11.1"
$hostname = "pioassist.itpio.id"
$home_ = "/home/nonroot/.cloudflared"

function Invoke-Cloudflared([string[]]$cfArgs) {
  docker run --rm -it -v "${dir}:${home_}" $img @cfArgs
  if ($LASTEXITCODE -ne 0) { throw "cloudflared $($cfArgs -join ' ') gagal (exit $LASTEXITCODE)." }
}

if (-not (Test-Path "$dir\cert.pem")) {
  Write-Host "1/3 Buka link yang muncul, login Cloudflare, lalu pilih zona itpio.id dan klik Authorize." -ForegroundColor Cyan
  Invoke-Cloudflared @("tunnel", "login")
} else { Write-Host "1/3 cert.pem sudah ada, lewati login." }

if (-not (Test-Path "$dir\pioassist.json")) {
  Write-Host "2/3 Membuat tunnel pioassist..." -ForegroundColor Cyan
  Invoke-Cloudflared @("tunnel", "--origincert", "$home_/cert.pem", "create", "--credentials-file", "$home_/pioassist.json", "pioassist")
} else { Write-Host "2/3 pioassist.json sudah ada, lewati pembuatan tunnel." }

Write-Host "3/3 Membuat DNS $hostname -> tunnel pioassist..." -ForegroundColor Cyan
Invoke-Cloudflared @("tunnel", "--origincert", "$home_/cert.pem", "route", "dns", "--overwrite-dns", "pioassist", $hostname)

Write-Host ""
Write-Host "Selesai. Nyalakan tunnel:" -ForegroundColor Green
Write-Host "  docker compose -f cloudflare/docker-compose.yml up -d"
