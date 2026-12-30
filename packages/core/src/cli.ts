#!/usr/bin/env node
/**
 * Shadow-mode CLI entrypoint for CompanionBot Core (127.0.0.1:6711 by default).
 * Read-only on user model.json / secrets.json / config.json; never prints secrets;
 * supports graceful shutdown on SIGINT / SIGTERM.
 */

import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BrainRouter,
  ControlBridgeServer,
  EventBus,
  SecretsStore,
  SessionManager,
  readRuntimeEngine,
} from './index.js';

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function defaultConfigDir(): string {
  if (process.env.COMPANIONBOT_DATA) return process.env.COMPANIONBOT_DATA;
  const appData = process.env.APPDATA;
  return appData ? join(appData, 'CompanionBot') : join(tmpdir(), 'companionbot-config');
}

function readModelConfig(configDir: string): {
  baseUrl: string;
  model: string;
  kind: string;
} | null {
  const modelPath = join(configDir, 'model.json');
  if (!existsSync(modelPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(modelPath, 'utf8').replace(/^\uFEFF/, '')) as {
      baseUrl?: string;
      model?: string;
      kind?: string;
    };
    if (!raw.baseUrl || !raw.model) return null;
    return {
      baseUrl: String(raw.baseUrl),
      model: String(raw.model),
      kind: String(raw.kind || 'openai-compatible'),
    };
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const port = Number(argValue('--port') ?? process.env.COMPANIONBOT_CORE_PORT ?? '6711');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`Invalid shadow port: ${port}`);
  }
  if (port === 8123 || port === 6710) {
    throw new Error(`Refusing to bind production port ${port} in shadow CLI mode`);
  }

  const configDir = argValue('--config-dir') ?? defaultConfigDir();
  const dataDir =
    argValue('--data-dir') ??
    process.env.COMPANIONBOT_CORE_DATA ??
    join(tmpdir(), 'companionbot-core-shadow');
  const personaPath = argValue('--persona');
  const maxTokensRaw = argValue('--max-tokens');
  const maxTokens = maxTokensRaw ? Number(maxTokensRaw) : undefined;

  const runtimeEngine = readRuntimeEngine(join(configDir, 'config.json'));
  const modelCfg = readModelConfig(configDir);
  const secrets = new SecretsStore(join(configDir, 'secrets.json'));
  const apiKey = secrets.get('MODEL_API_KEY');

  const router = new BrainRouter();
  if (modelCfg && apiKey) {
    router.setRoute({
      role: 'main',
      baseUrl: modelCfg.baseUrl,
      model: modelCfg.model,
      apiKey,
      stream: false,
    });
  }

  const sessionManager = new SessionManager({ dataDir });
  const eventBus = new EventBus();
  const bridge = new ControlBridgeServer({
    port,
    router,
    sessionManager,
    eventBus,
    personaPath,
    maxTokens,
  });

  const boundPort = await bridge.start();
  console.log(
    JSON.stringify({
      event: 'core.shadow.started',
      host: '127.0.0.1',
      port: boundPort,
      runtimeEngineSwitch: runtimeEngine,
      modelConfigured: Boolean(modelCfg && apiKey),
      model: modelCfg?.model ?? null,
      dataDir,
    }),
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await bridge.stop();
    console.log(JSON.stringify({ event: 'core.shadow.stopped', port: boundPort }));
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.log(
    JSON.stringify({
      event: 'core.shadow.error',
      message: err instanceof Error ? err.message : String(err),
    }),
  );
  process.exit(1);
});
