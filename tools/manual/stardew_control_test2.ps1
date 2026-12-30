$ErrorActionPreference='Stop'
$base='http://127.0.0.1:8096'
function Call($toolName, $toolArgs) {
  $body = @{ name=$toolName; arguments=$toolArgs } | ConvertTo-Json -Compress -Depth 6
  $r = Invoke-RestMethod "$base/call" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 90
  Write-Host ("### {0}  ok={1} {2}ms  {3}" -f $toolName, $r.ok, $r.ms, ($r.text -replace "`n",' ').Substring(0, [Math]::Min(120, ($r.text -replace "`n",' ').Length)))
  return $r
}
function PosOf($resp) {
  $o = $resp.text | ConvertFrom-Json
  return [pscustomobject]@{ tile_x=[int]$o.tile.x; tile_y=[int]$o.tile.y; loc=$o.location; mode=$o.mode }
}

Write-Host "===== 1) 传送到农场户外 ====="
Call 'stardew_warp_companion' @{ companion='Companion1'; location='Farm'; x=64; y=15 } | Out-Null
Start-Sleep -Seconds 2
$p1 = PosOf (Call 'stardew_get_companion_state' @{ companion='Companion1' })
Write-Host ("起点: {0},{1} @ {2}" -f $p1.tile_x, $p1.tile_y, $p1.loc)

Write-Host "===== 2) 向右走 4 格 ====="
$tx = $p1.tile_x + 4
$ty = $p1.tile_y
Call 'stardew_move_to' @{ companion='Companion1'; x=$tx; y=$ty } | Out-Null
Start-Sleep -Seconds 4

Write-Host "===== 3) 复查位移 ====="
$p2 = PosOf (Call 'stardew_get_companion_state' @{ companion='Companion1' })
Write-Host ("终点: {0},{1} @ {2}   目标 {3},{4}" -f $p2.tile_x, $p2.tile_y, $p2.loc, $tx, $ty)
if ($p2.tile_x -ne $p1.tile_x -or $p2.tile_y -ne $p1.tile_y) { Write-Host "结论: 角色确实移动了" } else { Write-Host "结论: 位置未变，需要排查" }

Write-Host "===== 4) 用锄头翻脚下这块地 ====="
$p3 = PosOf (Call 'stardew_get_companion_state' @{ companion='Companion1' })
Call 'stardew_use_tool' @{ companion='Companion1'; tool='hoe'; x=$p3.tile_x; y=$p3.tile_y } | Out-Null
Start-Sleep -Seconds 3

Write-Host "===== 5) 查周围的土是否被翻开 ====="
$sur = Call 'stardew_get_surroundings' @{ companion='Companion1' }
$so = $sur.text | ConvertFrom-Json
$hoed = $so.tiles | Where-Object { $_.terrain -ne $null -and $_.terrain -ne '' }
Write-Host ("有地形的瓦片数: " + @($hoed).Count)
$hoed | Select-Object -First 6 | ForEach-Object { "   tile {0},{1} terrain={2}" -f $_.x, $_.y, $_.terrain }
