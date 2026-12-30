$ErrorActionPreference='Stop'
$base='http://127.0.0.1:8096'
function Call($toolName, $toolArgs) {
  $body = @{ name=$toolName; arguments=$toolArgs } | ConvertTo-Json -Compress -Depth 6
  $r = Invoke-RestMethod "$base/call" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 90
  Write-Host ("### {0}  ok={1} {2}ms" -f $toolName, $r.ok, $r.ms)
  if ($r.text) { Write-Host $r.text }
  return $r
}

Write-Host "===== 1) 生成伙伴 ====="
Call 'stardew_spawn' @{} | Out-Null
Start-Sleep -Seconds 2

Write-Host "===== 2) 查状态 ====="
$st = Call 'stardew_get_companion_state' @{ companion='Companion1' }

Write-Host "===== 3) 切到 player 模式（AI 直接控制）====="
Call 'stardew_set_mode' @{ target='Companion1'; mode='player' } | Out-Null
Start-Sleep -Seconds 2

Write-Host "===== 4) 解析当前位置 ====="
$obj = $null
try { $obj = $st.text | ConvertFrom-Json } catch {}
if ($obj) {
  $cx = $obj.companion.position.x
  $cy = $obj.companion.position.y
  Write-Host ("伙伴当前: x={0} y={1}  位置={2}" -f $cx, $cy, $obj.companion.location)
  $tx = [int]([math]::Floor($cx / 64)) + 3
  $ty = [int]([math]::Floor($cy / 64))
  Write-Host ("目标瓦片: {0},{1}" -f $tx, $ty)

  Write-Host "===== 5) 走到目标瓦片 ====="
  Call 'stardew_move_to' @{ companion='Companion1'; x=$tx; y=$ty } | Out-Null
  Start-Sleep -Seconds 3

  Write-Host "===== 6) 复查位置（是否真的移动了）====="
  Call 'stardew_get_companion_state' @{ companion='Companion1' } | Out-Null
} else {
  Write-Host "无法解析 companion 状态，原始文本见上"
}
