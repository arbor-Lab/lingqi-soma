<#
  control\shoot.ps1 - capture the CompanionBot control panel to a PNG.

  Purpose: give every frontend change a before/after baseline, so a visual
  diff is one command away instead of manual screenshots.

  Usage:
    .\shoot.ps1 -Label before
    .\shoot.ps1 -Label after -Tall
    .\shoot.ps1 -Label after -Compare before
    .\shoot.ps1 -Label before -Width 1600 -Height 1000

  Output: control\shots\<label>.png

  ASCII only on purpose: Windows PowerShell 5.1 misreads BOM-less UTF-8
  (same reason start_control.ps1 is ASCII only).

  Why Edge headless instead of Playwright: zero install, Edge is already here.
  Do NOT add --virtual-time-budget when using --screenshot on Edge 158 - the
  combination exits 0 but writes no file. Plain --screenshot works.
#>
[CmdletBinding()]
param(
    [string]$Label = (Get-Date -Format 'yyyyMMdd-HHmm'),
    [int]$Port = 8123,
    [int]$Width = 1360,
    [int]$Height = 900,
    [switch]$Tall,
    [string]$Compare,          # earlier label; opens a side-by-side review page
    [switch]$Open,             # open the captured PNG after writing it
    [switch]$NoStart           # do not try to start the panel if it is down
)

$ErrorActionPreference = 'Stop'

$here = $PSScriptRoot
$root = Split-Path -Parent $here
$shots = Join-Path $here 'shots'
if (-not (Test-Path -LiteralPath $shots)) { New-Item -ItemType Directory -Path $shots | Out-Null }
if ($Tall) { $Height = 2600 }

$url = "http://127.0.0.1:$Port/"
$outFile = Join-Path $shots ("{0}.png" -f $Label)
$marker = 'cb-shoot-' + ([guid]::NewGuid().ToString('N').Substring(0, 8))
$profile = Join-Path $env:TEMP $marker

function Test-Panel {
    try {
        $r = Invoke-RestMethod -Uri ($url + 'api/ping') -TimeoutSec 2
        return [bool]$r.ok
    } catch { return $false }
}

function Stop-ShotEdge {
    Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like "*$marker*" } |
        ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }
}

# ---- 1. panel must be up, otherwise we would screenshot a connection error page
if (-not (Test-Panel)) {
    if ($NoStart) {
        Write-Host ("panel is down on port {0} and -NoStart was given" -f $Port) -ForegroundColor Red
        exit 1
    }
    Write-Host ("panel is down on port {0}, starting it..." -f $Port) -ForegroundColor Yellow
    $starter = Join-Path $here 'start_control.ps1'
    if (-not (Test-Path -LiteralPath $starter)) {
        Write-Host 'control\start_control.ps1 not found, cannot start the panel' -ForegroundColor Red
        exit 1
    }
    Start-Process -FilePath 'powershell.exe' `
        -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $starter, '-NoOpen') `
        -WindowStyle Hidden | Out-Null
    $up = $false
    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 700
        if (Test-Panel) { $up = $true; break }
    }
    if (-not $up) {
        Write-Host 'panel did not come up within ~15s, aborting' -ForegroundColor Red
        exit 1
    }
}

# ---- 2. locate Edge
$edge = $null
foreach ($p in @(
        (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe'),
        (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\Application\msedge.exe'))) {
    if ($p -and (Test-Path -LiteralPath $p)) { $edge = $p; break }
}
if (-not $edge) {
    Write-Host 'msedge.exe not found; install Edge or use Playwright instead' -ForegroundColor Red
    exit 1
}

# ---- 3. capture
if (Test-Path -LiteralPath $outFile) { Remove-Item -LiteralPath $outFile -Force }

$edgeArgs = @(
    '--headless=new'
    '--disable-gpu'
    '--hide-scrollbars'
    '--no-first-run'
    '--no-default-browser-check'
    '--disable-extensions'
    "--user-data-dir=$profile"
    "--window-size=$Width,$Height"
    "--screenshot=$outFile"
    $url
)

$proc = Start-Process -FilePath $edge -ArgumentList $edgeArgs -PassThru -WindowStyle Hidden
$written = $false
for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 600
    if (Test-Path -LiteralPath $outFile) {
        $size = (Get-Item -LiteralPath $outFile).Length
        if ($size -gt 0) { $written = $true; break }
    }
    if ($proc.HasExited -and $i -gt 4) { break }
}
if (-not $proc.HasExited) { try { Stop-Process -Id $proc.Id -Force -ErrorAction Stop } catch {} }
Stop-ShotEdge
Remove-Item -LiteralPath $profile -Recurse -Force -ErrorAction SilentlyContinue

if (-not $written) {
    Write-Host 'screenshot was not produced' -ForegroundColor Red
    Write-Host 'known cause: --virtual-time-budget added alongside --screenshot on Edge 158' -ForegroundColor Yellow
    exit 1
}

$kb = [math]::Round((Get-Item -LiteralPath $outFile).Length / 1KB, 1)
Write-Host ("saved: {0}  ({1} KB, {2}x{3})" -f $outFile, $kb, $Width, $Height) -ForegroundColor Green

# ---- 4. optional side-by-side review page
if ($Compare) {
    $before = Join-Path $shots ("{0}.png" -f $Compare)
    if (-not (Test-Path -LiteralPath $before)) {
        Write-Host ("compare target missing: {0}" -f $before) -ForegroundColor Yellow
    } else {
        $html = Join-Path $env:TEMP 'cb-compare.html'
        $bp = ([uri]$before).AbsoluteUri
        $ap = ([uri]$outFile).AbsoluteUri
        $body = @"
<!doctype html><meta charset="utf-8"><title>before / after</title>
<style>
 body{margin:0;background:#141414;color:#ddd;font:13px/1.5 "Segoe UI","Microsoft YaHei",sans-serif}
 header{padding:10px 16px;border-bottom:1px solid #333}
 .wrap{display:flex;gap:16px;padding:16px;align-items:flex-start}
 figure{margin:0;flex:1;min-width:0}
 figcaption{padding:4px 0 8px;color:#8ab4f8}
 img{width:100%;height:auto;display:block;border:1px solid #333;background:#fff}
</style>
<header>$Compare (before) &nbsp;&rarr;&nbsp; $Label (after)</header>
<div class="wrap">
 <figure><figcaption>before - $Compare</figcaption><img src="$bp"></figure>
 <figure><figcaption>after - $Label</figcaption><img src="$ap"></figure>
</div>
"@
        Set-Content -LiteralPath $html -Value $body -Encoding utf8
        Start-Process -FilePath $edge -ArgumentList @("--app=$html", '--window-size=1800,1100') | Out-Null
        Write-Host ("compare page opened: {0}" -f $html) -ForegroundColor Green
    }
}

if ($Open) { Start-Process -FilePath $outFile | Out-Null }
