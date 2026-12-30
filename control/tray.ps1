param(
    [string]$Url = 'http://127.0.0.1:8123/',
    [string]$TokenFile = '',
    [string]$Edge = '',
    [string]$Icon = ''
)
# CompanionBot system-tray helper. Keep this file UTF-8 with BOM: Windows PowerShell 5.1
# needs the BOM for the Chinese menu labels.
$ErrorActionPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$root = Split-Path -Parent $here
$log = Join-Path (Join-Path $root 'logs') 'tray.log'

function Write-TrayLog([string]$Message) {
    $line = ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message)
    Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\CompanionBotTray', [ref]$createdNew)
if (-not $createdNew) { return }
Write-TrayLog 'tray started'

$notify = New-Object System.Windows.Forms.NotifyIcon
$notify.Text = 'CompanionBot'
if ($Icon -and (Test-Path -LiteralPath $Icon)) {
    try {
        $notify.Icon = New-Object System.Drawing.Icon($Icon)
    } catch {
        Write-TrayLog ('icon failed: ' + $_.Exception.Message)
    }
}
if (-not $notify.Icon) { $notify.Icon = [System.Drawing.SystemIcons]::Application }
$notify.Visible = $true
$notify.ShowBalloonTip(3000, 'CompanionBot', '面板会在后台运行；关闭窗口后双击托盘图标可重新打开。', [System.Windows.Forms.ToolTipIcon]::Info)

function Open-Url([string]$Target) {
    try {
        if ($Edge -and (Test-Path -LiteralPath $Edge)) {
            Start-Process -FilePath $Edge -ArgumentList @("--app=$Target", '--window-size=1360,900') | Out-Null
        } else {
            Start-Process $Target | Out-Null
        }
    } catch {
        Write-TrayLog ('open failed: ' + $_.Exception.Message)
    }
}

function Stop-Panel {
    try {
        if (-not $TokenFile -or -not (Test-Path -LiteralPath $TokenFile)) { throw 'token file missing' }
        $token = (Get-Content -LiteralPath $TokenFile -Raw).Trim()
        $headers = @{ 'X-Control-Token' = $token }
        $body = '{"confirm":"QUIT"}'
        Invoke-RestMethod -Uri ($Url + 'api/shutdown') -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 5 | Out-Null
        $notify.ShowBalloonTip(2500, 'CompanionBot', '正在停止面板和托管进程…', [System.Windows.Forms.ToolTipIcon]::Info)
        Start-Sleep -Seconds 2
        $notify.Visible = $false
        [System.Windows.Forms.Application]::Exit()
    } catch {
        $notify.ShowBalloonTip(3500, 'CompanionBot', ('停止失败：' + $_.Exception.Message), [System.Windows.Forms.ToolTipIcon]::Warning)
        Write-TrayLog ('stop failed: ' + $_.Exception.Message)
    }
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('打开 CompanionBot')
$open.add_Click({ Open-Url $Url })
$terminal = $menu.Items.Add('打开终端')
$terminal.add_Click({ Open-Url ($Url + '#logs') })
$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) | Out-Null
$exit = $menu.Items.Add('退出并停止全部')
$exit.add_Click({ Stop-Panel })
$notify.ContextMenuStrip = $menu
$notify.add_DoubleClick({ Open-Url $Url })

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 4000
$timer.add_Tick({
    try {
        $r = Invoke-RestMethod -Uri ($Url + 'api/ping') -TimeoutSec 2
        if (-not $r.ok) { throw 'panel down' }
    } catch {
        $timer.Stop()
        $notify.Visible = $false
        [System.Windows.Forms.Application]::Exit()
    }
})
$timer.Start()
Write-TrayLog ('watching ' + $Url)

[System.Windows.Forms.Application]::Run()

$timer.Stop()
$notify.Visible = $false
$notify.Dispose()
try { $mutex.ReleaseMutex() } catch { }
if ($mutex) { $mutex.Dispose() }
Write-TrayLog 'tray stopped'
