# Copia de seguridad de la base de datos y de las fotos.
# Uso:   .\respaldo.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$fecha = Get-Date -Format "yyyyMMdd_HHmm"
$destino = ".\backups\$fecha"
New-Item -ItemType Directory -Force -Path $destino | Out-Null
Copy-Item ".\db.sqlite3" "$destino\db.sqlite3"
if (Test-Path ".\media") { Copy-Item ".\media" "$destino\media" -Recurse }
Write-Host "Respaldo creado en $destino" -ForegroundColor Green
