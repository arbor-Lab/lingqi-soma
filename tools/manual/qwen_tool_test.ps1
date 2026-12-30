$ErrorActionPreference = 'Stop'
$base = 'http://127.0.0.1:11434'

# 模拟星露谷 MCP 的 6 个核心工具
$tools = @(
  @{ type='function'; function=@{ name='move_to'; description='把角色移动到地图坐标'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='till_soil'; description='用锄头翻一块地'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='water_crop'; description='给一块地浇水'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='plant_seed'; description='在已翻好的地上下种'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'}; seed=@{type='string'} }; required=@('x','y','seed') } } }
  @{ type='function'; function=@{ name='harvest'; description='收获成熟的作物'; parameters=@{ type='object'; properties=@{ x=@{type='integer'}; y=@{type='integer'} }; required=@('x','y') } } }
  @{ type='function'; function=@{ name='say'; description='对玩家说一句话'; parameters=@{ type='object'; properties=@{ text=@{type='string'} }; required=@('text') } } }
)

$system = @'
你是星露谷物语的农场助手。把主人的中文指令翻译成一串工具调用。
规则：
1. 只输出工具，不解释。
2. 坐标未知时用占位整数（例如 60,20），不要编造不存在的工具。
3. 一次指令可以输出多个调用，按执行顺序排列。
'@

$cases = @(
  @{ name='单步';   text='把那块地翻一下' },
  @{ name='两步';   text='把左边那块地翻一下再浇上水，土干了' },
  @{ name='多步';   text='帮我把 60,20 附近五格翻地、下防风草种子，然后跟主人说开始了' },
  @{ name='闲聊';   text='今天天气不错，主人心情好吗' },
  @{ name='含干扰'; text='先别干活，跟我说说现在农场还剩多少金币' }
)

$results = @()
foreach ($c in $cases) {
  $body = @{
    model    = 'qwen3:8b'
    stream   = $false
    think    = $false
    tools    = $tools
    options  = @{ temperature = 0; num_ctx = 4096 }
    messages = @(
      @{ role='system'; content=$system },
      @{ role='user';   content=$c.text }
    )
  } | ConvertTo-Json -Depth 20

  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  try {
    $r = Invoke-RestMethod -Uri "$base/api/chat" -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 120
  } catch {
    $results += [pscustomobject]@{ 用例=$c.name; 秒='ERR'; 工具数=0; 内容=$_.Exception.Message }
    continue
  }
  $sw.Stop()

  $calls = if ($r.message.tool_calls) { $r.message.tool_calls } else { @() }
  $names = ($calls | ForEach-Object { $_.function.name }) -join ','
  $args  = ($calls | ForEach-Object { ($_.function.arguments | ConvertTo-Json -Compress -Depth 10) }) -join ' '
  $txt   = if ($r.message.content) { $r.message.content -replace "`n",' ' } else { '' }
  if ($txt.Length -gt 60) { $txt = $txt.Substring(0,60) + '...' }

  $results += [pscustomobject]@{
    用例   = $c.name
    秒     = [math]::Round($sw.Elapsed.TotalSeconds,2)
    工具数 = $calls.Count
    工具名 = $names
    参数   = $args
    文本   = $txt
  }
}
$results | Format-List
