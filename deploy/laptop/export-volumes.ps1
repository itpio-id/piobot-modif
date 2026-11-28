<#
.SYNOPSIS
Ekspor volume n8n, 9Router, dan Hermes dari stack Docker laptop ke arsip backup terenkripsi
berformat sama dengan backup.sh full (tiket 05), supaya server memulihkannya dengan restore.sh.

.DESCRIPTION
Volume dibaca read-only lewat container sekali pakai. Container dan volume live tidak dihentikan,
diubah, atau dihapus. Pola exclude.txt kit backup ikut dipakai (video, cache/profil browser).
Kunci n8n diambil dari file config di volume n8n (tidak dibuat baru) dan ikut di env/.env arsip.
Kunci enkripsi backup diketik tersembunyi (dua kali), atau dari env BACKUP_ENCRYPTION_KEY.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File deploy\laptop\export-volumes.ps1
#>
[CmdletBinding()]
param(
  # kunci=volume_docker dipisah spasi, sama seperti BACKUP_VOLUMES. Default = stack docker/ laptop.
  [string]$Volumes = 'n8n=docker_n8n-data 9router=docker_9router-data hermes=hermes_isolated_data',
  # Default: Documents\piobot-laptop-full-<tanggal>.tar.gz.gpg
  [string]$OutFile,
  [string]$TarImage = 'ubuntu:24.04',
  # bash milik Git for Windows (bukan WSL). Kosong = cari otomatis.
  [string]$BashPath,
  # Timpa OutFile yang sudah ada.
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
. (Join-Path $PSScriptRoot 'common.ps1')

$MinKeyLength = 12

function Get-BackupKey {
  if ($env:BACKUP_ENCRYPTION_KEY) {
    Write-Step 'kunci enkripsi backup diambil dari env BACKUP_ENCRYPTION_KEY'
    return $env:BACKUP_ENCRYPTION_KEY
  }
  try {
    Write-Host 'Kunci enkripsi backup (baru, simpan di password manager). Ketikan tidak tampil.'
    $first = Read-Host -AsSecureString 'Kunci enkripsi backup'
    $second = Read-Host -AsSecureString 'Ulangi kunci'
  } catch {
    throw 'kunci enkripsi backup tidak bisa ditanyakan (terminal non-interaktif). Isi env BACKUP_ENCRYPTION_KEY.'
  }
  $a = ConvertFrom-SecureStringPlain $first
  $b = ConvertFrom-SecureStringPlain $second
  if ($a -cne $b) { throw 'kedua kunci tidak sama' }
  return $a
}

function Get-VolumeSpecs([string]$text) {
  $specs = @()
  foreach ($item in ($text -split '\s+' | Where-Object { $_ })) {
    if ($item -notmatch '^([A-Za-z0-9_.-]+)=([A-Za-z0-9][A-Za-z0-9_.-]*)$') { throw "format volume salah: '$item' (harus kunci=volume)" }
    $specs += [pscustomobject]@{ Key = $Matches[1]; Name = $Matches[2]; Spec = $item }
  }
  if (-not ($specs | Where-Object { $_.Key -eq 'n8n' })) { throw 'daftar volume harus berisi n8n=<volume>' }
  return $specs
}

# Container (jalan atau berhenti) yang memakai volume: untuk peringatan dan app-version.txt.
function Get-VolumeContainers([string]$volume) {
  $r = Invoke-Native 'docker' @('ps', '-a', '-q', '--filter', "volume=$volume")
  if ($r.Code -ne 0) { return @() }
  $list = @()
  foreach ($id in ($r.Out -split "`n" | Where-Object { $_.Trim() })) {
    $i = Invoke-Native 'docker' @('inspect', $id.Trim(), '--format', '{{json .}}')
    if ($i.Code -eq 0) { $list += ($i.Out | ConvertFrom-Json) }
  }
  return $list
}

$work = $null
$savedEnvKey = $env:BACKUP_ENCRYPTION_KEY
$exitCode = 0
try {
  $bash = Find-GitBash $BashPath
  $specs = Get-VolumeSpecs $Volumes
  $date = Get-Date -Format 'yyyy-MM-dd'
  if (-not $OutFile) {
    $OutFile = Join-Path ([Environment]::GetFolderPath('MyDocuments')) "piobot-laptop-full-$date.tar.gz.gpg"
  }
  $OutFile = [IO.Path]::GetFullPath($OutFile)
  if ((Test-Path -LiteralPath $OutFile) -and -not $Force) { throw "sudah ada: $OutFile (pakai -Force untuk menimpa)" }
  $outDir = Split-Path -Parent $OutFile
  if (-not (Test-Path -LiteralPath $outDir)) { throw "folder tujuan tidak ada: $outDir" }

  $images = @()
  foreach ($s in $specs) {
    if ((Invoke-Native 'docker' @('volume', 'inspect', $s.Name)).Code -ne 0) { throw "volume docker tidak ada: $($s.Name)" }
    foreach ($c in (Get-VolumeContainers $s.Name)) {
      $svc = $c.Config.Labels.PSObject.Properties['com.docker.compose.service']
      $svc = if ($svc) { $svc.Value } else { $c.Name.TrimStart('/') }
      $images += "image.$svc=$($c.Config.Image)"
      $images += "image.$svc.id=$($c.Image)"
      $ver = $c.Config.Labels.PSObject.Properties['org.opencontainers.image.version']
      if ($ver) { $images += "image.$svc.version=$($ver.Value)" }
      if ($c.State.Running) {
        Write-Warning ("volume $($s.Name) dipakai container '$($c.Name.TrimStart('/'))' yang sedang jalan. " +
          'Hasilnya cukup untuk uji; untuk ekspor final saat peralihan, hentikan stack laptop dulu ' +
          '(docker compose -f docker/docker-compose.yml stop) supaya database tersalin utuh.')
      }
    }
  }

  $backupKey = Get-BackupKey
  if ($backupKey.Length -lt $MinKeyLength) { throw "kunci enkripsi backup minimal $MinKeyLength karakter" }
  $n8nKey = Read-N8nKey ($specs | Where-Object { $_.Key -eq 'n8n' }).Name $TarImage
  Write-Step 'kunci n8n dibaca dari file config volume n8n (tidak ditampilkan)'

  $work = Join-Path ([IO.Path]::GetTempPath()) ('piobot-export-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path (Join-Path $work 'stage\env') | Out-Null
  $stage = Join-Path $work 'stage'

  $created = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
  Write-LfFile (Join-Path $stage 'manifest.txt') @(
    'format=1', 'kind=full', "date=$date", "semester=$(Get-Semester (Get-Date))", "created=$created",
    "host=$env:COMPUTERNAME", "volumes=$(($specs | ForEach-Object { $_.Key }) -join ' ')", 'source=laptop'
  )
  $repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
  $commit = Invoke-Native 'git' @('-C', $repo, 'rev-parse', 'HEAD')
  $dirty = Invoke-Native 'git' @('-C', $repo, 'status', '--porcelain', '--untracked-files=no')
  $version = if ($commit.Code -eq 0) { @("commit=$($commit.Out.Trim())", "dirty=$(if ($dirty.Out.Trim()) { 'yes' } else { 'no' })") }
             else { @('commit=unknown', 'dirty=unknown') }
  Write-LfFile (Join-Path $stage 'app-version.txt') ($version + ($images | Select-Object -Unique))
  # Bukan .env server lengkap: hanya nilai dari laptop yang wajib sama di .env server (W10).
  Write-LfFile (Join-Path $stage 'env\.env') @(
    '# Dari ekspor laptop (deploy/laptop/export-volumes.ps1). Bukan .env server lengkap:',
    '# salin nilai di bawah ke .env server, jangan menimpa .env server dengan file ini.',
    "N8N_ENCRYPTION_KEY=$n8nKey"
  )
  $n8nKey = $null

  $env:BACKUP_ENCRYPTION_KEY = $backupKey
  $backupKey = $null
  $part = "$OutFile.part"
  $packArgs = @((Join-Path $PSScriptRoot 'pack.sh'), $stage, $part, $TarImage) + @($specs | ForEach-Object { $_.Spec })
  & $bash @packArgs
  if ($LASTEXITCODE -ne 0) { throw "pembuatan arsip gagal (kode $LASTEXITCODE)" }
  Move-Item -LiteralPath $part -Destination $OutFile -Force

  $size = (Get-Item -LiteralPath $OutFile).Length
  $hash = (Get-FileHash -LiteralPath $OutFile -Algorithm SHA256).Hash.ToLower()
  Write-Host ''
  Write-Host "Selesai: $OutFile"
  Write-Host ('Ukuran: {0:N1} MB, SHA256: {1}' -f ($size / 1MB), $hash)
  Write-Host 'Langkah berikutnya: lihat deploy/laptop/README.md (simpan kedua kunci di password manager, salin arsip ke server, restore).'
} catch {
  Write-Host "GAGAL: $($_.Exception.Message)" -ForegroundColor Red
  $exitCode = 1
} finally {
  $env:BACKUP_ENCRYPTION_KEY = $savedEnvKey
  $backupKey = $null; $n8nKey = $null
  if ($work -and (Test-Path -LiteralPath $work)) { Remove-Item -LiteralPath $work -Recurse -Force }
  if ($OutFile -and (Test-Path -LiteralPath "$OutFile.part")) { Remove-Item -LiteralPath "$OutFile.part" -Force }
}
exit $exitCode
