<#
.SYNOPSIS
  Rebuild and restart the MVP stack so the browser always gets a fresh frontend bundle.

.DESCRIPTION
  Sets CACHEBUST (invalidates Docker COPY+build layers for `web`) and runs `docker compose up`.
  Use -NoCache if you still see stale UI after a normal deploy.

.EXAMPLE
  .\scripts\deploy-stack.ps1
  .\scripts\deploy-stack.ps1 -NoCache
  .\scripts\deploy-stack.ps1 -Services web
#>
param(
    [switch] $NoCache,
    [string[]] $Services = @()
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $Root

$env:DOCKER_BUILDKIT = "1"
$env:CACHEBUST = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString()
Write-Host "CACHEBUST=$($env:CACHEBUST) (invalidates web image build when sources change)"

$buildArgs = @("compose", "build")
if ($NoCache) {
    $buildArgs += "--no-cache"
}
if ($Services.Count -gt 0) {
    $buildArgs += $Services
} else {
    $buildArgs += @("api", "web")
}

& docker @buildArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$upArgs = @("compose", "up", "-d", "--remove-orphans")
if ($Services.Count -gt 0) {
    $upArgs += $Services
}

& docker @upArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host ""
Write-Host "OK: docker compose stack is up (published ports: see docker-compose.yml)."
Write-Host "Tip: hard-refresh (Ctrl+Shift+R) if the UI shell looks stale after a deploy."
