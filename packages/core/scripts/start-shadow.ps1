#requires -Version 5.1
<#
  Shadow-mode launcher for CompanionBot Node/TS Core (127.0.0.1:6711 by default).
  Does NOT touch production ports 8123 / 6710 or modify user config.json.
#>
param(
    [int]$Port = 6711,
    [string]$DataDir = '',
    [string]$ConfigDir = '',
    [string]$Persona = '',
    [int]$MaxTokens = 0
)

$node = Join-Path $env:LOCALAPPDATA 'Programs\Strata\node\node.exe'
if (-not (Test-Path $node)) {
    throw "Node binary not found at: $node"
}

$cli = Join-Path $PSScriptRoot '..\dist\cli.js'
if (-not (Test-Path $cli)) {
    throw "Compiled CLI not found at: $cli (run tsc build first)"
}

$argsList = @(
    '--max-old-space-size=256',
    '--v8-pool-size=1',
    $cli,
    '--port', [string]$Port
)
if ($DataDir) { $argsList += @('--data-dir', $DataDir) }
if ($ConfigDir) { $argsList += @('--config-dir', $ConfigDir) }
if ($Persona) { $argsList += @('--persona', $Persona) }
if ($MaxTokens -gt 0) { $argsList += @('--max-tokens', [string]$MaxTokens) }

& $node @argsList
exit $LASTEXITCODE
