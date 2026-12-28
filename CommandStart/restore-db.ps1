# ==============================================================================
# JRMSU Library System — Database Restore Script
# ==============================================================================
# Usage:
#   .\restore-db.ps1 -BackupSqlFile ".\backups\jrmsu_library_db_YYYY-MM-DD_HH-mm-ss.sql"
# ==============================================================================

param (
    [Parameter(Mandatory = $true)]
    [string]$BackupSqlFile
)

if (-not (Test-Path $BackupSqlFile)) {
    Write-Host "Error: Backup file '$BackupSqlFile' not found!" -ForegroundColor Red
    exit 1
}

Write-Host "============================================================" -ForegroundColor Red
Write-Host " WARNING: Restoring will overwrite existing database records!" -ForegroundColor Yellow
Write-Host " Selected File: $BackupSqlFile" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Red

$confirm = Read-Host "Are you sure you want to proceed with the database restore? (yes/no)"
if ($confirm -ne "yes") {
    Write-Host "Restore cancelled." -ForegroundColor Gray
    exit 0
}

$repoRoot = if ((Test-Path ".\docker-compose.prod.yml") -or (Test-Path ".\docker-compose.yml")) { (Get-Location).Path } else { Split-Path -Parent $PSScriptRoot }
$composeFile = if (Test-Path (Join-Path $repoRoot "docker-compose.prod.yml")) { Join-Path $repoRoot "docker-compose.prod.yml" } else { Join-Path $repoRoot "docker-compose.yml" }

Write-Host "`n[1/1] Restoring PostgreSQL Database..." -ForegroundColor Yellow
Get-Content $BackupSqlFile | docker compose -f $composeFile exec -T db psql -U jrmsu_admin -d jrmsu_library

Write-Host "`nDatabase restore complete!" -ForegroundColor Green
