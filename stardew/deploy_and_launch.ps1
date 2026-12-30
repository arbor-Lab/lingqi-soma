# 关掉游戏后运行：部署新 dll + 重启 SMAPI（带日志重定向）
# 游戏目录与日志目录来自配置（tools\cb_env.ps1），脚本里不写死路径。
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\tools\cb_env.ps1')
$s = Get-CbSettings
$game = $s.GameDir
$stage = Join-Path $s.Root 'stardew\server_mods\staged'
$outLog = Join-Path $s.LogDir 'stardew_smapi.out.log'
$errLog = Join-Path $s.LogDir 'stardew_smapi.err.log'
New-Item -ItemType Directory -Force -Path $s.LogDir | Out-Null

$proc = Get-Process StardewModdingAPI -ErrorAction SilentlyContinue
if ($proc) {
    Write-Host "游戏还在跑 (pid $($proc.Id))，先关掉再运行本脚本。"
    exit 1
}

$dst = Join-Path $game 'Mods\StardewMCPBridge\StardewMCPBridge.dll'
Copy-Item (Join-Path $stage 'StardewMCPBridge.dll') $dst -Force
Write-Host "已部署新 bridge dll -> $dst"

# Launch detached from the caller (WMI owns the process) so the game survives the
# launching shell/job ending, while cmd still redirects stdout/stderr to our logs.
$gameExe = Join-Path $game 'StardewModdingAPI.exe'
$launch = 'cmd.exe /c ""' + $gameExe + '" > "' + $outLog + '" 2> "' + $errLog + '""'
$created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $launch; CurrentDirectory = $game }
if ($created.ReturnValue -ne 0) { Write-Host ("WMI launch failed: " + $created.ReturnValue) }
Write-Host "SMAPI 已启动，日志: $outLog"
# console window kept visible: hiding it via a child PowerShell could hang the launcher
Start-Sleep -Seconds 12
Write-Host "===== 启动日志（mod 加载部分） ====="
Get-Content $outLog -ErrorAction SilentlyContinue | Select-String -Pattern 'Loading mods|Always On Server|AutoHideHost|Auto Load Farm|Skill Level Guard|Stardew MCP Bridge|Bridge online|ERROR|TRACE' | Select-Object -Last 25 | ForEach-Object { $_.Line }
