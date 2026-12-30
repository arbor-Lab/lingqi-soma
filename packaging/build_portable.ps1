# Assemble the portable Windows app: Electron shell + frozen panel backend + program files.
#
#   powershell -File packaging\build_portable.ps1
#
# Output: dist\CompanionBot\  (double-click CompanionBot.exe)
#
# The installer (NSIS via electron-builder) is a separate step and needs network
# access to electron-builder's NSIS/winCodeSign payloads.

param(
    [string]$Root = '',
    [string]$ElectronDist = '',
    [switch]$SkipBackend,
    # Vendor runtimes (dotnet6 / SMAPI / ffmpeg) are ~1.3 GB of game-side prerequisites
    # that a normal user already has or installs separately. Ship them only when the
    # whole thing has to run on a machine that has none of it.
    [switch]$WithToolchain,
    # Breeze binary + model are several GB. By default the portable build links
    # them from the source tree (same machine). Use -CopyAssets to embed them for
    # a machine without the source checkout.
    [switch]$CopyAssets
)

$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Split-Path -Parent $PSScriptRoot }
$electron = if ($ElectronDist) { $ElectronDist } else { Join-Path $Root 'desktop\node_modules\electron\dist' }
$backend = Join-Path $Root 'packaging\dist\companionbot-backend'
$out = Join-Path $Root 'dist\CompanionBot'

if (-not (Test-Path $electron)) { throw "electron dist not found: $electron (run npm i electron in desktop\)" }
if (-not $SkipBackend -and -not (Test-Path (Join-Path $backend 'companionbot-backend.exe'))) {
    throw "backend not built: run packaging\build_backend.ps1 first"
}

Write-Host "== 1/4 electron runtime"
$distParent = Split-Path -Parent $out
New-Item -ItemType Directory -Force -Path $distParent | Out-Null
$me = whoami
& icacls $distParent /grant "${me}:(OI)(CI)F" /Q | Out-Null
& icacls $distParent /setintegritylevel '(OI)(CI)Medium' /Q | Out-Null
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force -Path $out | Out-Null
& icacls $out /setintegritylevel '(OI)(CI)Medium' /Q | Out-Null
Copy-Item (Join-Path $electron '*') $out -Recurse -Force

Write-Host "== 2/4 app + backend"
$appDir = Join-Path $out 'resources\app'
New-Item -ItemType Directory -Force -Path $appDir | Out-Null
Copy-Item (Join-Path $Root 'desktop\main.js') $appDir
# preload 是面板与主进程之间的桥（内置抖音真关闭/登录探测都走它），漏拷则发行版无桥
Copy-Item (Join-Path $Root 'desktop\preload.js') $appDir
$pkg = Get-Content (Join-Path $Root 'desktop\package.json') -Raw | ConvertFrom-Json
$appPkg = [ordered]@{
    name = 'companionbot'
    version = $pkg.version
    private = $true
    description = 'CompanionBot desktop app'
    main = 'main.js'
}
[System.IO.File]::WriteAllText((Join-Path $appDir 'package.json'), (($appPkg | ConvertTo-Json -Depth 4) + "`n"), (New-Object System.Text.UTF8Encoding($false)))

if (-not $SkipBackend) {
    $backendTarget = Join-Path $out 'resources\backend\companionbot-backend'
    New-Item -ItemType Directory -Force -Path (Split-Path $backendTarget) | Out-Null
    Copy-Item $backend $backendTarget -Recurse -Force
}

Write-Host "== 3/4 program files (staged once, shared with electron-builder)"
$stage = Join-Path $Root 'packaging\program'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
$program = $stage
$dirs = @('control', 'dsh-plugins', 'search', 'stardew', 'docs', 'speaker', 'qq')
foreach ($name in $dirs) {
    $src = Join-Path $Root $name
    if (-not (Test-Path $src)) { continue }
    $dst = Join-Path $program $name
    robocopy $src $dst /E /NFL /NDL /NJH /NJS /XD node_modules backup dist build .oil-ui-install | Out-Null
}
# Large runtime assets: link by default (same machine), copy with -CopyAssets.
# The generic copy excludes build/ and node_modules/, but the Stardew bridge needs
# the compiled MCP server and its dependencies. Link them from the source checkout
# (or copy with -CopyAssets).
$mcpRel = 'stardew\src\StardewValley-MCP-main\mcp-server'
foreach ($n in @('build', 'node_modules')) {
    $src = Join-Path $Root (Join-Path $mcpRel $n)
    if (-not (Test-Path $src)) { continue }
    $dst = Join-Path $program (Join-Path $mcpRel $n)
    if ($CopyAssets) {
        robocopy $src $dst /E /NFL /NDL /NJH /NJS | Out-Null
        Write-Host "== copied asset: $mcpRel\$n"
    } else {
        New-Item -ItemType Junction -Path $dst -Target $src | Out-Null
        Write-Host "== linked asset: $mcpRel\$n -> $src"
    }
}
foreach ($name in @('breeze', 'models')) {
    $src = Join-Path $Root $name
    if (-not (Test-Path $src)) { continue }
    $dst = Join-Path $program $name
    if ($CopyAssets) {
        robocopy $src $dst /E /NFL /NDL /NJH /NJS | Out-Null
        Write-Host "== copied asset: $name"
    } else {
        New-Item -ItemType Junction -Path $dst -Target $src | Out-Null
        Write-Host "== linked asset: $name -> $src"
    }
}
$toolExclude = @((Join-Path $Root 'tools\electron'))
if (-not $WithToolchain) {
    $toolExclude += @(
        (Join-Path $Root 'tools\dotnet6'),
        (Join-Path $Root 'tools\smapi'),
        (Join-Path $Root 'tools\ffmpeg')
    )
}
robocopy (Join-Path $Root 'tools') (Join-Path $program 'tools') /E /NFL /NDL /NJH /NJS /XD @toolExclude | Out-Null
foreach ($file in @('start_pet.ps1', 'start_all.ps1', 'start_breeze.ps1', 'README.md')) {
    $src = Join-Path $Root $file
    if (Test-Path $src) { Copy-Item $src $program }
}
# The old Electron entry and Edge launchers stay out of the shipped app.
Remove-Item (Join-Path $program 'control\start_control.ps1') -ErrorAction SilentlyContinue
Remove-Item (Join-Path $program 'control\plugin-configs') -Recurse -ErrorAction SilentlyContinue

robocopy $stage (Join-Path $out 'resources\program') /E /NFL /NDL /NJH /NJS | Out-Null

Write-Host "== 4/4 launcher & integrity verification"
$exe = Join-Path $out 'electron.exe'
$finalExe = Join-Path $out 'CompanionBot.exe'
if (Test-Path $exe) { Rename-Item $exe 'CompanionBot.exe' }
# Embed the app icon into the exe (electron.exe ships with the default Electron icon).
$rcedit = Join-Path $Root 'tools\rcedit-x64.exe'
$iconFile = Join-Path $Root 'control\assets\companionbot.ico'
if ((Test-Path $rcedit) -and (Test-Path $iconFile) -and (Test-Path $finalExe)) {
    & $rcedit $finalExe --set-icon $iconFile
    if ($LASTEXITCODE -ne 0) { throw "rcedit --set-icon failed (exit=$LASTEXITCODE)" }
    Write-Host '== icon embedded into CompanionBot.exe'
} else {
    Write-Host '== icon embed skipped (rcedit or icon not found)'
}
$cmd = @"
@echo off
cd /d "%~dp0"
start "" "CompanionBot.exe"
"@
Set-Content (Join-Path $out '启动 CompanionBot.cmd') $cmd -Encoding ascii

# Enforce Medium Mandatory Level across the portable bundle so Electron never crashes with 0x80000003
# and the backend sidecar can see Medium-integrity processes (QQ, Stardew) and write %TEMP%.
& icacls $out /setintegritylevel '(OI)(CI)Medium' /T /C /Q | Out-Null
foreach ($checkPath in @($finalExe, (Join-Path $out 'resources\backend\companionbot-backend\companionbot-backend.exe'))) {
    if (Test-Path $checkPath) {
        $aclText = (& icacls $checkPath | Out-String)
        if ($aclText -match 'Low Mandatory Level') {
            throw "Build failed integrity check: $checkPath has Low Mandatory Level (Electron will crash with 0x80000003)."
        }
    }
}

# Smoke-test the built CompanionBot.exe binary (ELECTRON_RUN_AS_NODE catches 0x80000003 without opening a window).
$prevRunAsNode = $env:ELECTRON_RUN_AS_NODE
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    $verOut = & $finalExe -v 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "CompanionBot.exe smoke check failed (exit=$LASTEXITCODE): $verOut"
    }
    Write-Host "== smoke check ok: CompanionBot.exe (Node $verOut, Medium integrity)"
} finally {
    if ($null -eq $prevRunAsNode) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
    else { $env:ELECTRON_RUN_AS_NODE = $prevRunAsNode }
}

$size = (Get-ChildItem $out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
Write-Host ("portable app: {0} ({1:N1} MB)" -f $out, $size)
