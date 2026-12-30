#requires -Version 5.1
<#
  One-time bootstrap for the dedicated companion DSH profile.
  - Writes only %USERPROFILE%\.dsh\profiles\<name> (never touches the desktop profile)
  - Idempotent: re-running is safe
  - ASCII only on purpose: Windows PowerShell 5.1 misreads BOM-less UTF-8
  Locations (dsh command, program dir) come from the config / cb_env.ps1.
#>
param(
    [string]$Root = '',
    [string]$DshCommand = '',
    [string]$BundleDir = '',
    [string]$ProfileName = 'companion',
    [int]$Port = 1120,
    [switch]$SkipPlugins
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'cb_env.ps1')
$s = Get-CbSettings $Root
$root = $s.Root
if (-not $DshCommand) { $DshCommand = $s.DshCommand }
if (-not $BundleDir) { $BundleDir = Join-Path $root 'dsh-plugins\dsh-pet' }
$logDir = $s.LogDir
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$profileDir = Join-Path $env:USERPROFILE ".dsh\profiles\$ProfileName"
$manifest = Join-Path $profileDir 'package.json'
$patch = Join-Path $profileDir 'cordis.patch.yml'

$env:npm_config_registry = 'https://mirrors.cloud.tencent.com/npm/'

function Write-Step([string]$text) {
    Write-Host ""
    Write-Host "== $text" -ForegroundColor Cyan
}

if (-not (Test-Path -LiteralPath $DshCommand)) {
    throw "dsh command not found: $DshCommand"
}

Write-Step "1/4 profile: $ProfileName"
if ((Test-Path -LiteralPath $manifest) -and (Test-Path -LiteralPath $patch)) {
    Write-Host "   already exists: $profileDir"
} else {
    Write-Host "   creating from the web template (boots a temporary host, then stops it)..."
    $out = Join-Path $logDir 'companion_profile_boot.out.log'
    $err = Join-Path $logDir 'companion_profile_boot.err.log'
    $proc = Start-Process -FilePath $DshCommand `
        -ArgumentList @('--profile', $ProfileName, '--from-default-profile', 'web', '--port', "$Port") `
        -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput $out -RedirectStandardError $err
    $ok = $false
    for ($i = 0; $i -lt 90; $i++) {
        Start-Sleep -Seconds 1
        if ((Test-Path -LiteralPath $manifest) -and (Test-Path -LiteralPath $patch)) { $ok = $true; break }
    }
    Start-Sleep -Seconds 2
    & taskkill /PID $proc.Id /T /F 2>$null | Out-Null
    Start-Sleep -Seconds 1
    if (-not $ok) {
        Write-Host "   creation failed; last 40 lines:" -ForegroundColor Red
        if (Test-Path $out) { Get-Content $out -Tail 40 }
        if (Test-Path $err) { Get-Content $err -Tail 40 }
        throw "profile was not created"
    }
    Write-Host "   created: $profileDir"
}

if ($SkipPlugins) {
    Write-Host "SkipPlugins set, done."
    exit 0
}

Write-Step "2/4 install dsh-pet (local bundle)"
& $DshCommand plugin --profile $ProfileName add $BundleDir
if ($LASTEXITCODE -ne 0) { throw "install dsh-pet failed (exit $LASTEXITCODE)" }

Write-Step "3/4 install dsh-fish-memory"
& $DshCommand plugin --profile $ProfileName add dsh-fish-memory@1.6.6
if ($LASTEXITCODE -ne 0) { throw "install dsh-fish-memory failed (exit $LASTEXITCODE)" }

Write-Step "4/4 verify composed profile"
$dump = Join-Path $logDir 'companion_config.txt'
& $DshCommand --profile $ProfileName --dump-config > $dump 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "   dump-config exit $LASTEXITCODE, see $dump" -ForegroundColor Yellow
}
if (Test-Path $dump) {
    $hit = Select-String -Path $dump -Pattern 'dsh-pet','pet-qq','fish-memory'
    if ($hit) {
        $hit | ForEach-Object { Write-Host ("   " + $_.Line.Trim()) }
    } else {
        Write-Host "   pet-qq / fish-memory not found in composed config: $dump" -ForegroundColor Yellow
    }
}

Write-Host ""
Write-Host "Done. Next:" -ForegroundColor Green
Write-Host "  1) run start_pet.ps1 in the program folder"
Write-Host "  2) open http://127.0.0.1:$Port to check the session and fish-memory settings"
Write-Host "  3) keep dryRun=true and send one QQ message, then read logs\pet_qq.log"
