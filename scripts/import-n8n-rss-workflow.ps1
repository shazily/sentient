<#
.SYNOPSIS
  Import `n8n_workflows/rss-ingest.json` into the n8n container and activate it (full stack).

.PARAMETER EnvFile
  Path passed to `docker compose --env-file` (must define INGEST_WEBHOOK_SECRET like the API).

.NOTES
  Only for the **optional bundled** n8n service (`--profile bundled-n8n`). If you use an existing n8n instance, manage workflows there (UI/MCP) — do not run this script.
  Uses image `n8nio/n8n:1.74.0`. Activation uses `update:workflow --active=true` (no service restart).
#>
param(
  [Parameter(Mandatory = $false)]
  [string] $EnvFile = ""
)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not $EnvFile) {
  if (Test-Path (Join-Path (Get-Location) ".env")) {
    $EnvFile = (Join-Path (Get-Location) ".env")
  } else {
    throw "Pass -EnvFile path to your compose env (or create .env in repo root)."
  }
}

$composeArgs = @("-f", "docker-compose.full.yml", "--env-file", $EnvFile)

Write-Host "Importing RSS workflow into n8n..."
docker compose @composeArgs exec -T -u node n8n n8n import:workflow --input=/files/workflows/rss-ingest.json

$wfLine = docker compose @composeArgs exec -T -u node n8n n8n list:workflow 2>$null | Select-String "RSS ingest"
if (-not $wfLine) { throw "Workflow not listed after import." }
$id = ($wfLine.ToString() -split '\|')[0].Trim()
Write-Host "Workflow id: $id"

docker compose @composeArgs exec -T -u node n8n n8n update:workflow --id=$id --active=true
Write-Host "OK — production webhook: POST http://localhost:5679/webhook/rss-ingest (or your MVP_N8N_PUBLISH_PORT)."
