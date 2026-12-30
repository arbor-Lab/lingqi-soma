# restart_game.ps1 -- hard recovery for a soft-locked game (event cleared but CanMove=false / time frozen).
# Kills the running SMAPI process, waits, then relaunches through deploy_and_launch.ps1.
# ASCII only (PS 5.1).
param(
    [string]$Root = ''
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot '..\tools\cb_env.ps1')
$s = Get-CbSettings $Root
$Root = $s.Root
$logDir = $s.LogDir
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'stardew_restart.log'
function Log([string]$msg) {
    $line = "[{0}] {1}" -f (Get-Date -Format 's'), $msg
    [System.IO.File]::AppendAllText($log, $line + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host $line
}

Log 'recovery restart requested'
Get-Process StardewModdingAPI -ErrorAction SilentlyContinue | ForEach-Object {
    Log ("killing pid=" + $_.Id)
    taskkill /PID $_.Id /T /F 2>&1 | Out-Null
}
Start-Sleep -Seconds 4

$launcher = Join-Path $Root 'stardew\deploy_and_launch.ps1'
Log ("relaunching via " + $launcher)
# Do not capture the launcher's output: SMAPI inherits the pipe and would keep
# this script (and its caller) waiting. The launcher writes its own log files.
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $launcher
Log 'relaunch command returned'
