# Starts the db-mcp monitoring stack with a fresh WINDOWS_HOST_IP.
# On WSL2 docker-ce the Windows host is reachable at the WSL default gateway, which can
# change after every WSL restart. This script re-reads it and passes it to `docker compose`
# as the WINDOWS_HOST_IP environment variable (nothing is written to disk), then
# (re)creates the stack so Prometheus can scrape the host db-mcp listeners on :3130 (native) and :3121 (wasm).
#
# Usage (from any directory):  .\examples\observability\up.ps1 [-Build]
param([switch]$Build)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot

$route = wsl -e ip route
$match = [regex]::Match(($route -join "`n"), 'default via (\d{1,3}(?:\.\d{1,3}){3})')
if (-not $match.Success) { throw "Could not determine the WSL default gateway from 'ip route'." }
$gateway = $match.Groups[1].Value

Write-Host "WINDOWS_HOST_IP=$gateway"

$composeFile = (wsl -e wslpath -a (Join-Path $here 'docker-compose.monitoring.yml')).Trim()
$composeArgs = @('env', "WINDOWS_HOST_IP=$gateway", 'docker', 'compose', '-f', $composeFile, 'up', '-d')
if ($Build) { $composeArgs += '--build' } else { $composeArgs += '--no-build' }
# Run inside WSL: the Docker engine is native docker-ce in WSL2 (no Docker Desktop on Windows).
wsl -e @composeArgs
