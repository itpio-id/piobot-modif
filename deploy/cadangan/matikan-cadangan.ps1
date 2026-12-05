<#
.SYNOPSIS
Matikan cadangan PioBot di PC: hentikan tunnel cadangan.itpio.id lalu seluruh stack cadangan.

.DESCRIPTION
Tunnel dihentikan lebih dulu supaya tidak ada pengunjung yang masuk saat layanan lain berhenti. Container
dan network cadangan dihapus; volume data cadangan (n8n, 9Router, Hermes) disimpan supaya bisa diperiksa.
.env cadangan (berisi rahasia) dihapus dari folder state; dibuat ulang dari backup saat cadangan dinyalakan lagi.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File deploy\cadangan\matikan-cadangan.ps1
#>
[CmdletBinding()]
param(
  [string]$StateDir
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
. (Join-Path $PSScriptRoot 'cadangan-lib.ps1')

if (-not $StateDir) { $StateDir = Join-Path $env:LOCALAPPDATA 'PioBot-cadangan' }

function Get-StandbyContainers {
  $r = Invoke-Native 'docker' @('ps', '-a', '--filter', "label=com.docker.compose.project=$CadanganProject", '--format', '{{json .}}')
  if ($r.Code -ne 0) { throw "docker ps gagal: $($r.Err)" }
  return @(ConvertFrom-DockerPs ($r.Out -split "`n"))
}

$exitCode = 0
try {
  if ((Invoke-Native 'docker' @('info', '--format', '{{.ServerVersion}}')).Code -ne 0) { throw 'Docker Desktop belum jalan' }
  $containers = @(Get-StandbyContainers)
  if (-not $containers.Count) {
    Write-Step 'tidak ada container cadangan'
  } else {
    $tunnel = @($containers | Where-Object { $_.Service -eq 'cloudflared' } | ForEach-Object { $_.Id })
    $rest = @($containers | Where-Object { $_.Service -ne 'cloudflared' } | ForEach-Object { $_.Id })
    if ($tunnel.Count) {
      Write-Step 'hentikan tunnel cadangan'
      $r = Invoke-Native 'docker' (@('stop') + $tunnel)
      if ($r.Code -ne 0) { throw "tunnel tidak bisa dihentikan: $($r.Err)" }
    }
    if ($rest.Count) {
      Write-Step 'hentikan stack cadangan (web, n8n, 9Router, Hermes, Caddy)'
      $r = Invoke-Native 'docker' (@('stop', '--time', '30') + $rest)
      if ($r.Code -ne 0) { throw "stack tidak bisa dihentikan: $($r.Err)" }
    }
    $r = Invoke-Native 'docker' (@('rm') + @($containers | ForEach-Object { $_.Id }))
    if ($r.Code -ne 0) { Write-Warning "container cadangan tidak terhapus: $($r.Err)" }
  }
  Invoke-Native 'docker' @('network', 'rm', "${CadanganProject}_default") | Out-Null

  $still = @(Get-StandbyContainers | Where-Object { $_.State -eq 'running' })
  if ($still.Count) { throw "masih ada container cadangan yang jalan: $(($still | ForEach-Object { $_.Service }) -join ', ')" }

  $envFile = Join-Path $StateDir 'cadangan.env'
  if (Test-Path -LiteralPath $envFile) { Remove-Item -LiteralPath $envFile -Force }
  $status = Join-Path $StateDir 'status.txt'
  if (Test-Path -LiteralPath $status) { Remove-Item -LiteralPath $status -Force }

  Write-Host ''
  Write-Host 'Cadangan MATI: tunnel dan stack berhenti, cadangan.itpio.id tidak melayani lagi.' -ForegroundColor Green
  Write-Host "Volume data cadangan disimpan (${CadanganProject}_n8n_data, _9router_data, _hermes_data)."
  Write-Host 'Langkah Owner: nyalakan server utama, cek pioassist, lalu kabari pengguna kembali ke pioassist.itpio.id.'
} catch {
  Write-Host "GAGAL: $($_.Exception.Message)" -ForegroundColor Red
  $exitCode = 1
}
exit $exitCode
