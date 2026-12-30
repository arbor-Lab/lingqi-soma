$ErrorActionPreference = 'Continue'
$tok = if ($env:ONEBOT_TOKEN) { $env:ONEBOT_TOKEN } else { 'your-onebot-token' }
$h = @{ 'Authorization' = "Bearer $tok"; 'Content-Type' = 'application/json' }
function OB($path, $body) {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:3000$path" -Method Post -Headers $h -Body ($body | ConvertTo-Json -Compress) -TimeoutSec 20
    return $r.Content
  } catch { return ("ERR: " + $_.Exception.Message + " " + $_.ErrorDetails.Message) }
}
Write-Host "---- get_login_info ----"
OB '/get_login_info' @{}
Write-Host "---- get_friend_list ----"
OB '/get_friend_list' @{}
Write-Host "---- get_group_list ----"
OB '/get_group_list' @{}
Write-Host "---- 不带 token 访问 ----"
try { (Invoke-WebRequest -Uri 'http://127.0.0.1:3000/get_login_info' -Method Post -Body '{}' -ContentType 'application/json' -TimeoutSec 10).Content } catch { "ERR(预期失败): " + $_.Exception.Message }
