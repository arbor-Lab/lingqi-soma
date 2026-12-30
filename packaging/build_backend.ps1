# Build the Python backend as a one-file executable for the Electron sidecar.
# Usage:  powershell -File packaging\build_backend.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$python = if ($env:COMPANIONBOT_PYTHON) { $env:COMPANIONBOT_PYTHON } elseif (Test-Path "$env:LOCALAPPDATA\Python\pythoncore-3.14-64\python.exe") { "$env:LOCALAPPDATA\Python\pythoncore-3.14-64\python.exe" } else { 'python' }
$dist = Join-Path $PSScriptRoot 'dist'
$work = Join-Path $PSScriptRoot 'build'
$spec = Join-Path $PSScriptRoot 'companionbot-backend.spec'

New-Item -ItemType Directory -Force -Path $dist, $work | Out-Null

# Ensure output dir inherits Medium Mandatory Level (workspace root may carry a Low label).
$me = whoami
& icacls $dist /grant "${me}:(OI)(CI)F" /Q | Out-Null
& icacls $dist /setintegritylevel '(OI)(CI)Medium' /Q | Out-Null

& $python -m PyInstaller `
  --noconfirm --clean --onedir `
  --name companionbot-backend `
  --distpath $dist `
  --workpath $work `
  --specpath $PSScriptRoot `
  --paths (Join-Path $root 'control') `
  --hidden-import psutil `
  --collect-submodules winjob `
  (Join-Path $root 'control\server.py')

$outDir = Join-Path $dist 'companionbot-backend'
$outExe = Join-Path $outDir 'companionbot-backend.exe'
& icacls $outDir /setintegritylevel '(OI)(CI)Medium' /T /C /Q | Out-Null
$aclOut = (& icacls $outExe | Out-String)
if ($aclOut -match 'Low Mandatory Level') {
  throw "companionbot-backend.exe still has Low Mandatory Level! Run from an elevated shell: icacls `"$outDir`" /setintegritylevel `"(OI)(CI)Medium`" /T"
}

Write-Host "backend: $outExe"
