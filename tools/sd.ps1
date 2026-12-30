# sd.ps1 -- fire one action into the Stardew MCP Bridge mod and print the result.
# Usage:  & tools\sd.ps1 -Action '{"actionType":"probe_look"}'
#         & tools\sd.ps1 -Action '{"actionType":"give_item","id":"472","count":5}' -Wait 8
#         & ... -Mode state     # print a compact game state instead of lastResult
#         & ... -Mode inventory
param(
  [Parameter(Mandatory = $true)][string]$Action,
  [int]$Wait = 6,
  [ValidateSet('result', 'state', 'inventory', 'tile', 'scan')][string]$Mode = 'result'
)

. (Join-Path $PSScriptRoot 'cb_env.ps1')
$s = Get-CbSettings
$mcpPort = 8096
if ($s.Config -and $s.Config.ports -and $s.Config.ports.stardewMcp) { $mcpPort = [int]$s.Config.ports.stardewMcp }
$actionDir = Join-Path $s.BridgeDir 'actions'
$file = Join-Path $actionDir ('act-' + (Get-Date -Format 'HHmmssfff') + '.json')
[System.IO.File]::WriteAllText($file, $Action, [System.Text.UTF8Encoding]::new($false))
Start-Sleep -Seconds $Wait

$body = @{ name = 'stardew_get_state'; arguments = @{} } | ConvertTo-Json -Depth 5
$r = Invoke-RestMethod -Uri "http://127.0.0.1:$mcpPort/call" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 60
$st = ($r.text | ConvertFrom-Json)

switch ($Mode) {
  'result' { $st.lastResult.detail }
  'state' {
    "day=$($st.day) $($st.season) time=$($st.time) weather=$($st.weather) loc=$($st.location)"
    "player=$($st.player.name) money=$($st.player.money) stamina=$($st.player.stamina) hp=$($st.player.health) pos=$($st.player.position.x),$($st.player.position.y)"
  }
  'inventory' { $st.companions[0].inventory | ForEach-Object { "$($_.name) x$($_.stack) $($_.qualifiedId)" } }
  'tile' { $st.companions[0].surroundings.tiles | ForEach-Object { "$($_.x),$($_.y) pass=$($_.passable) obj=$($_.obj) crop=$($_.crop) ready=$($_.cropReady) water=$($_.water)" } }
  'scan' { $st.companions[0].surroundings | ConvertTo-Json -Depth 4 }
}
