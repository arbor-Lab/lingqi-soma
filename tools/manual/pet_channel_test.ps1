#requires -Version 5.1
<#
  Dry-run acceptance test for the companion QQ channel (no real QQ traffic).
  Injects OneBot v11 events into the local /event endpoint and checks filtering,
  de-duplication and that a master message produced 1-3 outgoing lines.
  ASCII only: Windows PowerShell 5.1 misreads BOM-less UTF-8.
#>
param(
    [string]$Base = 'http://127.0.0.1:6710',
    [int]$WaitSeconds = 180,
    [long]$MasterUin = 0,
    [long]$BotUin = 0,
    [switch]$ExpectVoice
)

$ErrorActionPreference = 'Stop'
$failures = 0

# Account numbers are the user's private settings: read them from companion.json.
. (Join-Path $PSScriptRoot '..\tools\cb_env.ps1')
$s = Get-CbSettings
if (-not $BotUin) { $BotUin = [long](Get-CbBotUin $s) }
if (-not $MasterUin) {
    $cc = Get-CbCompanionConfig $s
    if ($cc -and $cc.master_uins) { $MasterUin = [long](@($cc.master_uins)[0]) }
}
if (-not $MasterUin -or -not $BotUin) {
    Write-Host 'bot_uins / master_uins are not set in the companion config; nothing to test against.' -ForegroundColor Red
    exit 1
}

function Assert([bool]$cond, [string]$name, [string]$detail = '') {
    if ($cond) {
        Write-Host ("PASS  " + $name)
    } else {
        $script:failures++
        Write-Host ("FAIL  " + $name + "  " + $detail) -ForegroundColor Red
    }
}

function Send-Event([hashtable]$body) {
    $json = $body | ConvertTo-Json -Depth 8 -Compress
    return Invoke-RestMethod -Method Post -Uri "$Base/event" -ContentType 'application/json; charset=utf-8' -Body $json -TimeoutSec 20
}

function New-Private([long]$uid, [string]$text, [long]$mid) {
    return @{
        post_type = 'message'; message_type = 'private'; self_id = $BotUin; user_id = $uid
        message_id = $mid; sender = @{ nickname = 'Mumu' }
        message = @(@{ type = 'text'; data = @{ text = $text } })
    }
}

Write-Host "== companion channel dry-run test: $Base"
$health = Invoke-RestMethod -Uri "$Base/health" -TimeoutSec 10
Write-Host ("dryRun=" + $health.dryRun + " masters=" + ($health.masters -join ','))
Assert ($health.dryRun -eq $true) 'channel runs in dryRun mode (no real QQ send)'
Assert (($health.masters -join ',').Contains([string]$MasterUin)) 'master UIN configured'

$runTag = ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() % 1000000)
$idA = 900000 + $runTag
$idB = $idA + 1
$idC = $idA + 2

$r1 = Send-Event (New-Private $MasterUin 'hi, the lab network died again' $idA)
Assert ($r1.accepted -eq $true) 'master private message accepted' ($r1 | ConvertTo-Json -Compress)

$r2 = Send-Event (New-Private $MasterUin 'duplicate' $idA)
Assert ($r2.ignored -eq 'duplicate') 'duplicate message_id ignored' ($r2 | ConvertTo-Json -Compress)

$r3 = Send-Event (New-Private 123456789 'hello there' $idB)
Assert (($r3.stranger -eq $true) -or ($r3.ignored -eq 'stranger-silent')) 'stranger handled without a model turn' ($r3 | ConvertTo-Json -Compress)

$groupEvent = @{
    post_type = 'message'; message_type = 'group'; self_id = $BotUin; user_id = $MasterUin
    group_id = 999000111; message_id = $idC; sender = @{ nickname = 'Mumu' }
    message = @(@{ type = 'text'; data = @{ text = 'hi' } })
}
$r4 = Send-Event $groupEvent
Assert ($r4.ignored -eq 'group-not-addressed') 'group message without at is ignored' ($r4 | ConvertTo-Json -Compress)

Write-Host ''
Write-Host 'waiting for the model turn...'
$startedAt = Get-Date
$deadline = (Get-Date).AddSeconds($WaitSeconds)
$outgoing = $null
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 3
    try {
        $h = Invoke-RestMethod -Uri "$Base/health" -TimeoutSec 5
        $fresh = $false
        if ($h.lastOutgoing -and $h.lastOutgoing.at) {
            try { $fresh = ([datetime]$h.lastOutgoing.at) -gt $startedAt } catch { $fresh = $false }
        }
        if ($fresh -and $h.lastOutgoing.source -eq 'model' -and $h.lastOutgoing.lines -and $h.lastOutgoing.lines.Count -gt 0) {
            $outgoing = $h.lastOutgoing
            break
        }
    } catch {}
}

Assert ($null -ne $outgoing) "reply produced within $WaitSeconds s"
if ($outgoing) {
    Write-Host '      lines:'
    foreach ($line in $outgoing.lines) { Write-Host ('        - ' + $line) }
    Assert ($outgoing.lines.Count -ge 1 -and $outgoing.lines.Count -le 3) 'reply split into 1-3 lines'
    $tooLong = @($outgoing.lines | Where-Object { $_.Length -gt 42 })
    Assert ($tooLong.Count -eq 0) 'every line is 42 chars or shorter'
    Assert ($outgoing.quote -eq $true) 'first line carries the quote reply'
    if ($ExpectVoice) {
        Assert ([bool]$outgoing.voice) 'voice note produced'
        if ($outgoing.voice) {
            Assert (Test-Path -LiteralPath $outgoing.voice) 'voice file exists on disk'
            Write-Host ("      voice: " + $outgoing.voice + " (index " + $outgoing.voiceIndex + ")")
        }
    }
}

$stateFile = Join-Path $s.PetDir 'pet-state.json'
if (Test-Path -LiteralPath $stateFile) {
    $st = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
    Write-Host ("      state: session={0} level={1} turnsTotal={2}" -f $st.sessionId, $st.level, $st.turnsTotal)
    Assert ($st.turnsTotal -ge 1) 'turn counter advanced'
} else {
    Write-Host ("      (state file not found: $stateFile)")
}

Write-Host ''
if ($failures -eq 0) {
    Write-Host 'ALL PASS'
    exit 0
}
Write-Host ("$failures FAILURE(S)") -ForegroundColor Red
exit 1
