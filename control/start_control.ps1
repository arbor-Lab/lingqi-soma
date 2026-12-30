param(
    [switch]$NoOpen
)
# Start the local CompanionBot control panel, tray helper, and Edge app window.
# ASCII only: Windows PowerShell 5.1 misreads BOM-less UTF-8.

$ErrorActionPreference = 'Continue'
$here = $PSScriptRoot
$root = Split-Path -Parent $here
# Locations (config file, data dir, pythonw, logs, token) come from tools\cb_env.ps1.
. (Join-Path $root 'tools\cb_env.ps1')
$s = Get-CbSettings $root
if (-not $s.Config) { Write-Host 'config.json not found: nothing has been set up yet.' -ForegroundColor Red; exit 1 }
$cfg = $s.Config
$pythonw = [string]$cfg.pythonw
$edge = [string]$cfg.edge
$port = [int]$cfg.panel.port
$url = "http://127.0.0.1:$port/"

function Test-Panel {
    try {
        $r = Invoke-RestMethod -Uri ($url + 'api/ping') -TimeoutSec 2
        return [bool]$r.ok
    } catch { return $false }
}

if (-not (Test-Panel)) {
    if (-not (Test-Path -LiteralPath $pythonw)) {
        Write-Host ("pythonw missing: {0}" -f $pythonw) -ForegroundColor Red
        exit 1
    }
    $logDir = $s.LogDir
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
    Start-Process -FilePath $pythonw `
        -ArgumentList @((Join-Path $here 'server.py')) `
        -WorkingDirectory $here `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logDir 'control.out.log') `
        -RedirectStandardError (Join-Path $logDir 'control.err.log') | Out-Null
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 500
        if (Test-Panel) { break }
    }
}

if (-not (Test-Panel)) {
    Write-Host 'CompanionBot failed to start' -ForegroundColor Red
    $log = Join-Path $s.LogDir 'control.log'
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 20 }
    exit 1
}

Write-Host ("CompanionBot ready: {0}" -f $url)

# Keep a tray helper alive independently of the Edge window. Closing the window
# leaves the panel and the tray running; the tray can reopen it or stop everything.
$trayScript = Join-Path $here 'tray.ps1'
$trayIcon = Join-Path $here 'assets\companionbot.ico'
$tokenFile = Join-Path $s.Data 'control\.session-token'
if (Test-Path -LiteralPath $trayScript) {
    $trayArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $trayScript, '-Url', $url)
    if (Test-Path -LiteralPath $tokenFile) { $trayArgs += @('-TokenFile', $tokenFile) }
    if ($edge) { $trayArgs += @('-Edge', $edge) }
    if (Test-Path -LiteralPath $trayIcon) { $trayArgs += @('-Icon', $trayIcon) }
    Start-Process -FilePath 'powershell.exe' -ArgumentList $trayArgs -WindowStyle Hidden | Out-Null
}

if (-not $NoOpen) {
    if (Test-Path -LiteralPath $edge) {
        Start-Process -FilePath $edge -ArgumentList @("--app=$url", '--window-size=1360,900') | Out-Null
    } else {
        Start-Process $url | Out-Null
    }
}
