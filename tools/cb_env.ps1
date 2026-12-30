#requires -Version 5.1
<#
  Shared location resolver for the CompanionBot PowerShell scripts. Dot-source it:

      . (Join-Path $PSScriptRoot 'cb_env.ps1')            # scripts inside tools\
      . (Join-Path $PSScriptRoot 'tools\cb_env.ps1')      # scripts in the program root
      . (Join-Path $PSScriptRoot '..\tools\cb_env.ps1')   # scripts inside stardew\

  It mirrors control/paths.py: program dir (read-only), data dir (everything that
  belongs to the user) and external dirs (DSH profile, Steam game folder).
  No script may contain an absolute path of a particular machine.

  ASCII only: Windows PowerShell 5.1 misreads BOM-less UTF-8.
#>

function Expand-CbText([string]$Text, $Settings) {
    if (-not $Text) { return $Text }
    $map = @{
        'root'    = $Settings.Root
        'data'    = $Settings.Data
        'home'    = $env:USERPROFILE
        'appdata' = $env:APPDATA
        'temp'    = $env:TEMP
    }
    $Text = [regex]::Replace($Text, '\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}', { param($m) [Environment]::GetEnvironmentVariable($m.Groups[1].Value) })
    $Text = [regex]::Replace($Text, '\$\{([A-Za-z_][A-Za-z0-9_]*)\}', { param($m) if ($map.ContainsKey($m.Groups[1].Value)) { $map[$m.Groups[1].Value] } else { '' } })
    $Text = [Environment]::ExpandEnvironmentVariables($Text)
    return $Text
}

function Test-CbPath([string]$Path) {
    return (-not [string]::IsNullOrWhiteSpace($Path)) -and (Test-Path -LiteralPath $Path -PathType Leaf)
}

<#
  Build the settings. `-Root` is the program dir; when omitted it comes from
  COMPANIONBOT_ROOT, else from the folder that contains tools\cb_env.ps1.
#>
function Get-CbSettings([string]$Root = '') {
    if (-not $Root) { $Root = $env:COMPANIONBOT_ROOT }
    if (-not $Root) {
        $helper = $MyInvocation.MyCommand.Path
        if ($helper) { $Root = Split-Path -Parent (Split-Path -Parent $helper) }
    }
    if (-not $Root) { $Root = (Get-Location).Path }
    $Root = [IO.Path]::GetFullPath($Root)

    $config = $null
    $candidates = @()
    if ($env:COMPANIONBOT_CONFIG) { $candidates += $env:COMPANIONBOT_CONFIG }
    if ($env:COMPANIONBOT_DATA) {
        $candidates += (Join-Path $env:COMPANIONBOT_DATA 'config.json')
    } elseif (Test-Path -LiteralPath (Join-Path $Root 'data') -PathType Container) {
        $candidates += (Join-Path $Root 'data\config.json')
    } elseif ($env:APPDATA) {
        $candidates += (Join-Path $env:APPDATA 'CompanionBot\config.json')
    }
    $candidates += (Join-Path $Root 'control\config.json')
    $configPath = $null
    foreach ($candidate in $candidates) {
        if (Test-CbPath $candidate) { $configPath = [IO.Path]::GetFullPath($candidate); break }
    }
    if ($configPath) {
        try { $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $config = $null }
    }

    $data = $env:COMPANIONBOT_DATA
    $flat = $false
    if (-not $data -and $configPath -and ($configPath -eq [IO.Path]::GetFullPath((Join-Path $Root 'control\config.json'))) -and -not ($config -and $config.dataDir)) {
        # Not migrated yet: the config sits in the program dir, state is laid out flat around it.
        $flat = $true
    }
    if ($flat) { $data = $Root }
    if (-not $data -and $config -and $config.dataDir) { $data = Expand-CbText ([string]$config.dataDir) @{ Root = $Root; Data = $Root } }
    if (-not $data -and (Test-Path -LiteralPath (Join-Path $Root 'data') -PathType Container)) { $data = Join-Path $Root 'data' }
    if (-not $data) {
        $base = $env:APPDATA
        if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Roaming' }
        $data = Join-Path $base 'CompanionBot'
    }
    $data = [IO.Path]::GetFullPath($data)

    $settings = @{ Root = $Root; Data = $data; ConfigPath = $configPath; Config = $config }
    $settings.LogDir = Resolve-CbPath $settings 'logs' (Join-Path $data 'logs')
    $settings.GameDir = [string]$config.gameDir
    if (-not $settings.GameDir) {
        $pf = ${env:ProgramFiles(x86)}
        if (-not $pf) {
            $drive = $env:SystemDrive
            if (-not $drive) { $drive = 'C:' }
            $pf = Join-Path $drive 'Program Files (x86)'
        }
        $settings.GameDir = Join-Path $pf 'Steam\steamapps\common\Stardew Valley'
    }
    $settings.GameDir = [IO.Path]::GetFullPath((Expand-CbText $settings.GameDir $settings))
    $settings.BridgeDir = Join-Path $settings.GameDir 'Mods\StardewMCPBridge'
    $settings.CompanionConfig = Resolve-CbPath $settings 'companion' (Join-Path $data 'companion.json')
    $settings.PetDir = Resolve-CbPath $settings 'pet' (Join-Path $data 'pet')
    $settings.Workspace = Resolve-CbPath $settings 'workspace' (Join-Path $data 'workspace')
    $settings.BackupDir = Resolve-CbPath $settings 'backup' (Join-Path $data 'backup')
    $legacyCompanion = Join-Path $Root 'qq\gateway_config.json'
    if ($flat -and -not (Test-CbPath $settings.CompanionConfig) -and (Test-CbPath $legacyCompanion)) {
        $settings.CompanionConfig = $legacyCompanion
    }
    # SnowLuma WebUI credentials belong to the user, not to the program dir.
    $settings.QqSecretsDir = Resolve-CbPath $settings 'qq_secrets' (Join-Path $data 'qq')
    if ($flat -and -not (Test-Path -LiteralPath $settings.QqSecretsDir -PathType Container) -and (Test-Path -LiteralPath (Join-Path $Root 'qq') -PathType Container)) {
        $settings.QqSecretsDir = Join-Path $Root 'qq'
    }

    $settings.Python = [string]$config.python
    if (-not $settings.Python) { $settings.Python = 'python.exe' }
    $settings.Node = [string]$config.node
    if (-not $settings.Node) { $settings.Node = 'node.exe' }
    $settings.Powershell = [string]$config.powershell
    if (-not $settings.Powershell) { $settings.Powershell = 'powershell.exe' }
    $settings.DshCommand = [string]$config.dshCommand
    if (-not $settings.DshCommand) {
        $onPath = Get-Command 'dsh.cmd' -ErrorAction SilentlyContinue
        if ($onPath) { $settings.DshCommand = $onPath.Source } else { $settings.DshCommand = 'dsh.cmd' }
    }
    return $settings
}

<#
  A location by logical name. `paths.<name>` in config.json overrides the default
  and may use ${root} / ${data} / ${home} / ${appdata} / ${temp} / ${env:NAME}.
#>
function Resolve-CbPath($Settings, [string]$Name, [string]$Default) {
    $value = $null
    if ($Settings.Config -and $Settings.Config.paths) { $value = [string]($Settings.Config.paths.$Name) }
    if ([string]::IsNullOrWhiteSpace($value)) { $value = $Default }
    $value = Expand-CbText $value $Settings
    if (-not [IO.Path]::IsPathRooted($value)) { $value = Join-Path $Settings.Data $value }
    return [IO.Path]::GetFullPath($value)
}

<#
  DSH names a workspace after its directory: separators collapse to '-', the
  characters [A-Za-z0-9._-] stay, anything else becomes '~' + 4 hex digits, then
  the result is wrapped in '--'. Sessions live in
  %USERPROFILE%\.dsh\sessions\<key>\ and memory in fish-memory\ws_<key>.json.
  Keep this byte-identical to control/paths.py::workspace_dir_name.
#>
function Get-CbWorkspaceKey([string]$Path) {
    if (-not $Path) { return '' }
    $text = $Path.Trim()
    if ($text -match '^--.*--$') { return $text }
    $sb = New-Object System.Text.StringBuilder
    $sepRun = $false
    foreach ($ch in $text.ToCharArray()) {
        if ($ch -eq '/' -or $ch -eq '\' -or $ch -eq ':') {
            if (-not $sepRun) { [void]$sb.Append('-') }
            $sepRun = $true
        } elseif ($ch -ne '~' -and ($ch -match '[A-Za-z0-9._-]')) {
            [void]$sb.Append($ch)
            $sepRun = $false
        } else {
            [void]$sb.Append('~' + ('{0:X4}' -f [int]$ch))
            $sepRun = $false
        }
    }
    $readable = ($sb.ToString() -replace '^-+', '')
    if (-not $readable) { $readable = 'root' }
    if ($readable.Length -gt 251) { $readable = $readable.Substring(0, 251) }
    return '--' + $readable + '--'
}

# The companion's own settings (QQ numbers, voice), merged from the three files that
# replaced the single companion.json: qq.json / voice.json / brain.json. The OneBot
# token comes from secrets.json. Returns $null when nothing is set up yet.
function Get-CbCompanionConfig($Settings) {
    $merged = @{}
    foreach ($name in @('qq.json', 'voice.json', 'brain.json')) {
        $path = Join-Path $Settings.Data $name
        if (-not (Test-CbPath $path)) { continue }
        try {
            $part = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($prop in $part.PSObject.Properties) { $merged[$prop.Name] = $prop.Value }
        } catch { }
    }
    if ($merged.Count -eq 0 -and (Test-CbPath $Settings.CompanionConfig)) {
        try {
            $legacy = Get-Content -LiteralPath $Settings.CompanionConfig -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($prop in $legacy.PSObject.Properties) { $merged[$prop.Name] = $prop.Value }
        } catch { }
    }
    $secretsPath = Join-Path $Settings.Data 'secrets.json'
    if (Test-CbPath $secretsPath) {
        try {
            $secrets = Get-Content -LiteralPath $secretsPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($secrets.QQ_ONEBOT_TOKEN) { $merged['onebot_token'] = [string]$secrets.QQ_ONEBOT_TOKEN }
        } catch { }
    }
    if ($merged.Count -eq 0) { return $null }
    return [pscustomobject]$merged
}

<#
  The QQ account the companion runs on (first entry of bot_uins). Scripts that
  guard or attach the account must take it from here, never from a literal.
#>
function Get-CbBotUin($Settings) {
    $cfg = Get-CbCompanionConfig $Settings
    if ($cfg -and $cfg.bot_uins) { foreach ($uin in @($cfg.bot_uins)) { if ("$uin") { return "$uin" } } }
    if ($env:COMPANIONBOT_BOT_UIN) { return $env:COMPANIONBOT_BOT_UIN }
    return ''
}
