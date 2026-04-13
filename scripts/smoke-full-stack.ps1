<#
.SYNOPSIS
  Bring up docker-compose.full.yml with a temp env file and run minimal HTTP checks.

.NOTES
  - Requires Docker, SECRET_KEY, ENCRYPTION_KEY, INGEST_WEBHOOK_SECRET in the generated env file.
  - Default Qdrant host port is 6339 (avoids common 6334 conflicts); set MVP_QDRANT_PUBLISH_PORT to override.
  - Poll returns 202; worker POSTs to N8N_WEBHOOK_RSS (set to your existing n8n, or use compose --profile bundled-n8n + import script).
#>
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$fernet = python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
$envPath = Join-Path $env:TEMP "mvp-full-smoke-$(Get-Random).env"
$qdrantPort = if ($env:MVP_QDRANT_PUBLISH_PORT) { $env:MVP_QDRANT_PUBLISH_PORT } else { "6339" }
$envBody = @"
SECRET_KEY=smoke-full-stack-secret-key-min-32-chars-ok
ENCRYPTION_KEY=$fernet
POSTGRES_PASSWORD=sentient_dev
INGEST_WEBHOOK_SECRET=smoke-ingest-webhook-secret-key-2026
ADMIN_TOKEN=
N8N_USER=admin
N8N_PASSWORD=changeme
MVP_QDRANT_PUBLISH_PORT=$qdrantPort
"@
[System.IO.File]::WriteAllText($envPath, $envBody, [System.Text.UTF8Encoding]::new($false))

Write-Host "Using env file: $envPath (Qdrant host port $qdrantPort)"
docker compose -f docker-compose.full.yml --env-file $envPath up -d --build
Start-Sleep -Seconds 8

$base = "http://127.0.0.1:3080"
$h = Invoke-RestMethod -Uri "$base/api/health" -Method Get
if ($h.status -ne "ok") { throw "Health check failed: $($h | ConvertTo-Json)" }
Write-Host "OK health"

$connBody = @{
  name             = "Smoke RSS"
  connector_type   = "rss"
  endpoint         = "https://feeds.bbci.co.uk/news/rss.xml"
  auth_type        = "none"
  poll_interval_minutes = 60
  scraper_config   = @{}
  output_mapping   = @{}
  enabled          = $true
} | ConvertTo-Json
$conn = Invoke-RestMethod -Uri "$base/api/connectors" -Method Post -Body $connBody -ContentType "application/json; charset=utf-8"
$cid = $conn.id
Write-Host "OK connector $cid"

$ingestSecret = (Get-Content $envPath | Where-Object { $_ -match '^INGEST_WEBHOOK_SECRET=' }) -replace '^INGEST_WEBHOOK_SECRET=',''
$wh = @{
  connector_id = $cid
  title        = "Smoke webhook item"
  body         = "Climate policy discussion for ingest smoke."
  url          = "https://example.com/smoke-webhook-$([guid]::NewGuid().ToString('N').Substring(0,8))"
  author       = "smoke"
} | ConvertTo-Json
$ing = Invoke-RestMethod -Uri "$base/api/webhooks/ingest-complete" -Method Post -Body $wh -ContentType "application/json; charset=utf-8" -Headers @{ "X-Ingest-Secret" = $ingestSecret }
if ($ing.status -ne "ok") { throw "Webhook failed: $($ing | ConvertTo-Json)" }
Write-Host "OK webhook signal_id=$($ing.signal_id)"

$sigs = Invoke-RestMethod -Uri "$base/api/signals" -Method Get
if (-not ($sigs | Where-Object { $_.id -eq $ing.signal_id })) { throw "Signal not listed" }
Write-Host "OK signals list contains new row"

$poll = Invoke-WebRequest -Uri "$base/api/connectors/$cid/poll" -Method Post -UseBasicParsing
if ($poll.StatusCode -ne 202) { throw "Expected 202 from poll, got $($poll.StatusCode)" }
Write-Host "OK poll queued (202) job_id=$($poll.Content | ConvertFrom-Json | Select-Object -ExpandProperty job_id)"
Write-Host "WARN Until n8n RSS workflow is active, worker may log 404 for n8n webhook - see n8n_workflows/README.md"
