# Push MVP RSS graph into the existing "isolated" workflow by id (import overwrites same id).
# Requires: Docker, n8n_main_instance on mvp_default (api:8000 reachable from n8n), .env with INGEST_WEBHOOK_SECRET.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$N8nContainer = "n8n_main_instance"
$WorkflowId = "l2AcMoc3RfJz4bBm"
$WebhookPath = "sentient-mvp-rss-isolated"
# Em dash (U+2014) to match n8n UI title without UTF-8 script encoding issues
$WorkflowName = "Sentient MVP $([char]0x2014) RSS ingest (isolated)"

$envPath = Join-Path $Root ".env"
$m = Select-String -Path $envPath -Pattern '^INGEST_WEBHOOK_SECRET=(.+)$' | Select-Object -First 1
if (-not $m) { throw "INGEST_WEBHOOK_SECRET missing in .env" }
$ingestSecret = $m.Matches[0].Groups[1].Value.Trim()

$tmp = Join-Path $env:TEMP "sentient-mvp-rss-isolated-import.json"
$pyArgs = @(
  (Join-Path $Root "scripts\render_mvp_rss_n8n_workflow.py"),
  $ingestSecret,
  "--workflow-id", $WorkflowId,
  "--name", $WorkflowName,
  "--webhook-path", $WebhookPath,
  "--mcp"
)
$json = & python @pyArgs
[System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))

Write-Host "Importing workflow $WorkflowId into $N8nContainer ..."
docker cp $tmp "${N8nContainer}:/tmp/sentient-mvp-rss-isolated-import.json"
docker exec -u node $N8nContainer n8n import:workflow --input=/tmp/sentient-mvp-rss-isolated-import.json

Write-Host "OK - isolated webhook: POST http://localhost:5678/webhook/$WebhookPath"
Write-Host "  Body JSON: { `"id`": `"<connector-uuid>`", `"endpoint`": `"<rss-url>`" }"
Write-Host "WARN Activate the workflow in n8n if you need the production webhook path to accept traffic."
