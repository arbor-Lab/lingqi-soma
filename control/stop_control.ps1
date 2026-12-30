# Stop CompanionBot AND every process the panel manages.
# The job object also kills anything still alive if the panel is force-closed.
# ASCII only: Windows PowerShell 5.1 misreads BOM-less UTF-8.
$ErrorActionPreference = 'Continue'
$here = $PSScriptRoot
. (Join-Path $here '..\tools\cb_env.ps1')
$s = Get-CbSettings (Split-Path -Parent $here)
if (-not $s.Config) { Write-Host 'config.json not found; run the migration first.'; exit 1 }
$port = [int]$s.Config.panel.port
$url = "http://127.0.0.1:$port/"
# The panel keeps its session token in the data dir.
$tokenFile = Join-Path $s.Data 'control\.session-token'

function Test-Panel {
    try {
        $r = Invoke-RestMethod -Uri ($url + 'api/ping') -TimeoutSec 2
        return [bool]$r.ok
    } catch { return $false }
}

if (-not (Test-Panel)) {
    Write-Host 'CompanionBot is not running.'
    exit 0
}
if (-not (Test-Path -LiteralPath $tokenFile)) {
    Write-Host 'control panel is running but .session-token is missing.'
    exit 1
}

$token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
$headers = @{ 'X-Control-Token' = $token; 'Content-Type' = 'application/json' }
$body = @{ confirm = 'QUIT' } | ConvertTo-Json -Compress
Write-Host 'stopping CompanionBot and its managed processes...'
try {
    Invoke-RestMethod -Uri ($url + 'api/shutdown') -Method Post -Headers $headers -Body $body -TimeoutSec 5 | Out-Null
} catch {
    Write-Host ('shutdown request failed: ' + $_.Exception.Message)
    exit 1
}

for ($i = 0; $i -lt 80; $i++) {
    Start-Sleep -Milliseconds 500
    if (-not (Test-Panel)) {
        Write-Host 'CompanionBot and managed processes stopped.'
        exit 0
    }
}
Write-Host 'CompanionBot is still responding; the stop sequence may still be running. Check logs\control.log.'
exit 1
