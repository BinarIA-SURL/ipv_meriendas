# Inicia IPV Meriendas para que se use desde otros equipos de la red local.
# Uso (desde la carpeta del proyecto):   .\iniciar_servidor.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".\venv\Scripts\Activate.ps1")) {
    Write-Host "No existe el entorno virtual. Sigue los pasos de instalacion del README primero." -ForegroundColor Red
    exit 1
}
. .\venv\Scripts\Activate.ps1

# Clave secreta propia del servidor: se genera una sola vez y se guarda en .secret_key
if (-not (Test-Path ".\.secret_key")) {
    python -c "import secrets; print(secrets.token_urlsafe(50))" | Set-Content -Path ".\.secret_key" -Encoding ascii
}
$env:IPV_SECRET_KEY = (Get-Content ".\.secret_key" -Raw).Trim()
$env:IPV_DEBUG = "0"

python manage.py migrate --noinput

$ip = (Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
    Select-Object -First 1).IPAddress

Write-Host ""
Write-Host "IPV Meriendas en marcha." -ForegroundColor Green
Write-Host "Desde los celulares y otras PC de la red abre:  http://${ip}:8000" -ForegroundColor Cyan
Write-Host "Para detener el servidor presiona Ctrl+C."
Write-Host ""

waitress-serve --listen=0.0.0.0:8000 ipv_meriendas.wsgi:application
