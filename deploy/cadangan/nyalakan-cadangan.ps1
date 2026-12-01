<#
.SYNOPSIS
Nyalakan cadangan PioBot di PC: backup terbaru dari Google Drive -> volume Docker lokal -> versi aplikasi yang
tercatat di backup -> stack + Cloudflare Tunnel cadangan.itpio.id -> cek kesehatan.

.DESCRIPTION
Menolak jalan bila endpoint kesehatan server utama (https://pioassist.itpio.id/api/health) masih menjawab,
karena server dan cadangan tidak boleh hidup bersamaan (jadwal dobel, token bot Telegram bentrok). -Paksa
hanya berlaku setelah kalimat konfirmasi diketik persis.

Rahasia (kunci enkripsi backup, token tunnel cadangan) dari password manager: ketik tersembunyi, atau
-EnvFile <file di luar repo>. Tidak pernah ditulis ke repo, log, atau URL. Arsip didekripsi di folder kerja
sementara yang dihapus sesudahnya (juga bila gagal); dump database di arsip tidak disimpan.

Kode keluar: 0 = cadangan jalan dan sehat, 1 = gagal, 3 = ditolak (server utama hidup / Hermes lain jalan).

.EXAMPLE
powershell -ExecutionPolicy Bypass -File deploy\cadangan\nyalakan-cadangan.ps1
#>
[CmdletBinding()]
param(
  # Jalan walau server utama masih menjawab. Tetap harus mengetik kalimat konfirmasi.
  [switch]$Paksa,
  # Pakai arsip .tar.gz.gpg lokal, bukan unduh dari Drive.
  [string]$Arsip,
  # Volume cadangan sudah berisi (cadangan pernah dinyalakan): hapus isinya lalu pulihkan backup.
  [switch]$TimpaVolume,
  # File env DI LUAR repo berisi BACKUP_ENCRYPTION_KEY=... dan/atau CADANGAN_TUNNEL_TOKEN=...
  [string]$EnvFile,
  [string]$Remote = 'gdrive:PioBot-Backup',
  [string]$PrimaryUrl = 'https://pioassist.itpio.id',
  [string]$StandbyUrl = 'https://cadangan.itpio.id',
  # Folder state (worktree aplikasi, .env cadangan, versi). Default %LOCALAPPDATA%\PioBot-cadangan.
  [string]$StateDir,
  # Repo git PioBot di PC (sumber commit). Default: repo tempat script ini.
  [string]$RepoDir,
  [string]$BashPath,
  # Batas tunggu sampai https://cadangan.../api/health menjawab.
  [int]$TungguDetik = 300
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
. (Join-Path $PSScriptRoot 'cadangan-lib.ps1')

if (-not $StateDir) { $StateDir = Join-Path $env:LOCALAPPDATA 'PioBot-cadangan' }
if (-not $RepoDir) { $RepoDir = Split-Path -Parent (Split-Path -Parent $PSScriptRoot) }
$StateDir = [IO.Path]::GetFullPath($StateDir)
$RepoDir = [IO.Path]::GetFullPath($RepoDir)
$StandbyUrl = $StandbyUrl.TrimEnd('/')
$PrimaryUrl = $PrimaryUrl.TrimEnd('/')

function Invoke-Checked([string]$exe, [string[]]$argv, [string]$what) {
  $r = Invoke-Native $exe $argv
  if ($r.Code -ne 0) { throw "$what gagal (kode $($r.Code)): $(($r.Err + ' ' + $r.Out).Trim())" }
  return $r
}

function Get-ProjectContainers {
  $r = Invoke-Checked 'docker' @('ps', '--filter', "label=com.docker.compose.project=$CadanganProject", '--format', '{{json .}}') 'docker ps'
  return @(ConvertFrom-DockerPs ($r.Out -split "`n"))
}

$work = Join-Path $StateDir 'kerja'
$envNames = @('BACKUP_ENCRYPTION_KEY', 'CADANGAN_TUNNEL_TOKEN', 'CADANGAN_TUNNEL_CONFIG', 'CADANGAN_CADDYFILE',
  'APP_IMAGE_TAG', 'BACKUP_ENV_FILE', 'RESTORE_VOLUMES', 'RESTORE_ENV_FILE', 'RESTORE_META_DIR', 'TMPDIR')
$savedEnv = @{}
foreach ($n in $envNames) { $savedEnv[$n] = [Environment]::GetEnvironmentVariable($n) }
$exitCode = 0
try {
  # 1. Server utama harus mati. Dicek paling awal, sebelum menyentuh Docker, Drive, atau rahasia.
  $health = Get-HealthState "$PrimaryUrl/api/health"
  Write-Step "server utama $PrimaryUrl/api/health: $($health.State) ($($health.Detail))"
  $typed = $null
  if ($health.State -ne 'mati' -and $Paksa) {
    Write-Host ''
    Write-Host "Server utama MASIH MENJAWAB. Bila cadangan dinyalakan, jadwal jalan dua kali dan bot Telegram bentrok." -ForegroundColor Yellow
    Write-Host "Lanjut hanya bila Hermes di server sudah benar-benar dimatikan (docker compose stop di server)." -ForegroundColor Yellow
    try { $typed = Read-Host "Ketik persis '$CadanganConfirmPhrase' untuk lanjut" } catch { $typed = $null }
  }
  switch (Get-PrimaryDecision $health.State ([bool]$Paksa) $typed) {
    'tolak' {
      $exitCode = 3
      throw ("server utama masih hidup ($($health.Detail)). Cadangan tidak dinyalakan. Bila server memang " +
        'bermasalah walau endpoint kesehatan menjawab, matikan stack server dulu lalu jalankan lagi dengan -Paksa.')
    }
    'tolak-konfirmasi' { $exitCode = 3; throw 'kalimat konfirmasi tidak cocok. Cadangan tidak dinyalakan.' }
    'jalan-dipaksa' { Write-Warning 'dipaksa jalan walau server utama menjawab.' }
  }

  # 2. Prasyarat dan bentrokan di PC ini.
  $bash = Find-GitBash $BashPath
  foreach ($tool in @('docker', 'git', 'node')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool tidak ditemukan di PATH" }
  }
  if (-not $Arsip -and -not (Get-Command 'rclone' -ErrorAction SilentlyContinue)) {
    throw 'rclone tidak ditemukan. Pasang rclone dan jalankan `rclone config` (lihat deploy/cadangan/README.md), atau pakai -Arsip.'
  }
  if ((Invoke-Native 'docker' @('info', '--format', '{{.ServerVersion}}')).Code -ne 0) { throw 'Docker Desktop belum jalan' }
  if (@(Get-ProjectContainers).Count) {
    throw 'cadangan sudah jalan. Jalankan deploy\cadangan\matikan-cadangan.ps1 dulu bila ingin memulihkan ulang.'
  }
  $all = Invoke-Checked 'docker' @('ps', '--format', '{{json .}}') 'docker ps'
  $foreign = @(Find-ForeignHermes (ConvertFrom-DockerPs ($all.Out -split "`n")) $CadanganProject)
  if ($foreign.Count) {
    $exitCode = 3
    throw ("Hermes lain masih jalan di PC ini (image $($foreign[0].Image), project '$($foreign[0].Project)'). " +
      'Token bot Telegram akan bentrok. Hentikan dulu, mis. docker compose -f docker/docker-compose.yml stop.')
  }
  if ($EnvFile) {
    $EnvFile = [IO.Path]::GetFullPath($EnvFile)
    if (-not (Test-Path -LiteralPath $EnvFile)) { throw "file env tidak ada: $EnvFile" }
    if (Test-PathInside $EnvFile $RepoDir) { throw 'file env berisi rahasia harus di luar folder repo (repo ini publik)' }
  }
  $restoreSh = Join-Path $PSScriptRoot '..\ec2\backup\restore.sh'
  $tunnelTemplate = Join-Path $PSScriptRoot 'tunnel.yml'
  $caddyfile = Join-Path $PSScriptRoot 'Caddyfile.cadangan'
  $override = Join-Path $PSScriptRoot 'compose.cadangan.yml'

  # 3. Rahasia.
  $backupKey = Get-CadanganSecret 'BACKUP_ENCRYPTION_KEY' $EnvFile 'Kunci enkripsi backup'
  $tunnelToken = Get-CadanganSecret 'CADANGAN_TUNNEL_TOKEN' $EnvFile 'Token tunnel cadangan'
  if ($tunnelToken -match '\s') { throw 'token tunnel berisi spasi/baris baru; salin ulang dari password manager' }

  # 4. Folder kerja. Sisa jalan sebelumnya yang terputus (mungkin berisi hasil dekripsi) dihapus dulu.
  if (-not (Test-Path -LiteralPath $StateDir)) { New-Item -ItemType Directory -Path $StateDir | Out-Null }
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
  New-Item -ItemType Directory -Path $work | Out-Null

  # 5. Backup terbaru.
  if ($Arsip) {
    $archive = [IO.Path]::GetFullPath($Arsip)
    if (-not (Test-Path -LiteralPath $archive)) { throw "arsip tidak ada: $archive" }
    Write-Step "pakai arsip lokal $archive"
  } else {
    $ls = Invoke-Checked 'rclone' @('lsjson', '-R', '--files-only', $Remote) "rclone membaca $Remote"
    $pick = Select-LatestBackup ($ls.Out | ConvertFrom-Json)
    if (-not $pick) { throw "tidak ada backup lengkap (piobot-full) di $Remote" }
    $age = [int]([datetimeoffset]::UtcNow - $pick.ModTime).TotalDays
    Write-Step ("backup terpilih: {0} ({1:N1} MB, {2:yyyy-MM-dd HH:mm} UTC, {3} hari lalu)" -f $pick.Path, ($pick.Size / 1MB), $pick.ModTime.UtcDateTime, $age)
    if ($age -gt 8) { Write-Warning "backup terbaru sudah $age hari. Cek jadwal backup mingguan di server." }
    $archive = Join-Path $work 'arsip.tar.gz.gpg'
    Invoke-Checked 'rclone' @('copyto', (Join-RemotePath $Remote $pick.Path), $archive) 'unduh backup' | Out-Null
    if ((Get-Item -LiteralPath $archive).Length -ne $pick.Size) { throw 'ukuran arsip unduhan tidak sama dengan di Drive' }
  }

  # 6. Dekripsi + pulihkan volume lewat restore.sh (sama dengan server). Volume dibuat dulu dengan label
  #    compose supaya docker compose memakainya tanpa peringatan.
  $specs = @()
  foreach ($key in $CadanganVolumes.Keys) {
    $vol = $CadanganVolumes[$key]
    $name = "${CadanganProject}_$vol"
    Invoke-Checked 'docker' @('volume', 'create', '--label', "com.docker.compose.project=$CadanganProject",
      '--label', "com.docker.compose.volume=$vol", $name) "buat volume $name" | Out-Null
    $specs += "$key=$name"
  }
  $meta = Join-Path $work 'meta'
  $env:BACKUP_ENCRYPTION_KEY = $backupKey
  $backupKey = $null
  $env:BACKUP_ENV_FILE = Join-Path $work 'tidak-ada.env'
  $env:RESTORE_VOLUMES = $specs -join ' '
  $env:RESTORE_ENV_FILE = Join-Path $meta 'server.env'
  $env:RESTORE_META_DIR = $meta
  # mktemp restore.sh di folder kerja: hasil dekripsi tidak tercecer di %TEMP% bila proses terputus.
  $env:TMPDIR = $work -replace '\\', '/'
  $restoreArgs = @($restoreSh)
  if ($TimpaVolume) { $restoreArgs += '--force' }
  $restoreArgs += $archive
  Write-Step 'dekripsi dan pulihkan volume (restore.sh)'
  & $bash @restoreArgs
  if ($LASTEXITCODE -ne 0) {
    throw ("pemulihan gagal (kode $LASTEXITCODE). Kunci salah, arsip rusak, atau volume cadangan sudah berisi " +
      '(pakai -TimpaVolume untuk mengganti isinya dengan backup ini).')
  }
  $env:BACKUP_ENCRYPTION_KEY = $savedEnv['BACKUP_ENCRYPTION_KEY']

  $manifest = Read-KeyValue ([IO.File]::ReadAllLines((Join-Path $meta 'manifest.txt')))
  if ($manifest['kind'] -ne 'full') { throw "arsip bukan backup lengkap (kind=$($manifest['kind']))" }
  $versionFile = Join-Path $meta 'app-version.txt'
  if (-not (Test-Path -LiteralPath $versionFile)) { throw 'arsip tidak berisi app-version.txt' }
  $recorded = Read-KeyValue ([IO.File]::ReadAllLines($versionFile))
  $versiDir = Join-Path $StateDir 'versi'
  if (-not (Test-Path -LiteralPath $versiDir)) { New-Item -ItemType Directory -Path $versiDir | Out-Null }
  Copy-Item -LiteralPath (Join-Path $meta 'manifest.txt'), $versionFile -Destination $versiDir -Force
  $standbyEnv = Join-Path $StateDir 'cadangan.env'
  Write-LfFile $standbyEnv @(ConvertTo-StandbyEnv ([IO.File]::ReadAllLines((Join-Path $meta 'server.env'))) $StandbyUrl)
  # .env server asli dan dump database tidak disimpan.
  Remove-Item -LiteralPath $meta -Recurse -Force
  Write-Step "backup tanggal $($manifest['date']) dari $($manifest['host']) dipulihkan"
  Write-Step ('dump database dan .env server dari arsip sudah dihapus (abaikan saran pg_restore di atas): ' +
    'cadangan memakai database Supabase cloud yang sama dengan server')

  # 7. Versi aplikasi yang tercatat di backup, di worktree git terpisah (repo kerja Owner tidak diubah).
  $commit = [string]$recorded['commit']
  if ($commit -notmatch '^[0-9a-f]{40}$') { throw "backup tidak mencatat commit aplikasi yang sah (commit=$commit)" }
  if ($recorded['dirty'] -eq 'yes') {
    Write-Warning 'saat backup, folder aplikasi server punya perubahan yang belum di-commit; cadangan menjalankan commit-nya saja.'
  }
  if ((Invoke-Native 'git' @('-C', $RepoDir, 'cat-file', '-e', "$commit^{commit}")).Code -ne 0) {
    Write-Step "commit $commit belum ada di repo PC, ambil dari origin"
    Invoke-Native 'git' @('-C', $RepoDir, 'fetch', '--quiet', 'origin') | Out-Null
    if ((Invoke-Native 'git' @('-C', $RepoDir, 'cat-file', '-e', "$commit^{commit}")).Code -ne 0) {
      throw "commit $commit tidak ada di repo $RepoDir maupun origin"
    }
  }
  $app = Join-Path $StateDir 'app'
  if (Test-Path -LiteralPath $app) {
    Invoke-Native 'git' @('-C', $RepoDir, 'worktree', 'remove', '--force', $app) | Out-Null
    if (Test-Path -LiteralPath $app) { Remove-Item -LiteralPath $app -Recurse -Force }
    Invoke-Native 'git' @('-C', $RepoDir, 'worktree', 'prune') | Out-Null
  }
  Invoke-Checked 'git' @('-C', $RepoDir, 'worktree', 'add', '--detach', $app, $commit) 'git worktree add' | Out-Null
  $head = (Invoke-Checked 'git' @('-C', $app, 'rev-parse', 'HEAD') 'git rev-parse').Out.Trim()
  $baseCompose = Join-Path $app 'deploy\ec2\docker-compose.yml'
  if (-not (Test-Path -LiteralPath $baseCompose)) { throw "commit $commit tidak berisi deploy/ec2/docker-compose.yml" }
  Write-Step "aplikasi commit $head disiapkan di $app"

  # 8. Stack + tunnel.
  $tunnelConfig = Join-Path $StateDir 'tunnel.yml'
  $standbyHost = ([Uri]$StandbyUrl).Host
  $tunnelText = [IO.File]::ReadAllText($tunnelTemplate).Replace('cadangan.itpio.id', $standbyHost) -split "\r?\n"
  Write-LfFile $tunnelConfig $tunnelText
  $env:CADANGAN_TUNNEL_TOKEN = $tunnelToken
  $tunnelToken = $null
  $env:CADANGAN_TUNNEL_CONFIG = $tunnelConfig -replace '\\', '/'
  $env:CADANGAN_CADDYFILE = ([IO.Path]::GetFullPath($caddyfile)) -replace '\\', '/'
  $env:APP_IMAGE_TAG = 'cadangan-' + $commit.Substring(0, 12)
  $composeArgs = @('compose', '-p', $CadanganProject, '-f', $baseCompose, '-f', ([IO.Path]::GetFullPath($override)),
    '--env-file', $standbyEnv, 'up', '-d', '--build')
  Write-Step 'jalankan stack cadangan (docker compose up --build), bisa beberapa menit'
  & docker @composeArgs
  if ($LASTEXITCODE -ne 0) { throw "docker compose up gagal (kode $LASTEXITCODE). Lihat log di atas; matikan sisa dengan matikan-cadangan.ps1." }
  $env:CADANGAN_TUNNEL_TOKEN = $null
  Write-LfFile (Join-Path $StateDir 'status.txt') @(
    "project=$CadanganProject", "commit=$head", "backup_date=$($manifest['date'])", "standby_url=$StandbyUrl",
    "started=$((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))"
  )

  # 9. Versi yang jalan = versi di backup.
  $problems = @(Compare-AppVersion $recorded $head (Get-ProjectContainers))
  foreach ($p in $problems) { Write-Host "GAGAL versi: $p" -ForegroundColor Red }
  if (-not $problems.Count) { Write-Step "versi cocok dengan backup: commit $head, image n8n/9Router/Hermes/Caddy sama" }

  # 10. Tunggu host cadangan menjawab, lalu cek kesehatan lengkap dari luar.
  Write-Step "tunggu $StandbyUrl/api/health (maks $TungguDetik detik)"
  $deadline = (Get-Date).AddSeconds($TungguDetik)
  do {
    $s = Get-HealthState "$StandbyUrl/api/health" 10
    if ($s.State -eq 'hidup') { break }
    Start-Sleep -Seconds 3
  } while ((Get-Date) -lt $deadline)
  if ($s.State -ne 'hidup') {
    throw "host cadangan belum menjawab ($($s.Detail)). Cek: docker logs ${CadanganProject}-cloudflared-1"
  }
  $cek = Join-Path $app 'deploy\ec2\cek-kesehatan.cjs'
  if (-not (Test-Path -LiteralPath $cek)) { $cek = Join-Path $PSScriptRoot '..\ec2\cek-kesehatan.cjs' }
  & node $cek $StandbyUrl
  $healthCode = $LASTEXITCODE

  Write-Host ''
  if ($problems.Count -or $healthCode -ne 0) {
    $exitCode = 1
    Write-Host 'Cadangan JALAN tapi belum lolos semua pemeriksaan (lihat GAGAL di atas).' -ForegroundColor Red
    Write-Host 'Perbaiki, atau matikan: powershell -ExecutionPolicy Bypass -File deploy\cadangan\matikan-cadangan.ps1'
  } else {
    Write-Host "Cadangan HIDUP: $StandbyUrl (commit $head, backup $($manifest['date']))" -ForegroundColor Green
    Write-Host 'Langkah Owner: kabari pengguna alamat cadangan; login dan PWA di sana terpisah dari pioassist.'
    Write-Host 'Selesai: matikan-cadangan.ps1 DULU, baru nyalakan server utama (lihat deploy/cadangan/README.md).'
  }
} catch {
  Write-Host "GAGAL: $($_.Exception.Message)" -ForegroundColor Red
  if ($exitCode -eq 0) { $exitCode = 1 }
} finally {
  $backupKey = $null; $tunnelToken = $null
  foreach ($n in $envNames) { [Environment]::SetEnvironmentVariable($n, $savedEnv[$n]) }
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
exit $exitCode
