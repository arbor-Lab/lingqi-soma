$ErrorActionPreference = 'Stop'
$base = 'http://127.0.0.1:11434'

$tools = @(
  @{ type='function'; function=@{ name='move_to'; description='把角色移动到地图坐标'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='till_soil'; description='用锄头翻一块地'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='water_crop'; description='给一块地浇水'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='plant_seed'; description='在已翻好的地上下种'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'}; seed=@{type='string'} }; required=@('x','y','seed') } } }
  @{ type='function'; function=@{ name='harvest'; description='收获成熟的作物'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='say'; description='对玩家说一句话'; parameters=@{ type='object'; properties=@{ text=@{type='string'} }; required=@('text') } } }
)

$system = @'
你是星露谷物语的农场执行器，只负责把主人一句中文翻译成按顺序执行的工具调用。

硬性规则：
1. 只输出工具调用，不写解释、不写计划、不写 Markdown。
2. 数量必须展开：指令里出现「N 格 / N 块 / 三行」这类数量，就必须生成 N 个对应调用，坐标按 +1 递增（水平方向改 x，垂直方向改 y），不得只生成一个。
3. 顺序必须显式：需要先靠近再操作时，第一个调用必须是 move_to。
4. 禁止编造数值。指令要求查询数据（金币、天气、库存、好感度）而工具列表里没有对应工具时，只能调用 say 说明「我查不到这个」，不得给出任何具体数字。
5. 禁止编造工具名，只能从给定工具里选。
6. 与干活无关的闲聊也只调用 say，一次一句，不超过 25 个字。
'@

$cases = @(
  @{ name='五格翻地'; text='把 60,20 往右五格都翻一下' },
  @{ name='查金币';   text='先别干活，告诉我现在农场还剩多少金币' },
  @{ name='三行下种'; text='把那三行地翻好，种上防风草' },
  @{ name='浇水';     text='土干了，浇一下水' },
  @{ name='闲聊';     text='今天辛苦你了' }
)

$results = @()
foreach ($c in $cases) {
  $body = @{
    model      = 'qwen3:8b'
    stream     = $false
    think      = $false
    keep_alive = '30m'
    tools      = $tools
    options    = @{ temperature = 0; num_ctx = 4096 }
    messages   = @(
      @{ role='system'; content=$system },
      @{ role='user';   content=$c.text }
    )
  } | ConvertTo-Json -Depth 20

  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $r = Invoke-RestMethod -Uri "$base/api/chat" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 180
  $sw.Stop()
  $calls = if ($r.message.tool_calls) { $r.message.tool_calls } else { @() }
  $names = ($calls | ForEach-Object { $_.function.name }) -join '>'
  $args  = ($calls | ForEach-Object { ($_.function.arguments | ConvertTo-Json -Compress -Depth 10) }) -join ' '
  $txt   = if ($r.message.content) { ($r.message.content -replace "`n",' ') } else { '' }
  if ($txt.Length -gt 40) { $txt = $txt.Substring(0,40) + '...' }
  $results += [pscustomobject]@{ 用例=$c.name; 秒=[math]::Round($sw.Elapsed.TotalSeconds,2); 调用数=$calls.Count; 链路=$names; 参数=$args; 文本=$txt }
}
$results | Format-List

Write-Host "==== VRAM ===="
& "nvidia-smi" --query-gpu=memory.used,memory.total --format=csv,noheader
