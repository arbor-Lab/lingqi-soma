# 把前三条参考音频注册成 Breeze 常驻音色（jining_calm / jining_steady / jining_quiet）
# 运行前先关掉 CS2 —— Breeze 走 Vulkan，开着游戏会抢显卡
$ErrorActionPreference = 'Stop'

if (Get-Process cs2 -ErrorAction SilentlyContinue) {
  Write-Host 'CS2 正在运行，先关掉再来。' -ForegroundColor Yellow
  exit 1
}

$base = 'http://127.0.0.1:8080'
try {
  Invoke-RestMethod "$base/v1/voices" -TimeoutSec 5 | Out-Null
} catch {
  Write-Host 'Breeze 没起，先跑程序目录里的 start_breeze.ps1' -ForegroundColor Yellow
  exit 1
}

. (Join-Path $PSScriptRoot 'cb_env.ps1')
$s = Get-CbSettings
$root = Join-Path $s.Root 'models\voices\pack'
$cands = @(
  @{ wav = 'cand_01_yuri_calm.wav';   name = 'jining_calm';   desc = '20岁女生，清冷；中低音、句尾平，把朗读腔压住' },
  @{ wav = 'cand_02_yuri_steady.wav'; name = 'jining_steady'; desc = '20岁女生，语速稳、起伏最小，适合日常短句' },
  @{ wav = 'cand_03_yuri_quiet.wav';  name = 'jining_quiet';  desc = '20岁女生，低声、敷衍、懒得解释' }
)

foreach ($c in $cands) {
  $wav = Join-Path $root $c.wav
  if (-not (Test-Path $wav)) { Write-Host "缺少 $wav" -ForegroundColor Red; continue }
  $ref = (Get-Content ($wav -replace '\.wav$', '.txt') -Raw).Trim()
  $form = @{
    ref_audio   = Get-Item $wav
    ref_text    = $ref
    name        = $c.name
    description = $c.desc
  }
  try {
    $r = Invoke-RestMethod -Method Post -Uri "$base/v1/voices" -Form $form -TimeoutSec 180
    "$($c.name) -> id=$($r.id)  $($r.seconds)s  saved=$($r.saved)"
  } catch {
    "$($c.name) 注册失败: $($_.Exception.Message)"
  }
}

Write-Host ''
Write-Host '=== 当前音色列表 ===' -ForegroundColor Cyan
Invoke-RestMethod "$base/v1/voices" -TimeoutSec 10 | ConvertTo-Json -Depth 4
Write-Host ''
Write-Host "选定后把数据目录里 companion.json 的 voice_id 改成对应 id（默认 jining_calm）" -ForegroundColor Cyan
