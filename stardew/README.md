# Stardew Valley Integration (Upstream Reference)

The previously vendored third-party `stardew/src/StardewValley-MCP-main` source tree (`stardew-mcp-bridge` v0.3.0, Apache-2.0 License) has been moved out of this public repository so third-party game mod sources and build outputs are not redistributed here.

## Using Stardew Valley Integration

- **Read-only companion plugin (in this repo)**: [`packages/plugin-stardew/`](../packages/plugin-stardew/) — injects fictional or user-supplied local JSON / HTTP game state snapshots into the core `ContextAssembler` without bundling any game assets or binaries.
- **Game mod & MCP server (user-supplied)**: install or build your own Stardew Valley SMAPI mod and MCP bridge upstream separately, then configure `packages/plugin-stardew` with the local snapshot file path (`stateFile`) or HTTP endpoint (`stateUrl`).

> Note: Existing helper scripts in this directory (`deploy_and_launch.ps1`, `hide_smapi_console.ps1`, `mcp_bridge.py`, `restart_game.ps1`, `test_launch_noconsole.ps1`) reference the external `StardewValley-MCP-main` checkout if placed locally.
