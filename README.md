<p align="center"><img src="assets/logo-256.png" width="160" alt="灵栖 Soma logo"></p>

# 灵栖 Soma

> **给你的模型一个身体。** Bring your own model — we give it a body.
>
> Repository: `lingqi-soma` (formerly CompanionBot).

An **open-source (MIT), local-first, model-agnostic** plugin runtime that gives LLM APIs and local models extensible "body" capabilities — persona, memory, messaging channels, games, voice, and tools — over a frozen **stdio JSON-RPC 2.0** plugin contract.

## Architecture

- **`packages/protocol/` (`@companionbot/protocol`)**: Frozen RFC-0001 v2 contract (`apiVersion: "1.0"`), runtime validators for plugin manifests and event envelopes, and the 9 JSON-RPC 2.0 methods (`initialize`, `start`, `stop`, `health`, `onConfigChanged`, `context.get`, `action.execute`, `event.emit`, `secrets.get`). Zero runtime dependencies.
- **`packages/core/` (`@companionbot/core`)**: Standalone Node.js/TypeScript runtime featuring:
  - In-memory `EventBus` with descending priority ordering and `{ handled: true }` double-reply prevention
  - Out-of-process `PluginHost` with crash backoff/circuit breaking, RPC timeout, and scoped `secrets.get` ownership
  - OpenAI-compatible Brain client, SSE streaming, `ModelArbiter` (local VRAM exclusion), and minimal stdio MCP client
  - Three-tier `PolicyEngine` (`auto-allow` / `ask-on-call` / `deny`, `actuator.shell` hard-denied, daily quotas, redacted JSONL audit log)
  - Pluggable memory (`node:sqlite` FTS5 `trigram` + `LIKE` Chinese search, and Obsidian-compatible Markdown Vault backend)
  - Priority-ordered `ContextAssembler`, cross-channel `SessionManager`, reply pipeline (`humanize` / `splitLines` / debounce), and shadow HTTP control bridge (`127.0.0.1:6711`)
- **`control/` & `desktop/`**: Transition-period local control panel (Python stdlib HTTP server + vanilla JS UI, strictly bound to `127.0.0.1:8123`) and Electron desktop shell.

## Official Plugins (`packages/`)

| Package | Plugin ID | Purpose | Notes |
| --- | --- | --- | --- |
| `packages/plugin-relationship` | `official.relationship` | Relationship score (L1–L5), mood, daily decay, shared experiences, and prompt context injection | `priority: 80`, zero permissions required |
| `packages/plugin-voice` | `official.voice` | Text-to-speech synthesis via a user-configured external HTTP TTS backend | No bundled model weights or audio binaries |
| `packages/plugin-channel-qq` | `official.channel-qq` | Interface-only OneBot v11 HTTP + minimal RFC 6455 WebSocket channel adapter | **No bundled QQ client or login state**; users supply their own OneBot endpoint & token via `secrets.get` |
| `packages/plugin-stardew` | `official.stardew` | Read-only Stardew Valley state snapshot context provider (`priority: 60`) & query action | **No bundled game assets or mod binaries**; see [`stardew/README.md`](stardew/README.md) for upstream mod reference |

> **Platform Boundary**: Browser/IM automation for platforms such as Douyin is **excluded** from this public repository.

## AstrBot Bidirectional Compatibility

- **Reverse wrapper generator (`packages/astrbot-wrapper/`)**: Deterministically generates AstrBot `metadata.yaml` + `main.py` (Python stdlib only) from native RFC-0001 v2 manifests (best suited for `context-provider` + `exposeAsTool` plugins; channel-type `event-source` limitations are documented in `docs/rfc/m3-report.md`).
- **Forward compatibility host (`packages/astrbot-host/`)**: Parses AstrBot plugins (`metadata.yaml` via strict minimal YAML subset, `_conf_schema.json` with secret-field tagging, read-only `requirements.txt` inspection, static `main.py` decorator scan) into protocol-valid `astrbot.<name>` manifests, and runs each plugin in an isolated Python subprocess using a stdlib-only `astrbot.api` shim with least-privilege permissions (`actuator.shell`, `actuator.input`, `sense.screen` denied by default), timeout circuit breaking, and `PolicyEngine` integration.

## Examples (`examples/`)

- `examples/channel-stdio/`: Minimal Python stdlib stdio JSON-RPC 2.0 channel plugin example
- `examples/memory-vault/`: Fictional Obsidian-compatible Markdown memory vault sample
- `examples/astrbot-sample-command/` & `examples/astrbot-sample-llm-tool/`: Fictional AstrBot sample plugins (with safety & fault probes)

## Quick Start (Verified Commands)

Requirements: **Node.js 24+** (uses native `node:test` and `node:sqlite`), **pnpm**, and **Python 3.14** (for `control/tests`, with `psutil` installed; Python 3.10+ stdlib is sufficient for `examples/channel-stdio` and `packages/astrbot-host/python`).

### 1. Type-check and test `protocol` and `core`

```powershell
# Type-check both TypeScript packages
node --max-old-space-size=256 --v8-pool-size=1 packages/protocol/node_modules/typescript/bin/tsc -p packages/protocol/tsconfig.json --noEmit
node --max-old-space-size=256 --v8-pool-size=1 packages/core/node_modules/typescript/bin/tsc -p packages/core/tsconfig.json --noEmit

# Build dist outputs (after installing devDependency typescript via pnpm in each package)
node packages/protocol/node_modules/typescript/bin/tsc -p packages/protocol/tsconfig.json
node packages/core/node_modules/typescript/bin/tsc -p packages/core/tsconfig.json

# Run unit tests serially
node --max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1 packages/protocol/dist/tests/*.test.js
node --max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1 packages/core/dist/tests/*.test.js
```

### 2. Run official plugin & AstrBot compatibility tests

```powershell
node --max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1 packages/plugin-relationship/tests/*.test.mjs
node --max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1 packages/plugin-voice/tests/*.test.mjs
node --max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1 packages/astrbot-wrapper/tests/*.test.mjs
node --max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1 packages/plugin-channel-qq/tests/*.test.mjs
node --max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1 packages/plugin-stardew/tests/*.test.mjs
node --max-old-space-size=256 --v8-pool-size=1 --test --test-concurrency=1 packages/astrbot-host/tests/*.test.mjs
```

### 3. Run Python control panel tests

```powershell
python -m unittest discover -s control/tests -p "test_*.py"
```

### 4. Start the local control panel (source mode)

```powershell
.\start_control.cmd
```

This starts `control/server.py` on `http://127.0.0.1:8123/`.

## Documentation & Milestone Reports

- [`docs/rfc/repo-boundary.md`](docs/rfc/repo-boundary.md) — repository boundary inventory
- [`docs/rfc/schemas/`](docs/rfc/schemas/) — JSON Schema Draft 2020-12 contracts (`manifest.schema.json`, `event.schema.json`)
- [`docs/rfc/compat-assessment.md`](docs/rfc/compat-assessment.md) — DSH & AstrBot compatibility assessment
- [`docs/rfc/m1-acceptance-report.md`](docs/rfc/m1-acceptance-report.md) — M1 core acceptance report
- [`docs/rfc/m2-report.md`](docs/rfc/m2-report.md) & [`docs/rfc/m2-voice-report.md`](docs/rfc/m2-voice-report.md) — M2 relationship & voice plugin reports
- [`docs/rfc/m3-report.md`](docs/rfc/m3-report.md) — M3 QQ OneBot interface & Stardew plugin report
- [`docs/rfc/m35-report.md`](docs/rfc/m35-report.md) — M3.5 AstrBot compatibility host report

## License

[MIT](LICENSE) — Copyright (c) 2026 Arbor / arbor-Lab.

