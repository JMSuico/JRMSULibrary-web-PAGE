# ==============================================================================
# JRMSU Library System -- Emergency Standby Database Failover Script
# ==============================================================================
# Purpose:
#   If the Primary Database container ('db') crashes, fails, or suffers
#   filesystem corruption, this script promotes the Local Hot Standby
#   ('db-standby') to become the new READ-WRITE PRIMARY and runs post-promotion
#   verification via `python manage.py verify_replica_and_failover`.
#
# Usage:
#   .\failover-to-standby.ps1
#   .\failover-to-standby.ps1 -Auto
#   .\failover-to-standby.ps1 -Auto -ComposeFile docker-compose.yml -BackendService backend
# ==============================================================================

param(
    [switch]$Auto,
    [string]$ComposeFile = "docker-compose.prod.yml",
    [string]$BackendService = ""
)

$ErrorActionPreference = "Stop"

# Resolve compose file relative to repo root if invoked from CommandStart/
$repoRoot = Split-Path -Parent $PSScriptRoot
$composePath = if (Test-Path $ComposeFile) {
    $ComposeFile
} elseif (Test-Path (Join-Path $repoRoot $ComposeFile)) {
    Join-Path $repoRoot $ComposeFile
} elseif (Test-Path (Join-Path $repoRoot "docker-compose.yml")) {
    Join-Path $repoRoot "docker-compose.yml"
} else {
    $ComposeFile
}

Write-Host "============================================================" -ForegroundColor Red
Write-Host " JRMSU Library -- Emergency Database Standby Failover" -ForegroundColor Yellow
Write-Host " Compose File: $composePath" -ForegroundColor Gray
Write-Host "============================================================" -ForegroundColor Red

# 1. Confirmation prompt (skipped when -Auto is specified)
if (-not $Auto) {
    $confirm = Read-Host "Are you sure you want to promote 'db-standby' to PRIMARY? (yes/no)"
    if ($confirm -ne "yes") {
        Write-Host "Failover cancelled." -ForegroundColor Gray
        exit 0
    }
} else {
    Write-Host "[AUTO] Non-interactive failover drill enabled." -ForegroundColor Cyan
}

Write-Host "`n[1/4] Promoting 'db-standby' from Read-Only Standby to Read-Write Primary..." -ForegroundColor Yellow

$promoted = $false
try {
    $result = docker compose -f $composePath exec -T db-standby su-exec postgres pg_ctl -D /var/lib/postgresql/data promote 2>&1
    if ($LASTEXITCODE -eq 0) {
        $promoted = $true
        Write-Host $result
    } else {
        Write-Host "Compose promote exited with code ${LASTEXITCODE}: $result" -ForegroundColor Yellow
    }
} catch {
    Write-Host "Compose promote threw an error: $_" -ForegroundColor Yellow
}

if (-not $promoted) {
    Write-Host "Attempting fallback promote via docker exec..." -ForegroundColor Yellow
    $fallbackResult = docker exec jrmsulibrary-web-page-db-standby-1 su-exec postgres pg_ctl -D /var/lib/postgresql/data promote 2>&1
    Write-Host $fallbackResult
    if ($LASTEXITCODE -ne 0) {
        Write-Error "Failed to promote db-standby."
        exit 1
    }
}

Write-Host "`n[2/4] Verifying db-standby exited recovery mode..." -ForegroundColor Yellow
$isReadWrite = $false
for ($attempt = 1; $attempt -le 10; $attempt++) {
    $statusCheck = docker compose -f $composePath exec -T db-standby psql -U jrmsu_admin -d jrmsu_library -tAc "SELECT pg_is_in_recovery();" 2>$null
    if ($statusCheck -and ($statusCheck.Trim() -eq "f")) {
        $isReadWrite = $true
        break
    }
    Start-Sleep -Seconds 1
}

if (-not $isReadWrite) {
    Write-Error "db-standby did not exit recovery mode (pg_is_in_recovery is still true)."
    exit 1
}
Write-Host "SUCCESS: 'db-standby' is now in READ-WRITE mode (pg_is_in_recovery = FALSE)." -ForegroundColor Green

Write-Host "`n[3/4] Running post-promotion verification (verify_replica_and_failover)..." -ForegroundColor Yellow
$targetBackend = $BackendService
if ([string]::IsNullOrWhiteSpace($targetBackend)) {
    $runningServices = docker compose -f $composePath ps --services --filter "status=running" 2>$null
    if ($runningServices -contains "backend-1") {
        $targetBackend = "backend-1"
    } elseif ($runningServices -contains "backend") {
        $targetBackend = "backend"
    } else {
        $targetBackend = "backend-1"
    }
}

try {
    $verifyOutput = docker compose -f $composePath exec -T $targetBackend python manage.py verify_replica_and_failover --require-promoted --json 2>&1
    if ($LASTEXITCODE -eq 0) {
        Write-Host "Post-promotion check PASSED on '${targetBackend}': $verifyOutput" -ForegroundColor Green
    } else {
        Write-Host "Post-promotion check returned exit code ${LASTEXITCODE} on '${targetBackend}': $verifyOutput" -ForegroundColor Yellow
        Write-Host "NOTE: Re-run verify_replica_and_failover after updating .env and recreating backend containers." -ForegroundColor Yellow
    }
} catch {
    Write-Host "Skipped live backend verification (service '${targetBackend}' unavailable): $_" -ForegroundColor Yellow
}

Write-Host "`n[4/4] Failover Complete!" -ForegroundColor Cyan
Write-Host "------------------------------------------------------------"
Write-Host "Next Steps:"
Write-Host "1. Route backend traffic to the promoted primary in .env:"
Write-Host "   DOCKER_DB_HOST=db-standby" -ForegroundColor Green
Write-Host "   USE_DB_REPLICA=False" -ForegroundColor Green
Write-Host "2. Recreate backend services:"
Write-Host "   docker compose -f $composePath up -d --force-recreate backend-1 backend-2 asgi celery-worker celery-beat" -ForegroundColor Green
Write-Host "3. Re-verify promoted primary readiness:"
Write-Host "   docker compose -f $composePath exec -T $targetBackend python manage.py verify_replica_and_failover --require-promoted --json" -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Red
