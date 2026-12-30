#requires -Version 5.1
<#
  One-shot health report for the pet stack: ports, session id, relationship level,
  last outgoing QQ line and the tail of the channel log. ASCII only.
#>
param(
    [string]$Root = '',
    [int]$Port = 6710
)

. (Join-Path $PSScriptRoot 'cb_env.ps1')
$s = Get-CbSettings $Root
$logDir = $s.LogDir
$statePath = Join-Path $s.PetDir 'pet-state.json'

function Probe([string]$url) {
    try {
        $r = Invoke-WebRequest -Uri $url -TimeoutSec 3 -UseBasicParsing
        return [pscustomobject]@{ Ok = $true; Status = $r.StatusCode; Body = $r.Content }
    } catch {
        if ($_.Exception.Response -ne $null) {
            return [pscustomobject]@{ Ok = $true; Status = [int]$_.Exception.Response.StatusCode; Body = '' }
        }
        return [pscustomobject]@{ Ok = $false; Status = 0; Body = $_.Exception.Message }
    }
}

Write-Host '--- ports ---'
$guiUrl = $null
$hostLog = Join-Path $logDir 'pet_host.out.log'
if (Test-Path -LiteralPath $hostLog) {
    $line = Select-String -LiteralPath $hostLog -Pattern 'dsh web: http' | Select-Object -Last 1
    if ($line) { $guiUrl = ($line.Line -split 'dsh web: ')[1].Trim() }
}

foreach ($p in 8080, 8090, 6710, 1120, 3000, 5099) {
    $target = if ($p -eq 1120 -and $guiUrl) { $guiUrl } else { "http://127.0.0.1:$p/" }
    $r = Probe $target
    Write-Host ("{0,-6} {1}" -f $p, $(if ($r.Ok) { 'UP' } else { 'down' }))
}

Write-Host ''
Write-Host '--- pet channel ---'
$health = Probe "http://127.0.0.1:$Port/health"
if ($health.Ok) {
    Write-Host $health.Body
} else {
    Write-Host ("unreachable: " + $health.Body)
}

Write-Host ''
Write-Host '--- relationship state ---'
if (Test-Path -LiteralPath $statePath) {
    Get-Content -LiteralPath $statePath -Raw
} else {
    Write-Host "(not created yet: $statePath)"
}

Write-Host ''
Write-Host '--- pet_qq.log (last 15) ---'
$log = Join-Path $logDir 'pet_qq.log'
if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Encoding UTF8 -Tail 15 } else { Write-Host '(no log yet)' }
