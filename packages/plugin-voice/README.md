# `official.voice` — CompanionBot 原生语音合成插件

本插件将旧 `dsh-plugins/dsh-voice` 重写为符合 RFC-0001 v2 的零依赖原生插件（stdio JSON-RPC 2.0）。插件本身**不含任何模型权重、音色数据、二进制引擎或本地播放逻辑**，通过可配置的外部 TTS 后端接口完成合成并将音频落盘到插件专属 `dataDir`。

## 功能声明（`manifest.json`）

- `voice.speak`（`action`，`exposeAsTool: true`）：输入 `text`（及可选 `voice`、`speed`、`format`、`instructions`），调用外部 TTS 后端并将返回的音频写入 `<dataDir>/audio/`，返回文件路径、格式、字节数与 WAV 元信息。
- `voice.health`（`action`，`exposeAsTool: false`）：探测后端配置与可达性，返回结构化健康状态。

## 后端配置方式

通过 `initialize(context)` 或 `onConfigChanged({ config })` 传入配置：

### 1. HTTP 后端（已实现）
```json
{
  "backend": {
    "type": "http",
    "url": "http://127.0.0.1:8080/v1/audio/speech",
    "healthUrl": "http://127.0.0.1:8080/health",
    "timeoutMs": 8000
  },
  "defaultVoice": "default",
  "defaultFormat": "wav"
}
```
> 说明：用户可自备任意兼容 HTTP TTS 服务（例如本地 Breeze TTS 服务、OpenAI TTS 兼容服务等），插件不绑定任何特定引擎。后端可直接返回音频二进制字节（如 `audio/wav`），或返回 JSON `{ "audioBase64": "...", "format": "wav" }`。

### 2. Command 外部命令后端（配置位预留）
```json
{
  "backend": {
    "type": "command",
    "command": ["my-tts-cli", "--out", "{out}"],
    "timeoutMs": 15000
  }
}
```
> `v0.1` 仅实现了 `http` 后端；配置为 `command` 时 `voice.speak` 会返回结构化错误 `unsupported_backend_type`，不崩溃。

## 权限与数据目录

- 声明权限：`network.outbound`（限定访问用户配置的本地/外部 TTS 端点）、`sense.files`（限定写入插件专属 `${dataDir}`）。
- 所有合成音频写入 `<dataDir>/audio/`，绝不读写目录外的任何个人数据。
- 后端未配置或不可达/超时时，`voice.speak` 返回 `status: "failed"` 及 `errorCode`（`backend_not_configured` / `backend_unreachable` / `backend_timeout` / `backend_http_error`），`health` 如实返回 `degraded`。

## 测试

```powershell
& "$env:LOCALAPPDATA\Programs\Strata\node\node.exe" --max-old-space-size=256 --v8-pool-size=1 --test packages/plugin-voice/tests/voice.test.mjs
```
