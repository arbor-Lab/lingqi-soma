# pet_reset.ps1 -- wipe the companion's memory and prepare a fresh save.
#
# Archives (never silently destroys) then removes:
#   - DSH fish-memory workspace file  (%USERPROFILE%\.dsh\fish-memory\ws_<workspace key>.json*)
#   - pet relationship state           (<data dir>\pet\pet-state.json)
#   - pet DSH sessions                 (%USERPROFILE%\.dsh\sessions\<workspace key>\)
# Optionally archives the current Stardew save so a brand-new farm can be created.
#
# Usage:
#   powershell -NoProfile -File tools\pet_reset.ps1 -DryRun
#   powershell -NoProfile -File tools\pet_reset.ps1 -Yes -StopGame -ArchiveSave
# ASCII only (PS 5.1).
param(
    [string]$Root = '',
    [switch]$Yes,
    [switch]$DryRun,
    [switch]$StopGame,
    [switch]$ArchiveSave
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'cb_env.ps1')
$s = Get-CbSettings $Root
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path $s.BackupDir ("pet-reset-" + $stamp)
$statePath = Join-Path $s.PetDir 'pet-state.json'
$fishDir = Join-Path $env:USERPROFILE '.dsh\fish-memory'
# DSH names sessions and memory after the agent workspace directory.
$wsKey = Get-CbWorkspaceKey $s.Workspace
$fishPattern = 'ws_' + $wsKey + '*'
$sessionDir = Join-Path $env:USERPROFILE (".dsh\sessions\" + $wsKey)
$saveRoot = Join-Path $env:APPDATA 'StardewValley\Saves'
$autoloadCfg = Join-Path $s.GameDir 'Mods\AutoLoadFarm\config.json'

function Say([string]$msg) { Write-Host $msg }

Say ("== pet reset " + $stamp)
Say ("   backup dir: " + $backup)
if ($DryRun) { Say '   DRY RUN: nothing will be changed' }
if (-not $Yes -and -not $DryRun) {
    Say 'REFUSE: pass -Yes to actually wipe (use -DryRun to preview).'
    exit 1
}

function Invoke-Step([string]$label, [scriptblock]$action) {
    Say ("   - " + $label)
    if ($DryRun) { return }
    try { & $action } catch { Say ("     FAILED: " + $_.Exception.Message) }
}

if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $backup | Out-Null }

if (-not $DryRun) {
    Invoke-Step 'stop pet host (6710/1120)' {
        foreach ($port in 6710, 1120) {
            $line = (netstat -ano | Select-String 'LISTENING' | Select-String (":" + $port))
            $procid = ($line -split '\s+')[-1]
            if ($procid -match '^\d+$') { taskkill /PID $procid /T /F 2>&1 | Out-Null }
        }
    }
}
if ($StopGame -and -not $DryRun) {
    Invoke-Step 'stop Stardew (SMAPI)' {
        Get-Process StardewModdingAPI -ErrorAction SilentlyContinue | ForEach-Object {
            taskkill /PID $_.Id /T /F 2>&1 | Out-Null
        }
    }
}

Invoke-Step 'archive fish-memory workspace files' {
    if (Test-Path $fishDir) {
        Get-ChildItem $fishDir -File -Filter $fishPattern | ForEach-Object {
            Copy-Item $_.FullName (Join-Path $backup $_.Name) -Force
        }
    }
}
Invoke-Step 'archive pet-state.json' {
    if (Test-Path $statePath) { Copy-Item $statePath (Join-Path $backup 'pet-state.json') -Force }
}
Invoke-Step 'archive pet DSH sessions' {
    if (Test-Path $sessionDir) {
        $dest = Join-Path $backup 'sessions'
        New-Item -ItemType Directory -Force -Path $dest | Out-Null
        Copy-Item (Join-Path $sessionDir '*') $dest -Recurse -Force
    }
}

Invoke-Step 'delete fish-memory workspace files' {
    if (Test-Path $fishDir) {
        Get-ChildItem $fishDir -File -Filter $fishPattern | Remove-Item -Force
    }
}
Invoke-Step 'delete pet-state.json (new session + level 1 on next start)' {
    if (Test-Path $statePath) { Remove-Item $statePath -Force }
}
Invoke-Step 'delete pet DSH sessions' {
    if (Test-Path $sessionDir) { Remove-Item $sessionDir -Recurse -Force }
}

if ($ArchiveSave) {
    Invoke-Step 'archive current Stardew save (game must be closed)' {
        if (Test-Path $saveRoot) {
            Get-ChildItem $saveRoot -Directory | ForEach-Object {
                $dest = Join-Path $backup ('save-' + $_.Name)
                Copy-Item $_.FullName $dest -Recurse -Force
            }
        }
    }
}

Say ''
Say 'Done. Next steps:'
Say '  1) start the game, create a NEW farm (or keep the old save if you did not archive it)'
Say ("  2) put the new save folder name into: " + $autoloadCfg + "  -> SaveName")
Say '  3) start_all.ps1 (Breeze + speaker + pet host)'
Say '  4) QQ login (bot account) then tools\qq_preflight.ps1 -> tools\qq_attach.ps1'
Say ("  backup of the old memory: " + $backup)
