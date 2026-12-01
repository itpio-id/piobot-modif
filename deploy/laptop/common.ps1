# Fungsi bersama script laptop. Di-dot-source, bukan dijalankan langsung.

function Write-Step([string]$message) {
  Write-Host ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $message)
}

# Program asli (docker, git) tanpa membuat stderr-nya jadi error PowerShell 5.1.
function Invoke-Native([string]$exe, [string[]]$argv) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { $out = & $exe @argv 2>&1 } finally { $ErrorActionPreference = $prev }
  $code = $LASTEXITCODE
  [pscustomobject]@{
    Code = $code
    Out  = (@($out | Where-Object { $_ -isnot [Management.Automation.ErrorRecord] }) -join "`n")
    Err  = (@($out | Where-Object { $_ -is [Management.Automation.ErrorRecord] }) -join "`n")
  }
}

function ConvertFrom-SecureStringPlain([Security.SecureString]$secure) {
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

# bash milik Git for Windows. bash.exe di System32 adalah WSL, tidak dipakai.
function Find-GitBash([string]$preferred) {
  $candidates = @()
  if ($preferred) { $candidates += $preferred }
  if ($env:PIOBOT_BASH) { $candidates += $env:PIOBOT_BASH }
  $candidates += (Join-Path $env:ProgramFiles 'Git\bin\bash.exe')
  $git = Get-Command git -ErrorAction SilentlyContinue
  if ($git) { $candidates += (Join-Path (Split-Path -Parent (Split-Path -Parent $git.Source)) 'bin\bash.exe') }
  foreach ($c in $candidates) { if ($c -and (Test-Path -LiteralPath $c)) { return $c } }
  throw 'bash Git for Windows tidak ditemukan. Pasang Git for Windows atau isi -BashPath.'
}

# N8N_ENCRYPTION_KEY yang dibuat n8n sendiri di file config volume n8n (W10). Dibaca read-only
# lewat container sekali pakai; tidak pernah dibuat baru.
function Read-N8nKey([string]$volume, [string]$image) {
  $r = Invoke-Native 'docker' @('run', '--rm', '-v', "${volume}:/src:ro", $image, 'cat', '/src/config')
  if ($r.Code -ne 0) { throw "file config tidak ada di volume $volume. Dibatalkan: kunci n8n tidak dibuat baru (W10)." }
  try { $key = ($r.Out | ConvertFrom-Json).encryptionKey } catch { $key = $null }
  if (-not $key) { throw "file config di volume $volume tidak berisi encryptionKey" }
  return [string]$key
}

# File teks untuk dibaca script Linux: UTF-8 tanpa BOM, akhir baris LF.
function Write-LfFile([string]$path, [string[]]$lines) {
  [IO.File]::WriteAllText($path, (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding $false))
}

# Sama dengan semester_for_date di lib.sh: Januari-Juni = H1, Juli-Desember = H2.
function Get-Semester([datetime]$date) {
  if ($date.Month -le 6) { return "$($date.Year)-H1" }
  return "$($date.Year)-H2"
}

# Teks rahasia ke clipboard tanpa masuk riwayat clipboard Windows (Win+V) atau clipboard cloud.
function Set-PrivateClipboard([string]$text) {
  Add-Type -AssemblyName System.Windows.Forms
  $data = New-Object System.Windows.Forms.DataObject
  $data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $text)
  # Format standar Windows: DWORD 0 = jangan simpan di riwayat / jangan unggah ke cloud clipboard.
  foreach ($format in 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard') {
    $data.SetData($format, (New-Object IO.MemoryStream (, [byte[]](0, 0, 0, 0))))
  }
  [System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
}
