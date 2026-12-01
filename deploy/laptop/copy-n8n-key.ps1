<#
.SYNOPSIS
Salin N8N_ENCRYPTION_KEY dari file config volume n8n laptop ke clipboard, tanpa menampilkannya,
untuk disimpan di password manager.

.DESCRIPTION
Volume dibaca read-only lewat container sekali pakai. Isi clipboard ditandai supaya tidak masuk
riwayat clipboard Windows (Win+V) dan tidak disinkronkan ke cloud. Setelah kamu menempel di
password manager, tekan Enter: clipboard dikosongkan.

.EXAMPLE
powershell -ExecutionPolicy Bypass -File deploy\laptop\copy-n8n-key.ps1
#>
[CmdletBinding()]
param(
  [string]$Volume = 'docker_n8n-data',
  [string]$TarImage = 'ubuntu:24.04',
  # Jangan menunggu Enter dan jangan mengosongkan clipboard (untuk tes).
  [switch]$NoWait
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2
. (Join-Path $PSScriptRoot 'common.ps1')

$exitCode = 0
try {
  $key = Read-N8nKey $Volume $TarImage
  Set-PrivateClipboard $key
  Write-Host "N8N_ENCRYPTION_KEY dari volume $Volume sudah di clipboard (tidak ditampilkan)."
  Write-Host 'Tempel di password manager, entri "PioBot N8N_ENCRYPTION_KEY".'
  if (-not $NoWait) {
    Read-Host 'Tekan Enter setelah tersimpan untuk mengosongkan clipboard' | Out-Null
    if ((Get-Clipboard -Raw) -ceq $key) { Set-Clipboard -Value ' '; [System.Windows.Forms.Clipboard]::Clear() }
    Write-Host 'Clipboard dikosongkan.'
  }
} catch {
  Write-Host "GAGAL: $($_.Exception.Message)" -ForegroundColor Red
  $exitCode = 1
} finally {
  $key = $null
}
exit $exitCode
