# Packaging progress

## Backend sidecar

Built with PyInstaller **onedir** (one-file extraction failed on this machine with
`Could not create temporary directory!`):

- `packaging\dist\companionbot-backend\companionbot-backend.exe`
- Supporting `_internal\` directory next to it.

Runtime test:

- started on port 8124 with:
  - `COMPANIONBOT_CONTROL` → test control directory
  - `COMPANIONBOT_ROOT` → project root
  - `COMPANIONBOT_PORT` → 8124
- `/api/ping` returned PID 38588.
- `/api/data` returned: 1 memory, 4 persona sessions, 3 QQ sessions, 1 pet session.
- `/api/shutdown` stopped it cleanly.

Rebuild:

```powershell
powershell -File packaging\build_backend.ps1
```

## Still to do

- Electron-builder NSIS installer. This machine has the Electron runtime but no
  npm/electron-builder installed, so the installer itself was not produced.
- Packaged backend needs writable runtime paths (token/lifecycle/voice-cache)
  and a seeded data directory before it can live under `resources/`.
- `desktop/package.json` contains the `extraResources` wiring placeholder; the
  current Electron app still launches the source `control/server.py` via Python.

## Integrity requirement (2026-11-26)

Build and install from a **normal (Medium integrity) PowerShell**. If the build is
run inside a low-integrity sandbox/agent, every staged file inherits a Low
mandatory label; Windows then starts the backend at Low integrity, which cannot
see Medium processes (QQ main) and cannot write %TEMP% / .dsh. Symptom: panel QQ
preflight shows `qq.exe processes: 6 (main instances: 0)` while the same script
run normally shows 9/1.

Fix an already-built tree from an elevated shell:

    icacls "D:\AI_Assistant\CompanionBot.exe" /setintegritylevel Medium
    icacls "D:\AI_Assistant\resources\app" /setintegritylevel (OI)(CI)Medium /T
    icacls "D:\AI_Assistant\resources\backend" /setintegritylevel (OI)(CI)Medium /T
    icacls "D:\AI_Assistant\resources\program\control" /setintegritylevel (OI)(CI)Medium /T

## Stardew MCP build (2026-11-26)

The generic program copy excludes `build/` and `node_modules/`. The Stardew bridge
spawns `stardew\src\StardewValley-MCP-main\mcp-server\build\index.js`, so those two
directories are now linked (or copied with `-CopyAssets`) by `build_portable.ps1`.
Without them the bridge logs `NotADirectoryError` and reports `tool_count: 0`, and
auto-play cannot issue actions.