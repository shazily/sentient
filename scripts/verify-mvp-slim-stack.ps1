# Touchless checks: slim API + optional async (Redis/worker). Exits non-zero on failure.
param(
  [string] $ApiBase = "http://127.0.0.1:3066",
  [string] $WebBase = "http://127.0.0.1:5174",
  [switch] $SkipDockerUp,
  # After 202 poll: wait for worker -> n8n (proven via worker logs and/or new Signal row).
  [switch] $FullChain,
  # GET slim static web (nginx on 5174 by default).
  [switch] $CheckWeb
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

if (-not $SkipDockerUp) {
  Write-Host "== docker compose (async profile) up -d =="
  docker compose --profile async up -d --build
  if ($LASTEXITCODE -ne 0) { throw "docker compose up failed" }
  Start-Sleep -Seconds 4
} elseif ($ApiBase -match "127\.0\.0\.1|localhost") {
  # Caller may have just recreated containers (e.g. touchless); give FastAPI a moment to bind.
  Start-Sleep -Seconds 6
}

function Wait-ApiHealth([string]$base, [int]$maxWaitSec = 45) {
  $deadline = (Get-Date).AddSeconds($maxWaitSec)
  $lastErr = $null
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-RestMethod -Uri "$base/api/health" -Method Get -TimeoutSec 10
      if ($r.status -eq "ok") { return $r }
    } catch {
      $lastErr = $_
    }
    Start-Sleep -Seconds 2
  }
  if ($lastErr) { throw "Health check failed after ${maxWaitSec}s: $lastErr" }
  throw "Health check failed after ${maxWaitSec}s (no response)"
}

function Get-DotEnvValue([string]$key) {
  $envPath = Join-Path $Root ".env"
  if (-not (Test-Path $envPath)) { return "" }
  $m = Select-String -Path $envPath -Pattern ("(?m)^" + [regex]::Escape($key) + "=(.*)$") | Select-Object -First 1
  if (-not $m) { return "" }
  return $m.Matches[0].Groups[1].Value.Trim()
}

$adminTok = Get-DotEnvValue "ADMIN_TOKEN"
$headers = @{}
if ($adminTok) { $headers["X-Admin-Token"] = $adminTok }

Write-Host "== GET /api/health (retry until ready) =="
$h = Wait-ApiHealth -base $ApiBase
Write-Host "OK db=$($h.db)"

Write-Host "== GET /api/connectors =="
$raw = Invoke-RestMethod -Uri "$ApiBase/api/connectors" -Method Get -TimeoutSec 30
$conns = @($raw | ForEach-Object { $_ })
$n = ($conns | Measure-Object).Count
if ($n -lt 1) {
  throw "No connectors returned (need at least one RSS connector for poll smoke)"
}
$first = $conns[0]
$cid = [string]$first.id
Write-Host ('OK {0} connector(s); poll connector_id={1}' -f $n, $cid)

Write-Host "== POST /api/connectors/{id}/poll =="
try {
  $poll = Invoke-WebRequest -Uri "$ApiBase/api/connectors/$cid/poll" -Method Post -Headers $headers -UseBasicParsing -TimeoutSec 60
} catch {
  $resp = $_.Exception.Response
  if ($resp) {
    $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
    $body = $reader.ReadToEnd()
    throw "Poll failed: $($resp.StatusCode) $body"
  }
  throw $_
}

if ($poll.StatusCode -eq 202) {
  Write-Host "OK poll queued (async) status=$($poll.StatusCode)"
} elseif ($poll.StatusCode -eq 200) {
  Write-Host "OK poll synchronous status=$($poll.StatusCode)"
} else {
  throw "Unexpected poll status: $($poll.StatusCode)"
}

if ($FullChain) {
  if ($poll.StatusCode -ne 202) {
    Write-Host "WARN -FullChain: poll was not 202 (async worker path not used); skipping chain wait."
  } else {
    Write-Host "== Full chain: worker -> n8n (logs + optional new Signal) =="
    $esc = [regex]::Escape($cid)
    $sigBefore = @{}
    try {
      $sigRaw = Invoke-RestMethod -Uri "$ApiBase/api/signals?connector_id=$cid&limit=500" -Method Get -TimeoutSec 30
      foreach ($s in @($sigRaw | ForEach-Object { $_ })) {
        if ($s.id) { $sigBefore[$s.id] = $true }
      }
    } catch { }

    $deadline = (Get-Date).AddSeconds(120)
    $seenWorkerOk = $false
    $seenNewSignal = $false
    $rqDone = "Successfully completed workers\.ingest\.run_poll\('" + $esc + "'\)"
    $rqFail = "Failed workers\.ingest\.run_poll\('" + $esc + "'\)"
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Seconds 4
      $log = docker compose --profile async logs worker --since 3m --tail 400 2>&1 | Out-String
      if ($log -match ("n8n trigger failed for " + $esc)) {
        Write-Host $log
        throw "Full chain: n8n webhook failed (often HTTP 404 if workflow is inactive). Open n8n, activate 'SENTIENT MVP - RSS ingest (auto)', or run scripts\touchless-provision-mvp-n8n.ps1"
      }
      if ($log -match $rqFail) {
        Write-Host $log
        throw "Full chain: RQ worker reported failed run_poll for connector $cid"
      }
      if ($log -match $rqDone) {
        $seenWorkerOk = $true
      }
      try {
        $sigRaw2 = Invoke-RestMethod -Uri "$ApiBase/api/signals?connector_id=$cid&limit=500" -Method Get -TimeoutSec 30
        foreach ($s in @($sigRaw2 | ForEach-Object { $_ })) {
          if ($s.id -and -not $sigBefore.ContainsKey($s.id)) {
            $seenNewSignal = $true
            break
          }
        }
      } catch { }
      if ($seenWorkerOk) {
        if ($seenNewSignal) {
          Write-Host "OK full chain: new Signal row for connector $cid"
        } else {
          Write-Host "OK full chain: worker completed n8n trigger for $cid (no new Signal is OK if RSS items were duplicates or keyword-filtered)"
        }
        break
      }
    }
    if (-not $seenWorkerOk) {
      Write-Host (docker compose --profile async logs worker --since 5m --tail 120 2>&1 | Out-String)
      throw "Full chain: no RQ 'Successfully completed workers.ingest.run_poll' for $cid within 120s (check worker, n8n_main_instance on mvp_default, N8N_WEBHOOK_RSS)"
    }
  }
}

if ($CheckWeb) {
  Write-Host "== GET web (static UI) =="
  try {
    $w = Invoke-WebRequest -Uri $WebBase -Method Get -UseBasicParsing -TimeoutSec 20
    if ($w.StatusCode -lt 200 -or $w.StatusCode -ge 400) {
      throw "Web returned HTTP $($w.StatusCode)"
    }
    Write-Host "OK web $WebBase status=$($w.StatusCode)"
  } catch {
    throw "Web check failed ($WebBase). Start web: docker compose up -d web - $_"
  }
}

Write-Host ""
Write-Host "OK verify-mvp-slim-stack: API $ApiBase healthy, connectors present, poll accepted."
