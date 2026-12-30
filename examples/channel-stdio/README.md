# `example.channel-stdio` — 最小渠道插件示例

本示例实现 RFC-0001 v2 第 7、8、9、16 节定义的最小渠道插件契约：

- 仅使用 Python 3 标准库，无第三方依赖。
- 通信方式：`stdio`（按行分隔的 JSON-RPC 2.0）。
- 支持生命周期：`initialize` / `start` / `stop` / `health`。
- 支持功能：
  - `channel.receive`（`event-source`）：`start()` 后读取普通文本行，输出符合 `event.schema.json` 的 `channel.message.received` JSON-RPC 通知。
  - `channel.send`（`action`）：提取 `parts` 中的文本并打印到 `stderr`（保持 `stdout` 为纯 JSON-RPC 通道），返回 `status: "succeeded"`。
  - `channel.context`（`context-provider`）：响应 `context.get`，返回一行终端上下文片段。

## 运行方式

在仓库根目录执行（Windows PowerShell）：

```powershell
$inputLines = @(
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"coreVersion":"0.1.0"}}'
  '{"jsonrpc":"2.0","id":2,"method":"start","params":{}}'
  '你好，这是一条终端测试消息'
  '{"jsonrpc":"2.0","id":3,"method":"context.get","params":{"feature":"channel.context"}}'
  '{"jsonrpc":"2.0","id":4,"method":"action.execute","params":{"action":"channel.send","target":{"channelId":"example.channel-stdio","conversationId":"local"},"parts":[{"kind":"text","text":"收到你的测试消息！"}],"replyTo":null}}'
  '{"jsonrpc":"2.0","id":5,"method":"health","params":{}}'
) -join "`n"

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$inputLines | python examples\channel-stdio\src\main.py
```

## 预期输出

- `stdout` 依次输出 6 条 JSON-RPC 2.0 消息：
  1. `id=1`：`initialize` 响应，含 `features` 与 `health: "ok"`。
  2. `id=2`：`start` 响应，`started: true`。
  3. 通知 `method: "event.emit"`：`params.type == "channel.message.received"`，`payload.parts[0].text == "你好，这是一条终端测试消息"`。
  4. `id=3`：`context.get` 响应，含 `text: "用户正在本地终端与你对话。"`。
  5. `id=4`：`action.execute` 响应，含 `status: "succeeded"` 与 `printed: "收到你的测试消息！"`。
  6. `id=5`：`health` 响应，含 `status: "ok"`、`detail: "running"`。
- `stderr` 输出：`[channel.send] 收到你的测试消息！`。
