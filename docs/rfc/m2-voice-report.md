# M2 语音插件原生化验收报告（`official.voice`）

| 字段 | 内容 |
| --- | --- |
| 状态 | Completed（待复核） |
| 日期 | 2026-12-29 |
| 依据 | `tmp/m2-voice-task.md`、`tmp/rfc-0001.md`、`docs/rfc/m2-report.md` |
| 核心改动 | **零改动**（未修改 `packages/core`、`packages/protocol`、`packages/astrbot-wrapper`、旧 `dsh-plugins/dsh-voice` 或任何业务代码） |

---

## 1. 改动文件清单

### 1.1 原生语音插件（`packages/plugin-voice/`）
- `packages/plugin-voice/manifest.json`（`id: official.voice`，`apiVersion: 1.0`，`category: provider`，声明 `voice.speak` / `voice.health` 两个 `action` 与限定作用域的 `network.outbound` / `sense.files` 权限）
- `packages/plugin-voice/package.json`（`private: true`，`type: module`，零依赖）
- `packages/plugin-voice/src/voice-engine.mjs`（纯 HTTP 外部 TTS 委托引擎 + `command` 后端配置位预留 + `inspectWavHeader` + 原子写 `<dataDir>/audio/` + 超时/降级处理；不含任何模型、音色或播放逻辑）
- `packages/plugin-voice/src/main.mjs`（stdio JSON-RPC 2.0 服务端，支持 `initialize` / `start` / `stop` / `health` / `onConfigChanged` / `action.execute`，`stderr` 仅日志、`stdout` 纯 JSON-RPC）
- `packages/plugin-voice/README.md`（HTTP/command 后端配置示例、权限与数据目录说明，Breeze 仅作示例提及不绑定）
- `packages/plugin-voice/tests/voice.test.mjs`（3 个单测用例：未配置后端降级、不可达后端降级、Mock HTTP TTS 合成合法 RIFF/WAVE）
- `packages/plugin-voice/astrbot/metadata.yaml`（由 `packages/astrbot-wrapper/src/generate.mjs` 生成）
- `packages/plugin-voice/astrbot/main.py`（由 `packages/astrbot-wrapper/src/generate.mjs` 生成）

### 1.2 Mock 后端、验证脚本与报告
- `tmp/mock-tts.mjs`（零依赖本地 Mock HTTP TTS 服务，生成标准 16kHz 16-bit 单声道 PCM RIFF/WAVE 静音文件，零 GPU、不播放声音）
- `tmp/m2-voice-verify.mjs`（端到端验证脚本，临时沙箱与测试音频测后自动清理）
- `docs/rfc/m2-voice-report.md`（本报告）

---

## 2. 六项验收逐项结论与证据

| # | 验收项 | 结论 | 实测命令与证据摘要 |
| :---: | --- | :---: | --- |
| 1 | `PluginHost` 真实拉起插件 + Mock TTS 合成合法 WAV 落盘 | **达成** | `tmp/m2-voice-verify.mjs` `[M2-VOICE-1]`：经 `packages/core` 的 `PluginHost` + `FeatureRegistry` 拉起 `official.voice`，调 `action.execute(voice.speak)` 生成音频落盘 `<dataDir>/audio/tts-*.wav`，校验通过：`bytes=3884 RIFF/WAVE 16000Hz 1ch 16bit`（测后沙箱目录已清理） |
| 2 | 后端未配置与不可达两种降级情形 | **达成** | `tmp/m2-voice-verify.mjs` `[M2-VOICE-2]` + `packages/plugin-voice/tests/voice.test.mjs`：未配置时 `voice.speak` 返回 `status: "failed", errorCode: "backend_not_configured"`、`health` 返回 `degraded`；停掉 Mock TTS 后返回 `errorCode: "backend_unreachable"`、`health` 返回 `degraded`，全程零崩溃无挂死 |
| 3 | 可删除性（零语音插件正常对话 + 核心源码零引用） | **达成** | ① `tmp/m2-voice-verify.mjs` `[M2-VOICE-3]`：零语音插件下经 `ContextAssembler` + `runTurnLoop` + Mock OpenAI 完成对话（`无语音插件也能正常对话！`）；② 扫描 `packages/core/src` 与 `packages/protocol/src` 全部文件：精确插件引用（`official\.voice\|plugin-voice\|voice\.speak\|voice\.health\|dsh-voice`）命中 **0**，单词 `\bvoice\b` 命中 **0** |
| 4 | AstrBot 包装产物校验 | **达成** | `tmp/m2-voice-verify.mjs` `[M2-VOICE-4]`：`packages/plugin-voice/astrbot/metadata.yaml` 字段齐全（`astrbot_plugin_official_voice` / `official` / `0.1.0` / `desc`）；`main.py` 含 `@register`、`OfficialVoiceAstrBotPlugin(Star)` 及 `initialize`/`start`/`stop`/`health`/`onConfigChanged`/`action.execute`/`voice.speak`/`voice.health` 全部协议字面量；`python -m py_compile` 退出码 0，并已清理 `__pycache__` |
| 5 | 全量不回归 + 双包 `tsc --noEmit` 零错 | **达成** | ① `tsc --noEmit`：`packages/protocol` exit 0、`packages/core` exit 0；② `packages/protocol`：**8/8 pass**；③ `packages/core`：**46/46 pass**；④ `packages/plugin-voice`：**3/3 pass**；⑤ `packages/plugin-relationship`：**7/7 pass**；⑥ `packages/astrbot-wrapper`：**1/1 pass**；⑦ Python `control/tests`：**169/169 OK** |
| 6 | 工作区基线、端口与进程核对 | **达成** | `git rev-parse --short HEAD` 为 `beb103d`；`git status --porcelain` 保持 **59 行**；`Port 6711 listening: False`；无遗留子进程与测试音频/`__pycache__` |

---

## 3. 未实测边界与设计备注

- **后端实现范围**：v0.1 完整实现了 `backend.type = "http"`（支持二进制音频响应与 JSON `audioBase64`/`path` 响应），`backend.type = "command"` 预留配置位并在选中时返回结构化 `unsupported_backend_type`，未绑定 Breeze 或任何特定引擎。
- **未实测边界**：未启动真实 Breeze/speaker 引擎、未占用 GPU、未播放声音、未在本机安装真实 AstrBot 运行时。
