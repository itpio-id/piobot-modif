<#
.SYNOPSIS
Setup sekali: tunnel Cloudflare "piobot-cadangan" + DNS cadangan.itpio.id, lalu token tunnel ke clipboard
untuk disimpan di password manager. Hanya record cadangan.itpio.id yang dibuat/ditimpa.

.DESCRIPTION
Memakai izin akun cloudflare\cert.pem (sama dengan cloudflare/setup-tunnel.ps1; login bila belum ada).
Kredensial tunnel tidak disimpan di disk: file kredensial sementara dihapus, token hanya lewat clipboard
(tidak tampil, tidak masuk riwayat clipboard Windows) lalu clipboard dikosongkan setelah Enter.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File deploy\cadangan\siapkan-tunnel.ps1
#>
[CmdletBinding()]
param(
  [string]$Hostname = 'cadangan.itpio.id',
  [string]$TunnelName = 'piobot-cadangan'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
. (Join-Path $PSScriptRoot 'cadangan-lib.ps1')

$img = 'cloudflare/cloudflared:2026.11.1'
$certDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\cloudflare'))
$home_ = '/home/nonroot/.cloudflared'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('piobot-tunnel-' + [guid]::NewGuid().ToString('N'))
$exitCode = 0
try {
  if (-not (Test-Path -LiteralPath (Join-Path $certDir 'cert.pem'))) {
    Write-Host '1/4 Buka link yang muncul, login Cloudflare, pilih zona itpio.id, klik Authorize.' -ForegroundColor Cyan
    docker run --rm -it -v "${certDir}:$home_" $img tunnel login
    if ($LASTEXITCODE -ne 0) { throw 'login Cloudflare gagal' }
  } else { Write-Step '1/4 cloudflare\cert.pem sudah ada, lewati login' }

  New-Item -ItemType Directory -Path $tmp | Out-Null
  $base = @('run', '--rm', '-v', "${certDir}:${home_}:ro", '-v', "${tmp}:/out", $img, 'tunnel', '--origincert', "$home_/cert.pem")
  $list = Invoke-Native 'docker' ($base + @('list', '--output', 'json', '--name', $TunnelName))
  if ($list.Code -ne 0) { throw "daftar tunnel gagal: $($list.Err)" }
  try { $found = @($list.Out | ConvertFrom-Json | Where-Object { $_ }) } catch { $found = @() }
  if ($found.Count) {
    Write-Step "2/4 tunnel $TunnelName sudah ada"
  } else {
    Write-Step "2/4 buat tunnel $TunnelName"
    $r = Invoke-Native 'docker' ($base + @('create', '--credentials-file', '/out/kredensial.json', $TunnelName))
    if ($r.Code -ne 0) { throw "tunnel gagal dibuat: $($r.Err)" }
  }

  Write-Step "3/4 DNS $Hostname -> tunnel $TunnelName (record lain tidak disentuh)"
  $r = Invoke-Native 'docker' ($base + @('route', 'dns', '--overwrite-dns', $TunnelName, $Hostname))
  if ($r.Code -ne 0) { throw "DNS gagal: $($r.Err)" }

  $r = Invoke-Native 'docker' ($base + @('token', $TunnelName))
  if ($r.Code -ne 0 -or -not $r.Out.Trim()) { throw "token tunnel tidak bisa diambil: $($r.Err)" }
  Set-PrivateClipboard $r.Out.Trim()
  $r = $null
  Write-Host ''
  Write-Host '4/4 Token tunnel ada di clipboard (tidak ditampilkan).' -ForegroundColor Green
  Write-Host "    Tempel di password manager sebagai 'PioBot CADANGAN_TUNNEL_TOKEN', lalu tekan Enter."
  Read-Host 'Tekan Enter setelah tersimpan untuk mengosongkan clipboard' | Out-Null
  Set-Clipboard -Value ' '
  [System.Windows.Forms.Clipboard]::Clear()
  Write-Host 'Clipboard dikosongkan. Daftarkan juga redirect OAuth untuk host cadangan (lihat deploy/cadangan/README.md).'
} catch {
  Write-Host "GAGAL: $($_.Exception.Message)" -ForegroundColor Red
  $exitCode = 1
} finally {
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
exit $exitCode
