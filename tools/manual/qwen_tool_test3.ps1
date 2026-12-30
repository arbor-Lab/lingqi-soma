$ErrorActionPreference = 'Stop'
$base = 'http://127.0.0.1:11434'

$tools = @(
  @{ type='function'; function=@{ name='move_to'; description='把角色移动到地图坐标'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='till_soil'; description='用锄头翻一块地'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='water_crop'; description='给一块地浇水'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='harvest'; description='收获成熟的作物'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='say'; description='对玩家说一句话'; parameters=@{ type='object'; properties=@{ text=@{type='string'} }; required=@('text') } } }
)

$system = @'
你是星露谷物语的农场执行器，只负责把主人一句中文翻译成按顺序执行的工具调用。

硬性规则：
1. 只输出工具调用，不写解释、不写计划、不写 Markdown。
2. 数量必须展开：指令出现「N 格 / N 块 / 三行」就必须生成 N 个对应调用，坐标按 +1 递增。
3. 坐标必须来源于上下文：位图/坐标只能来自(当前位置)里给出的值，或指令里明确的数字。既没给当前位置、指令里也没有数字时，禁止编造坐标，只能调用 say 反问「哪一块」。
4. 数量也必须来源于指令：没写几格就只生成 1 个调用（当前所在的那一格），不要自己乘出 3 格 5 格。
5. 需要先靠近再操作时，第一个调用必须是 move_to。
6. 禁止编造数值。指令要查数据（金币、天气、库存）而工具列表没有对应工具时，只能 say「我查不到这个」，不得给出具体数字。
7. 禁止编造工具名，只能从给定工具里选。
8. 闲聊只调用 say，一次一句，不超过 25 个字。
'@

$cases = @(
  @{ name='无坐标浇水'; text='土干了，浇一下水' },
  @{ name='有坐标浇水'; text='把 42,17 那块地浇一下' },
  @{ name='上下文位置'; text='把脚下这一格浇水' }
)

foreach ($c in $cases) {
  $msgs = @(@{ role='system'; content=$system }, @{ role='user'; content=$c.text })
  if ($c.name -eq '上下文位置') {
    $msgs = @(
      @{ role='system'; content=$system },
      @{ role='user'; content='(当前位置 x=48 y=30)' },
      @{ role='assistant'; content='收到' },
      @{ role='user'; content=$c.text }
    )
  }
  $body = @{ model='qwen3:8b'; stream=$false; think=$false; keep_alive=-1; tools=$tools
             options=@{ temperature=0; num_ctx=4096 }; messages=$msgs } | ConvertTo-Json -Depth 20
  $r = Invoke-RestMethod -Uri "$base/api/chat" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 120
  $calls = if ($r.message.tool_calls) { $r.message.tool_calls } else { @() }
  $names = ($calls | ForEach-Object { $_.function.name }) -join '>'
  $args  = ($calls | ForEach-Object { ($_.function.arguments | ConvertTo-Json -Compress -Depth 10) }) -join ' '
  Write-Host ("[{0}] 调用数={1} 链路={2} 参数={3}" -f $c.name, $calls.Count, $names, $args)
}
