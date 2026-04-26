<#
.SYNOPSIS
  Import `n8n_workflows/rss-ingest.json` into the running n8n container and activate it.

.PARAMETER EnvFile
  Path passed to `docker compose --env-file` (must define INGEST_WEBHOOK_SECRET like the API).

.NOTES
  For the bundled `n8n` service in root `docker-compose.yml`. The custom n8n image also imports
  this workflow on first container start; use this script to re-import after editing the JSON.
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

$composeArgs = @("-f", "docker-compose.yml", "--env-file", $EnvFile)

Write-Host "Importing RSS workflow into n8n..."
docker compose @composeArgs exec -T -u node n8n n8n import:workflow --input=/files/workflows/rss-ingest.json

$wfLine = docker compose @composeArgs exec -T -u node n8n n8n list:workflow 2>$null | Select-String "SENTIENT MVP"
if (-not $wfLine) { throw "Workflow not listed after import (expected name containing 'SENTIENT MVP')." }
$id = ($wfLine.ToString() -split '\|')[0].Trim()
Write-Host "Workflow id: $id"

docker compose @composeArgs exec -T -u node n8n n8n update:workflow --id=$id --active=true
$n8nPort = if ($env:MVP_N8N_PUBLISH_PORT) { $env:MVP_N8N_PUBLISH_PORT } else { "5678" }
Write-Host "OK — production webhook: POST http://localhost:${n8nPort}/webhook/rss-ingest (path rss-ingest)."
