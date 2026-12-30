# Test: launch Stardew without any console window, stdout/stderr into log files.
# ASCII only (PS 5.1).
param(
    [string]$Game = '',
    [string]$Root = ''
)
. (Join-Path $PSScriptRoot '..\tools\cb_env.ps1')
$s = Get-CbSettings $Root
if (-not $Game) { $Game = $s.GameDir }
$outLog = Join-Path $s.LogDir 'stardew_smapi.out.log'
$errLog = Join-Path $s.LogDir 'stardew_smapi.err.log'
$exe = Join-Path $Game 'StardewModdingAPI.exe'

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$psi.FileName = "$env:SystemRoot\System32\cmd.exe"
$psi.Arguments = '/c ""' + $exe + '" > "' + $outLog + '" 2> "' + $errLog + '""'
$psi.WorkingDirectory = $Game
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$p = [System.Diagnostics.Process]::Start($psi)
Write-Host ("cmd pid=" + $p.Id)

Start-Sleep -Seconds 30
$game = Get-Process StardewModdingAPI -ErrorAction SilentlyContinue | Select-Object -First 1
if ($game) {
    Write-Host ("game pid=" + $game.Id + " hwnd=" + $game.MainWindowHandle + " title=" + $game.MainWindowTitle)
} else {
    Write-Host 'game NOT running'
}
if (Test-Path $outLog) {
    $len = (Get-Item $outLog).Length
    Write-Host ("log bytes=" + $len)
    Get-Content $outLog -Encoding UTF8 -Tail 3
}
