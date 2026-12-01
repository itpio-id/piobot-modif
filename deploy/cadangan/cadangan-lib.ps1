# Fungsi bersama nyalakan-cadangan.ps1 dan matikan-cadangan.ps1. Di-dot-source, bukan dijalankan langsung.
# Keputusan (server hidup?, backup mana, versi cocok?, isi .env cadangan) ada di fungsi kecil tanpa
# Docker/rclone/jaringan supaya bisa dites (test/cadangan.test.cjs).

. (Join-Path $PSScriptRoot '..\laptop\common.ps1')

# Nama project compose cadangan: menentukan nama volume (piobot-cadangan_n8n_data, ...) dan label container.
$CadanganProject = 'piobot-cadangan'
# Kalimat yang harus diketik persis untuk memaksa jalan walau server utama masih menjawab.
$CadanganConfirmPhrase = 'SERVER SUDAH SAYA MATIKAN'
# Kunci arsip backup -> nama volume di docker-compose.yml server. Caddy tidak dipulihkan
# (sertifikat pioassist tidak berguna di cadangan; TLS cadangan ada di Cloudflare).
$CadanganVolumes = [ordered]@{ 'n8n' = 'n8n_data'; '9router' = '9router_data'; 'hermes' = 'hermes_data' }
# Layanan yang harus jalan di cadangan.
$CadanganServices = @('caddy', 'piobot-web', 'n8n', '9router', 'hermes-agent', 'cloudflared')

# Status endpoint kesehatan: 'hidup' (HTTP 2xx), 'mati' (tidak terhubung, waktu habis, DNS gagal, HTTP
# selain 2xx, mis. 502 dari Cloudflare), atau 'tidak-pasti' (ada yang menjawab tapi TLS/protokol aneh).
function Get-HealthState([string]$Url, [int]$TimeoutSec = 10) {
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  } catch {}
  $code = 0
  try {
    $req = [Net.HttpWebRequest]::Create($Url)
    $req.Method = 'GET'
    $req.Timeout = $TimeoutSec * 1000
    $req.ReadWriteTimeout = $TimeoutSec * 1000
    $req.AllowAutoRedirect = $false
    $req.UserAgent = 'piobot-cadangan'
    $resp = $req.GetResponse()
    $code = [int]$resp.StatusCode
    $resp.Close()
  } catch {
    $ex = $_.Exception
    while ($ex -and -not ($ex -is [Net.WebException])) { $ex = $ex.InnerException }
    if (-not $ex) { return [pscustomobject]@{ State = 'mati'; Detail = $_.Exception.Message } }
    if ($ex.Response) {
      $code = [int]$ex.Response.StatusCode
      $ex.Response.Close()
    } else {
      $down = @('NameResolutionFailure', 'ConnectFailure', 'Timeout', 'ConnectionClosed', 'ReceiveFailure',
        'SendFailure', 'KeepAliveFailure', 'ProxyNameResolutionFailure', 'RequestCanceled')
      $state = if ($down -contains [string]$ex.Status) { 'mati' } else { 'tidak-pasti' }
      return [pscustomobject]@{ State = $state; Detail = "$($ex.Status): $($ex.Message)" }
    }
  }
  $state = if ($code -ge 200 -and $code -lt 300) { 'hidup' } else { 'mati' }
  return [pscustomobject]@{ State = $state; Detail = "HTTP $code" }
}

# Boleh jalan? 'jalan' bila server mati; bila server hidup/tidak pasti hanya dengan -Paksa DAN kalimat
# konfirmasi yang diketik persis ('jalan-dipaksa'). Selain itu 'tolak' atau 'tolak-konfirmasi'.
function Get-PrimaryDecision([string]$State, [bool]$Force, [string]$Typed) {
  if ($State -eq 'mati') { return 'jalan' }
  if (-not $Force) { return 'tolak' }
  if ($Typed -and $Typed.Trim() -ceq $CadanganConfirmPhrase) { return 'jalan-dipaksa' }
  return 'tolak-konfirmasi'
}

# Baris KEY=VALUE (manifest.txt, app-version.txt, .env) -> hashtable. Kunci pertama yang menang,
# sama dengan manifest_get di restore.sh. Tanda kutip pembungkus dibuang. Tidak pernah dieksekusi.
function Read-KeyValue([string[]]$Lines) {
  $map = [ordered]@{}
  foreach ($line in $Lines) {
    if ($null -eq $line) { continue }
    if ($line.TrimEnd("`r") -notmatch '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)=(.*)$') { continue }
    $key = $Matches[1]; $value = $Matches[2]
    if ($value -match '^"(.*)"$' -or $value -match "^'(.*)'$") { $value = $Matches[1] }
    if (-not $map.Contains($key)) { $map[$key] = $value }
  }
  return $map
}

# Backup lengkap terbaru dari daftar `rclone lsjson -R --files-only`. Hanya arsip lengkap (bukan dump
# harian piobot-db) di terbaru/ atau arsip/<tahun>-H1|H2/, tidak kosong.
function Select-LatestBackup($Entries) {
  $candidates = @()
  foreach ($e in @($Entries)) {
    if ($null -eq $e) { continue }
    $p = [string]$e.Path
    if ($e.PSObject.Properties['IsDir'] -and $e.IsDir) { continue }
    if ([int64]$e.Size -le 0) { continue }
    $isLatest = $p -ceq 'terbaru/piobot-full.tar.gz.gpg'
    if (-not $isLatest -and $p -cnotmatch '^arsip/\d{4}-H[12]/piobot-full-\d{4}-\d{2}-\d{2}\.tar\.gz\.gpg$') { continue }
    $time = if ($e.ModTime -is [datetime]) { [datetimeoffset]$e.ModTime }
            else { [datetimeoffset]::Parse([string]$e.ModTime, [Globalization.CultureInfo]::InvariantCulture) }
    $candidates += [pscustomobject]@{ Path = $p; Size = [int64]$e.Size; ModTime = $time; Latest = $isLatest }
  }
  if (-not $candidates) { return $null }
  $newest = @($candidates | Sort-Object -Property @{ Expression = { $_.ModTime.UtcTicks }; Descending = $true })[0]
  # backup.sh mengunggah terbaru/ lalu (sekali per semester) salinan arsip yang sama beberapa detik kemudian.
  # terbaru/ tetap dipilih kecuali ada arsip yang jelas lebih baru (> 6 jam), mis. terbaru/ terhapus lalu diganti lama.
  $latest = @($candidates | Where-Object { $_.Latest })
  if ($latest.Count -and ($newest.ModTime - $latest[0].ModTime).TotalHours -lt 6) { return $latest[0] }
  return $newest
}

# Gabung remote rclone dan path: 'gdrive:PioBot-Backup' + 'terbaru/x' -> 'gdrive:PioBot-Backup/terbaru/x'.
function Join-RemotePath([string]$Remote, [string]$Path) {
  if ($Remote.EndsWith(':') -or $Remote.EndsWith('/')) { return "$Remote$Path" }
  return "$Remote/$Path"
}

# Baris `docker ps --format '{{json .}}'` -> objek Service, Image, State, Id, Project.
function ConvertFrom-DockerPs([string[]]$Lines) {
  $list = @()
  foreach ($line in $Lines) {
    if (-not $line -or -not $line.Trim()) { continue }
    $c = $line | ConvertFrom-Json
    $labels = [string]$c.Labels
    $svc = if ($labels -match '(?:^|,)com\.docker\.compose\.service=([^,]*)') { $Matches[1] } else { '' }
    $proj = if ($labels -match '(?:^|,)com\.docker\.compose\.project=([^,]*)') { $Matches[1] } else { '' }
    $list += [pscustomobject]@{ Id = [string]$c.ID; Service = $svc; Project = $proj; Image = [string]$c.Image; State = [string]$c.State }
  }
  return $list
}

# Hermes lain yang masih jalan di PC ini (mis. stack docker/ lama): token Telegram akan bentrok.
function Find-ForeignHermes($Containers, [string]$Project) {
  return @(@($Containers) | Where-Object {
    $_ -and $_.Project -ne $Project -and ($_.Image -like 'nousresearch/hermes-agent*' -or $_.Service -eq 'hermes-agent')
  })
}

# Bandingkan versi yang jalan dengan app-version.txt backup. Hasil: daftar masalah (kosong = cocok).
#  - commit worktree aplikasi harus sama dengan commit tercatat
#  - image tiap layanan yang tercatat (image.<layanan>=...) harus sama, kecuali piobot-web (dibangun
#    ulang dari commit yang sama, tag lokal berbeda) dan cloudflared (tidak ada di server)
#  - semua layanan cadangan harus jalan
function Compare-AppVersion($Recorded, [string]$ActualCommit, $Running) {
  $problems = @()
  $commit = [string]$Recorded['commit']
  if (-not $commit -or $commit -eq 'unknown') { $problems += 'backup tidak mencatat commit aplikasi' }
  elseif ($ActualCommit -ne $commit) { $problems += "commit yang jalan $ActualCommit, tercatat di backup $commit" }
  $byService = @{}
  foreach ($c in @($Running)) { if ($c -and $c.State -eq 'running') { $byService[$c.Service] = $c } }
  foreach ($svc in $CadanganServices) {
    if (-not $byService.ContainsKey($svc)) { $problems += "layanan $svc tidak jalan" }
  }
  foreach ($key in @($Recorded.Keys)) {
    if ($key -notmatch '^image\.([^.]+)$') { continue }
    $svc = $Matches[1]
    if ($svc -eq 'piobot-web' -or $svc -eq 'cloudflared' -or -not $byService.ContainsKey($svc)) { continue }
    $want = [string]$Recorded[$key]; $have = $byService[$svc].Image
    if ($have -ne $want) { $problems += "image $svc yang jalan $have, tercatat di backup $want" }
  }
  return $problems
}

# .env server hasil restore -> .env stack cadangan:
#  - asal publik server (dari APP_URL-nya, mis. https://pioassist.itpio.id) diganti asal cadangan di semua nilai
#    (redirect Google/ClickUp ikut pindah ke host cadangan)
#  - APP_URL, PUBLIC_HOST, TEST_HOST ditetapkan untuk cadangan
#  - rahasia backup/dump dan URL healthchecks dibuang: tidak dipakai stack, cadangan tidak membuat backup
function ConvertTo-StandbyEnv([string[]]$Lines, [string]$StandbyUrl) {
  $standby = [Uri]$StandbyUrl
  $standbyOrigin = $standby.GetLeftPart([UriPartial]::Authority)
  $server = Read-KeyValue $Lines
  $primaryOrigin = $null
  if ($server.Contains('APP_URL') -and $server['APP_URL']) {
    try { $primaryOrigin = ([Uri]$server['APP_URL']).GetLeftPart([UriPartial]::Authority) } catch {}
  }
  $fixed = @('APP_URL', 'PUBLIC_HOST', 'TEST_HOST')
  $out = @('# Dibuat nyalakan-cadangan.ps1 dari .env server di backup. Jangan disunting; dibuat ulang tiap nyala.')
  foreach ($raw in $Lines) {
    $line = ([string]$raw).TrimEnd("`r")
    if ($line -match '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=') {
      $key = $Matches[1]
      if ($fixed -contains $key) { continue }
      if ($key -like 'BACKUP_*' -or $key -like 'HEALTHCHECK_*' -or $key -eq 'SUPABASE_DB_URL') { continue }
      if ($primaryOrigin) { $line = $line.Replace($primaryOrigin, $standbyOrigin) }
      $out += $line
    } elseif ($line -match '^\s*(#|$)') { continue }
  }
  $out += "APP_URL=$standbyOrigin"
  $out += "PUBLIC_HOST=$($standby.Host)"
  $out += 'TEST_HOST='
  return $out
}

# Path anak ada di dalam folder induk? (file rahasia tidak boleh di dalam repo publik)
function Test-PathInside([string]$Child, [string]$Parent) {
  $c = [IO.Path]::GetFullPath($Child).TrimEnd('\') + '\'
  $p = [IO.Path]::GetFullPath($Parent).TrimEnd('\') + '\'
  return $c.StartsWith($p, [StringComparison]::OrdinalIgnoreCase)
}

# Rahasia: env proses -> file env di luar repo -> ketik tersembunyi. Tidak pernah ditampilkan.
function Get-CadanganSecret([string]$Name, [string]$EnvFile, [string]$Label) {
  $fromEnv = [Environment]::GetEnvironmentVariable($Name)
  if ($fromEnv) { Write-Step "$Label diambil dari env $Name"; return $fromEnv }
  if ($EnvFile) {
    $map = Read-KeyValue ([IO.File]::ReadAllLines($EnvFile))
    if ($map.Contains($Name) -and $map[$Name]) { Write-Step "$Label diambil dari file env"; return [string]$map[$Name] }
  }
  try {
    $secure = Read-Host -AsSecureString "$Label (tempel dari password manager, ketikan tidak tampil)"
  } catch {
    throw "$Label tidak bisa ditanyakan (terminal non-interaktif). Pakai -EnvFile <file di luar repo> berisi $Name=..."
  }
  $plain = ConvertFrom-SecureStringPlain $secure
  if (-not $plain) { throw "$Label kosong" }
  return $plain
}
