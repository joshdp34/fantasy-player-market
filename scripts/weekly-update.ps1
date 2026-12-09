# Uploads the statistics for each league's week that just locked to the hosted
# site. "Weekly update.cmd" runs it. See docs/WEEKLY_UPDATE.md.
#
#   -League NFL|NCAAM  only that league (by default, every league with a locked week)
#   -DryRun            build and check the week's data, but upload nothing
#   -ForgetToken       delete the saved import token and stop
param([ValidateSet('NFL', 'NCAAM')][string]$League, [switch]$DryRun, [switch]$ForgetToken)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

$Site = 'https://fpm-production.joshua-patrick-d6b.workers.dev'
$TokenFile = Join-Path $env:LOCALAPPDATA 'FPM\import-token.xml'
$Leagues = [ordered]@{
  NFL   = @{ Name = 'NFL'; Script = 'import:nfl'; Prefix = 'nflverse:'; Source = 'nflverse' }
  NCAAM = @{ Name = "men's college basketball"; Script = 'import:ncaam'; Prefix = 'espn:'; Source = 'ESPN' }
}

function Stop-Update([string]$Message) {
  Write-Host ''
  Write-Host $Message -ForegroundColor Yellow
  exit 1
}

# A problem with one league's week. The other league still runs.
function Skip-League([string]$Message) { throw [System.OperationCanceledException]::new($Message) }

function Invoke-HostedQuery([string]$Sql) {
  # Wrangler can print a harmless assertion on exit, so success is judged by
  # the JSON it returns, not by stderr or the exit code.
  $ErrorActionPreference = 'Continue'
  # A command line through npx.cmd cannot carry line breaks.
  $oneLine = ($Sql -replace '\s+', ' ').Trim()
  $out = & npx.cmd wrangler d1 execute fpm-production --remote --env production --json --command $oneLine 2>$null
  $ErrorActionPreference = 'Stop'
  $text = ($out | Where-Object { $_ -is [string] }) -join "`n"
  try { $body = $text | ConvertFrom-Json } catch { $body = $null }
  if (-not $body -or -not $body[0].success) {
    Stop-Update 'Could not read the hosted database. Run "npx wrangler login" in this folder, then try again.'
  }
  return @($body[0].results)
}

# Runs npm, letting its progress messages on stderr through as plain text.
function Invoke-Npm([string[]]$NpmArgs) {
  $ErrorActionPreference = 'Continue'
  & npm.cmd run --silent @NpmArgs 2>&1 | ForEach-Object { Write-Host $_ }
  return $LASTEXITCODE -eq 0
}

function Read-Records([string]$Artifact) {
  foreach ($file in Get-ChildItem $Artifact -Filter 'chunk-*.json') {
    (Get-Content $file.FullName -Raw | ConvertFrom-Json).records
  }
}

# Builds one league's week and checks it. Returns the artifact folder.
function Build-Week($Sport, $Due, [int]$Season, [int]$Week) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmm'
  $artifact = if ($Sport.Script -eq 'import:nfl') { "artifacts/week-$Week-$stamp" } else { 'artifacts/hoopr-{0}-{1:d2}-{2}' -f $Season, $Week, $stamp }
  Write-Host ''
  Write-Host "Downloading week $Week $($Sport.Name) statistics. This takes a few minutes..."
  if (-not (Invoke-Npm @($Sport.Script, '--', '--season', $Season, '--week', $Week, '--out', $artifact))) {
    Skip-League 'The data download failed. Check the messages above, then try again.'
  }
  $preview = Get-Content "$artifact/preview.json" -Raw | ConvertFrom-Json

  $imported = @{}
  $games = @{}
  foreach ($record in (Read-Records $artifact)) {
    $imported[[string]$record.player.id] = $true
    if ($Sport.Script -eq 'import:nfl') {
      if ($record.game) { $games[[string]$record.game.id] = @{ status = $record.game.status; counts = $true } }
      continue
    }
    foreach ($row in $record.games) {
      $id = [string]$row.game.id
      if (-not $games.ContainsKey($id)) { $games[$id] = @{ status = $row.game.status; counts = $false } }
      # A tournament game never counts. A postponed or canceled game, or one
      # the season ended without, is recorded as not played (D33 items 3 and 10).
      if ($row.game.kind -eq 'REGULAR' -and $row.participation -ne 'GAME_NOT_PLAYED') { $games[$id].counts = $true }
    }
  }

  if ($Sport.Script -eq 'import:nfl') {
    if ($preview.unresolvedPlayers -gt 0) {
      Skip-League ("$($preview.unresolvedPlayers) players are not settled yet, usually because nflverse " +
        'has not published every game. Nothing was uploaded. Try again later today or tomorrow.')
    }
  } elseif (@($preview.unresolved).Count) {
    $first = @($preview.unresolved)[0]
    Skip-League ("$(@($preview.unresolved).Count) player games are not settled yet, for example $($first.name) " +
      "in game $($first.gameId) ($($first.detail)). Nothing was uploaded. Try again later.")
  }
  $notFinal = @($games.Values | Where-Object { $_.counts -and $_.status -ne 'FINAL' })
  if ($notFinal.Count) {
    Skip-League "$($notFinal.Count) games are not final yet. Nothing was uploaded. Try again later."
  }

  $ids = ($Due | ForEach-Object { "'" + ($_.id -replace "'", "''") + "'" }) -join ','
  $pool = Invoke-HostedQuery "SELECT DISTINCT player_id FROM competition_players WHERE competition_id IN ($ids)"
  $missing = @($pool | Where-Object { -not $imported.ContainsKey($_.player_id.Substring($Sport.Prefix.Length)) })
  if ($missing.Count) {
    $example = $missing[0].player_id
    $why = @($preview.review | Where-Object { $Sport.Prefix + $_.playerId -eq $example } | Select-Object -First 1)
    $detail = if ($why.Count) { " ($($why[0].name): $($why[0].issue))" } else { '' }
    Skip-League "$($missing.Count) market players are missing from the data, for example $example$detail. Nothing was uploaded."
  }
  $final = @($games.Values | Where-Object { $_.status -eq 'FINAL' }).Count
  Write-Host "Checked: $final final games, no unsettled players, all $($pool.Count) market players covered." -ForegroundColor Green
  return $artifact
}

if ($ForgetToken) {
  if (Test-Path $TokenFile) { Remove-Item $TokenFile -Confirm:$false }
  Write-Host 'The saved import token was deleted.'
  exit 0
}

# 1. Which weeks to import: each active competition whose current week has
#    passed its cutoff and is not settled yet.
Write-Host 'Checking the hosted market...'
$now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$competitions = @(Invoke-HostedQuery @"
SELECT c.id, c.name, c.league, p.season, p.week, p.status, p.closes_at
FROM competitions c JOIN market_periods p ON p.competition_id=c.id AND p.id=c.current_period_id
WHERE c.status='ACTIVE' ORDER BY c.league, c.id
"@ | Where-Object { -not $League -or $_.league -eq $League })
$due = @($competitions | Where-Object {
    $_.status -in @('LOCKED', 'SETTLING') -or ($_.status -eq 'OPEN' -and $_.closes_at -le $now)
  })
if (-not $due.Count) {
  foreach ($c in $competitions) {
    Write-Host "  $($c.name): week $($c.week) is $($c.status.ToLower())."
  }
  Stop-Update 'No week is waiting for statistics. Run this again after the next week locks.'
}

# 2. Build each league's week and check it.
$ready = @()
$skipped = 0
foreach ($key in $Leagues.Keys) {
  $leagueDue = @($due | Where-Object { $_.league -eq $key })
  if (-not $leagueDue.Count) { continue }
  $sport = $Leagues[$key]
  Write-Host ''
  $weeks = @($leagueDue | Select-Object season, week -Unique)
  if ($weeks.Count -gt 1) {
    Write-Host "Active $($sport.Name) competitions are waiting on different weeks. Import them by hand; see docs\IMPORTING.md." -ForegroundColor Yellow
    $skipped++
    continue
  }
  $season = [int]$weeks[0].season
  $week = [int]$weeks[0].week
  Write-Host "Week $week of the $($sport.Name) $season season has locked." -ForegroundColor Cyan
  try {
    $artifact = Build-Week $sport $leagueDue $season $week
    $ready += [pscustomobject]@{ Key = $key; Sport = $sport; Week = $week; Artifact = $artifact; Due = $leagueDue }
  } catch [System.OperationCanceledException] {
    Write-Host $_.Exception.Message -ForegroundColor Yellow
    $skipped++
  }
}
if (-not $ready.Count) { Stop-Update 'Nothing was uploaded.' }

if ($DryRun) {
  Write-Host ''
  foreach ($r in $ready) { Write-Host "Dry run: nothing was uploaded. The $($r.Sport.Name) data is in $($r.Artifact)." }
  exit [int]($skipped -gt 0)
}

# 3. Upload with the import token, saved for this Windows account only.
if (Test-Path $TokenFile) {
  $secure = Import-Clixml $TokenFile
} else {
  Write-Host ''
  $secure = Read-Host -AsSecureString 'Paste your IMPORT_TOKEN (it stays hidden), then press Enter'
  $save = Read-Host 'Save it on this computer for next time? It is encrypted for your Windows account. (Y/N)'
  if ($save -match '^[Yy]') {
    New-Item -ItemType Directory -Force (Split-Path $TokenFile) | Out-Null
    $secure | Export-Clixml $TokenFile
    Write-Host 'Saved. Run "Weekly update.cmd -ForgetToken" to delete it.'
  }
}
$env:FPM_IMPORT_URL = $Site
$env:FPM_IMPORT_TOKEN = [System.Net.NetworkCredential]::new('', $secure).Password
$uploaded = @()
try {
  foreach ($r in $ready) {
    Write-Host ''
    Write-Host "Uploading $($r.Sport.Name) week $($r.Week)..."
    if (Invoke-Npm @($r.Sport.Script, '--', '--artifact', $r.Artifact, '--upload')) {
      $uploaded += $r
    } else {
      Write-Host ('The upload failed. If it says the token was rejected, run "Weekly update.cmd -ForgetToken" ' +
        'and try again with the right token. Otherwise run this again; it continues the same import.') -ForegroundColor Yellow
      $skipped++
    }
  }
} finally {
  Remove-Item Env:FPM_IMPORT_TOKEN -ErrorAction SilentlyContinue
}

# 4-6. What is left for you on the site.
foreach ($r in $uploaded) {
  $week = $r.Week
  Write-Host ''
  Write-Host "$($r.Sport.Name) week $week statistics are uploaded." -ForegroundColor Green
  Write-Host 'Still to do on the site:' -ForegroundColor Cyan
  foreach ($c in $r.Due) {
    Write-Host "  Market administration for $($c.name): $Site/admin/$($c.id)/market"
  }
  $opens = if ($r.Key -eq 'NFL') { "Publishing is final and opens`n     from Tuesday, Chicago time. Week $($week + 1) then opens." } else { "Publishing is final. Week $($week + 1)`n     opens at once and queued orders fill." }
  Write-Host @"
  4. Under Weekly settlement, prepare the week $week preview. Check that no price
     moves more than 15%, the top ten standings look right, and no player's
     price looks wrong.
  5. Publish: enter a reason and confirm twice. $opens
"@
  if ($r.Key -eq 'NFL') {
    Write-Host @"
  6. Optional: double-click "Simulated trades.cmd" so the simulated users
     rebalance for week $($week + 1).
"@
  }
}
if ($skipped) { exit 1 }
