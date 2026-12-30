# backup_save.ps1 -- Stardew Valley save snapshot backup (idempotent, keeps last N)
#
# Usage: powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools\backup_save.ps1
#        Optional: -SaveName <folder name> -Keep 20
#        Without -SaveName the save named in config.json is used, else the newest one.
#
# Rules:
#   - Skip entirely while the game is running (avoid copying a half-written save)
#   - Copy the whole save folder to <data dir>\backup\saves\<timestamp>
#   - Verify afterwards: main save > 1MB and SaveGameInfo present, else drop this copy
#   - Keep only the newest $Keep copies (default 20)
# NOTE: keep this file ASCII-only so Windows PowerShell 5.1 parses it correctly.

param(
  [string]$Root = '',
  [string]$SaveName = '',
  [int]$Keep = 20
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'cb_env.ps1')
$s = Get-CbSettings $Root
$savesRoot = Join-Path $env:APPDATA 'StardewValley\Saves'
if (-not $SaveName -and $s.Config -and $s.Config.saveName) { $SaveName = [string]$s.Config.saveName }
if (-not $SaveName) {
  $newest = Get-ChildItem -LiteralPath $savesRoot -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -notmatch '_old$' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($newest) { $SaveName = $newest.Name }
}
$src       = Join-Path $savesRoot $SaveName
$destRoot  = Join-Path $s.BackupDir 'saves'
$logFile   = Join-Path $s.LogDir 'save_backup.log'

function Write-Log([string]$msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Write-Host $line
  $dir = Split-Path $logFile -Parent
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Add-Content -Path $logFile -Value $line -Encoding UTF8
}

# 1) skip if the game is running
$game = Get-Process StardewModdingAPI, 'Stardew Valley' -ErrorAction SilentlyContinue
if ($game) {
  Write-Log ("SKIP: game is running ({0} pid={1})" -f $game[0].ProcessName, $game[0].Id)
  exit 0
}

# 2) source check
if (-not (Test-Path $src)) { Write-Log "FAIL: save folder not found: $src"; exit 1 }
$mainName = $SaveName

# 3) copy
New-Item -ItemType Directory -Force -Path $destRoot | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$dst = Join-Path $destRoot $stamp
if (Test-Path $dst) { $dst = $dst + '_b' }
try {
  Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
} catch {
  Write-Log "FAIL: copy error: $_"
  if (Test-Path $dst) { Remove-Item $dst -Recurse -Force -ErrorAction SilentlyContinue }
  exit 1
}

# 4) verify
$mainFile = Join-Path $dst $mainName
$sizeMain = 0
if (Test-Path $mainFile) { $sizeMain = (Get-Item $mainFile).Length }
$hasInfo = Test-Path (Join-Path $dst 'SaveGameInfo')
if ($sizeMain -lt 1MB -or -not $hasInfo) {
  Write-Log ("FAIL: verification failed (main={0} bytes, SaveGameInfo={1}); dropping this copy" -f $sizeMain, $hasInfo)
  Remove-Item $dst -Recurse -Force -ErrorAction SilentlyContinue
  exit 1
}
$totalMB = [math]::Round(((Get-ChildItem $dst -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 2)
Write-Log ("OK: $mainName -> backup\saves\$stamp ({0} MB, main file {1} bytes)" -f $totalMB, $sizeMain)

# 5) keep newest $Keep copies
$dirs = Get-ChildItem $destRoot -Directory | Sort-Object LastWriteTime -Descending
if ($dirs.Count -gt $Keep) {
  foreach ($d in ($dirs | Select-Object -Skip $Keep)) {
    Remove-Item $d.FullName -Recurse -Force -ErrorAction SilentlyContinue
    Write-Log ("pruned old backup: {0}" -f $d.Name)
  }
}
Write-Log ("copies kept: {0}" -f (Get-ChildItem $destRoot -Directory).Count)
