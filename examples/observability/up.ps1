# Starts the db-mcp monitoring stack with a fresh WINDOWS_HOST_IP.
# On WSL2 docker-ce the Windows host is reachable at the WSL default gateway, which can
# change after every WSL restart. This script re-reads it, refreshes the gitignored .env
# next to the compose file, then (re)creates the stack so Prometheus can scrape the host
# db-mcp listener on :3130.
#
# Usage (from any directory):  .\examples\observability\up.ps1 [-Build]
param([switch]$Build)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot

$route = wsl -e ip route
$match = [regex]::Match(($route -join "`n"), 'default via (\d{1,3}(?:\.\d{1,3}){3})')
if (-not $match.Success) { throw "Could not determine the WSL default gateway from 'ip route'." }
$gateway = $match.Groups[1].Value

Set-Content -Path (Join-Path $here '.env') -Value "WINDOWS_HOST_IP=$gateway" -Encoding ascii
Write-Host "WINDOWS_HOST_IP=$gateway"

$args = @('compose', '-f', (Join-Path $here 'docker-compose.monitoring.yml'), 'up', '-d')
if (-not $Build) { $args += '--no-build' }
docker @args
