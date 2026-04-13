# Touchless: attach n8n to MVP network, provision ingest secret + webhooks in .env,
# import or update RSS workflow in existing n8n_main_instance (same id = idempotent), publish, compose async profile.
param(
  [switch] $ForceRecreateApi,
  # n8n 2.x often leaves production webhooks unregistered until the process reloads; skip only if you toggle activation in UI.
  [switch] $NoN8nRestart
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$N8nContainer = "n8n_main_instance"
$MvpNetwork = "mvp_default"

Write-Host "== 1) Ensure n8n is on MVP Docker network (safe to re-run) =="
$prevEap = $ErrorActionPreference
$ErrorActionPreference = "SilentlyContinue"
docker network connect $MvpNetwork $N8nContainer 2>&1 | Out-Null
$ErrorActionPreference = $prevEap
if ($LASTEXITCODE -ne 0) { Write-Host "(already connected or benign)" }

Write-Host "== 2) Generate INGEST_WEBHOOK_SECRET if missing =="
$envPath = Join-Path $Root ".env"
$raw = Get-Content $envPath -Raw
if ($raw -notmatch '(?m)^INGEST_WEBHOOK_SECRET=') {
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $bytes = New-Object byte[] 32
  $rng.GetBytes($bytes)
  $ingest = [Convert]::ToBase64String($bytes)
  Add-Content -Path $envPath -Value "`nINGEST_WEBHOOK_SECRET=$ingest`nN8N_WEBHOOK_RSS=http://${N8nContainer}:5678/webhook/sentient-mvp-rss-ingest`nREDIS_URL=redis://redis:6379/0`n"
  Write-Host "Appended INGEST_WEBHOOK_SECRET, N8N_WEBHOOK_RSS, REDIS_URL to .env"
} else {
  Write-Host ".env already has INGEST_WEBHOOK_SECRET - reusing"
}

$m = Select-String -Path $envPath -Pattern '^INGEST_WEBHOOK_SECRET=(.+)$' | Select-Object -First 1
if (-not $m) { throw "INGEST_WEBHOOK_SECRET still missing in .env" }
$ingestSecret = $m.Matches[0].Groups[1].Value.Trim()

Write-Host "== 3) Render workflow JSON (idempotent: reuse id if workflow already exists) =="
$existingWfId = $null
$envWf = Select-String -Path $envPath -Pattern '^N8N_MVP_RSS_WORKFLOW_ID=(.+)$' | Select-Object -First 1
if ($envWf) {
  $existingWfId = $envWf.Matches[0].Groups[1].Value.Trim()
  Write-Host "Using N8N_MVP_RSS_WORKFLOW_ID from .env: $existingWfId"
} else {
  $listOut = docker exec -u node $N8nContainer n8n list:workflow 2>$null
  $wfLine = $listOut | Select-String -Pattern 'SENTIENT MVP - RSS ingest \(auto\)'
  if ($wfLine) {
    $existingWfId = ($wfLine.ToString() -split '\|')[0].Trim()
    Write-Host "Found existing auto RSS workflow id: $existingWfId"
  }
}

$tmp = Join-Path $env:TEMP "sentient-mvp-rss-import.json"
$pyArgs = @(
  (Join-Path $Root "scripts\render_mvp_rss_n8n_workflow.py"),
  $ingestSecret,
  "--mcp"
)
if ($existingWfId) {
  $pyArgs += @("--workflow-id", $existingWfId)
}
$json = & python @pyArgs
[System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))

Write-Host "== 4) Import into $N8nContainer =="
docker cp $tmp "${N8nContainer}:/tmp/sentient-mvp-rss-import.json"
docker exec -u node $N8nContainer n8n import:workflow --input=/tmp/sentient-mvp-rss-import.json

Write-Host "== 5) Publish workflow (activate production webhook) =="
$line = docker exec -u node $N8nContainer n8n list:workflow 2>$null | Select-String -Pattern 'SENTIENT MVP - RSS ingest \(auto\)'
if (-not $line) { throw "Imported workflow not found in list:workflow output" }
$id = ($line.ToString() -split '\|')[0].Trim()
Write-Host "Workflow id: $id"
docker exec -u node $N8nContainer n8n publish:workflow --id=$id
docker exec -u node $N8nContainer n8n update:workflow --id=$id --active=true 2>$null | Out-Null

$raw = Get-Content $envPath -Raw
if ($raw -notmatch '(?m)^N8N_MVP_RSS_WORKFLOW_ID=') {
  Add-Content -Path $envPath -Value "N8N_MVP_RSS_WORKFLOW_ID=$id`n"
  Write-Host "Appended N8N_MVP_RSS_WORKFLOW_ID to .env for stable re-imports"
}

if (-not $NoN8nRestart) {
  Write-Host "== 5b) Production webhook probe (restart n8n once if still unregistered) =="
  $probeJson = '{"id":"00000000-0000-4000-8000-000000000001","endpoint":"https://feeds.bbci.co.uk/news/rss.xml"}'
  $probeFile = Join-Path $env:TEMP "mvp-n8n-webhook-probe.json"
  [System.IO.File]::WriteAllText($probeFile, $probeJson, [System.Text.UTF8Encoding]::new($false))
  function Get-WebhookStatusCode {
    $args = @("-sS", "-o", "NUL", "-w", "%{http_code}", "-X", "POST", "http://127.0.0.1:5678/webhook/sentient-mvp-rss-ingest", "-H", "Content-Type: application/json", "--data-binary", "@$probeFile", "--max-time", "15")
    $c = & curl.exe @args 2>$null
    return [int]($c.Trim())
  }
  Start-Sleep -Seconds 2
  $sc = Get-WebhookStatusCode
  Write-Host "Webhook HTTP status (probe): $sc"
  if ($sc -eq 404) {
    Write-Host "Restarting $N8nContainer once so n8n registers production webhook listeners..."
    docker restart $N8nContainer | Out-Null
    Start-Sleep -Seconds 22
    $sc2 = Get-WebhookStatusCode
    Write-Host "Webhook HTTP status after restart (probe): $sc2"
    if ($sc2 -eq 404) {
      throw "Production webhook still 404 after n8n restart. Activate workflow $id in n8n UI or check path sentient-mvp-rss-ingest."
    }
  }
} else {
  Write-Host "== 5b) Skipped (-NoN8nRestart): if poll -> n8n returns 404, activate the workflow in n8n UI once."
}

Write-Host "== 6) MVP stack: async profile (redis host 6381 + worker) + api =="
$upArgs = @("compose", "--profile", "async", "up", "-d", "--build", "api", "redis", "worker")
if ($ForceRecreateApi) {
  $upArgs += "--force-recreate"
}
docker @upArgs
if ($LASTEXITCODE -ne 0) { throw "docker compose up failed" }

Write-Host "== 7) Verify API + async poll =="
& (Join-Path $Root "scripts\verify-mvp-slim-stack.ps1") -ApiBase "http://127.0.0.1:3066" -SkipDockerUp -FullChain

Write-Host ""
Write-Host "OK Touchless provision done."
Write-Host "  - n8n webhook: POST http://localhost:5678/webhook/sentient-mvp-rss-ingest"
Write-Host "  - MVP API: http://localhost:3066 (poll returns 202 when REDIS_URL set)"
Write-Host "WARN n8n_main_instance was attached to network $MvpNetwork (docker network disconnect $MvpNetwork $N8nContainer) to undo."
Write-Host "Tip: use -NoN8nRestart to skip step 5b (only if you will activate the workflow in n8n UI yourself)."
