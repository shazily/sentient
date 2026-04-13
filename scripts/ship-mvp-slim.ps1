# One-shot slim MVP ship: n8n touchless provision + async compose + verify (incl. optional full chain).
# Forwards all arguments to touchless-provision-mvp-n8n.ps1 (e.g. -ForceRecreateApi, -NoN8nRestart).
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
& (Join-Path $Root "scripts\touchless-provision-mvp-n8n.ps1") @args
