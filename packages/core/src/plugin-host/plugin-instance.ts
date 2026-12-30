/**
 * Single out-of-process plugin runtime instance over stdio JSON-RPC 2.0
 * (RFC-0001 v2 Sections 6.2, 8, 9).
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';
import {
  CORE_API_VERSION,
  RPC_ERROR_CODES,
  createRpcError,
  type ActionExecuteParams,
  type ActionExecuteResult,
  type ContextGetParams,
  type ContextGetResult,
  type CoreToPluginMethod,
  type CoreToPluginMethodMap,
  type HealthResult,
  type InitializeResult,
  type OnConfigChangedResult,
  type PluginManifest,
  type StartResult,
  type StopResult,
} from '@companionbot/protocol';
import type { Logger, SecretsStore } from '../config/secrets.js';
import type { EventBus } from '../event-bus/event-bus.js';
import type { FeatureRegistry } from '../registry/feature-registry.js';
import { ManagedProcessManager } from './managed-process.js';

export type PluginState = 'stopped' | 'starting' | 'running' | 'restarting' | 'disabled';

export class RpcCallError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = 'RpcCallError';
    this.code = code;
  }
}

export interface PluginInstanceOptions {
  pluginDir: string;
  manifest: PluginManifest;
  dataDir: string;
  coreVersion?: string;
  eventBus: EventBus;
  registry: FeatureRegistry;
  secretsStore?: SecretsStore;
  /** Secret keys explicitly owned by this plugin; all other keys are denied. */
  ownedSecrets?: string[];
  config?: Record<string, unknown>;
  rpcTimeoutMs?: number;
  maxConsecutiveCrashes?: number;
  backoffBaseMs?: number;
  stableWindowMs?: number;
  commandOverrides?: Record<string, string>;
  logger?: Logger;
  onStateChange?: (state: PluginState, detail?: string) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class PluginInstance {
  readonly manifest: PluginManifest;
  readonly pluginDir: string;
  readonly dataDir: string;

  private readonly coreVersion: string;
  private readonly eventBus: EventBus;
  private readonly registry: FeatureRegistry;
  private readonly secretsStore?: SecretsStore;
  private readonly ownedSecrets: Set<string>;
  private config: Record<string, unknown>;
  private readonly rpcTimeoutMs: number;
  private readonly maxConsecutiveCrashes: number;
  private readonly backoffBaseMs: number;
  private readonly stableWindowMs: number;
  private readonly commandOverrides: Record<string, string>;
  private readonly logger?: Logger;
  private readonly onStateChange?: (state: PluginState, detail?: string) => void;
  private readonly managedProcesses: ManagedProcessManager;

  private state: PluginState = 'stopped';
  private child: ChildProcess | null = null;
  private rl: ReadlineInterface | null = null;
  private stopping = false;
  private nextRpcId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private consecutiveCrashes = 0;
  private totalRestarts = 0;
  private restartTimer?: ReturnType<typeof setTimeout>;
  private stableTimer?: ReturnType<typeof setTimeout>;
  private readonly stderrLines: string[] = [];

  constructor(options: PluginInstanceOptions) {
    this.manifest = options.manifest;
    this.pluginDir = options.pluginDir;
    this.dataDir = options.dataDir;
    this.coreVersion = options.coreVersion ?? '0.1.0';
    this.eventBus = options.eventBus;
    this.registry = options.registry;
    this.secretsStore = options.secretsStore;
    this.ownedSecrets = new Set(options.ownedSecrets ?? []);
    this.config = options.config ?? {};
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 5000;
    this.maxConsecutiveCrashes = options.maxConsecutiveCrashes ?? 3;
    this.backoffBaseMs = options.backoffBaseMs ?? 200;
    this.stableWindowMs = options.stableWindowMs ?? 5000;
    this.commandOverrides = options.commandOverrides ?? {};
    this.logger = options.logger;
    this.onStateChange = options.onStateChange;
    this.managedProcesses = new ManagedProcessManager({
      pluginDir: this.pluginDir,
      specs: this.manifest.managedProcesses ?? [],
      commandOverrides: this.commandOverrides,
      logger: this.logger,
    });
  }

  get id(): string {
    return this.manifest.id;
  }

  getState(): PluginState {
    return this.state;
  }

  getStats(): {
    state: PluginState;
    pid: number | undefined;
    consecutiveCrashes: number;
    totalRestarts: number;
    managedProcesses: Array<{ id: string; pid: number | undefined; running: boolean }>;
  } {
    return {
      state: this.state,
      pid: this.child?.pid,
      consecutiveCrashes: this.consecutiveCrashes,
      totalRestarts: this.totalRestarts,
      managedProcesses: this.managedProcesses.listStatus(),
    };
  }

  getStderrLines(): string[] {
    return [...this.stderrLines];
  }

  private setState(next: PluginState, detail?: string): void {
    this.state = next;
    this.onStateChange?.(next, detail);
  }

  async start(): Promise<{ init: InitializeResult; start: StartResult }> {
    if (this.state === 'running') {
      return {
        init: { features: this.manifest.features.map((f) => f.id), health: 'ok' },
        start: { started: true },
      };
    }
    this.stopping = false;
    this.consecutiveCrashes = 0;
    mkdirSync(this.dataDir, { recursive: true });
    this.managedProcesses.startAll();
    return this.spawnAndBoot(false);
  }

  private async spawnAndBoot(isRestart: boolean): Promise<{ init: InitializeResult; start: StartResult }> {
    this.setState(isRestart ? 'restarting' : 'starting');

    const [rawBin, ...args] = this.manifest.entry.command;
    const bin = this.commandOverrides[rawBin] ?? rawBin;
    const cwd = this.manifest.entry.cwd
      ? resolve(this.pluginDir, this.manifest.entry.cwd)
      : this.pluginDir;

    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      COMPANIONBOT_PLUGIN_ID: this.id,
      COMPANIONBOT_PLUGIN_DATA_DIR: this.dataDir,
    };

    if (this.manifest.secretsDelivery === 'env' && this.secretsStore) {
      for (const key of this.ownedSecrets) {
        const val = this.secretsStore.get(key);
        if (val !== undefined) childEnv[key] = val;
      }
    }

    const child = spawn(bin, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: childEnv,
    });
    this.child = child;

    let exitHandled = false;
    const onUnexpectedExit = (reason: string) => {
      if (exitHandled) return;
      exitHandled = true;
      this.cleanupProcessHandles();
      if (this.stopping || this.state === 'stopped' || this.state === 'disabled') {
        return;
      }
      this.handleCrash(reason);
    };

    child.once('exit', (code, signal) => {
      onUnexpectedExit(`exit code=${code ?? 'null'} signal=${signal ?? 'null'}`);
    });
    child.once('error', (err) => {
      this.logger?.error(`Plugin "${this.id}" spawn/process error`, err);
      onUnexpectedExit(err.message);
    });

    if (child.stdout) {
      this.rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      this.rl.on('line', (line) => this.handleStdoutLine(line));
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        for (const l of text.split(/\r?\n/)) {
          if (l.trim()) {
            this.stderrLines.push(l);
            if (this.stderrLines.length > 200) this.stderrLines.shift();
            this.logger?.warn(`[plugin:${this.id}:stderr] ${l}`);
          }
        }
      });
    }
    child.stdin?.on('error', () => {
      // Handled by exit event.
    });

    const initRes = await this.call('initialize', {
      coreVersion: this.coreVersion,
      apiVersion: CORE_API_VERSION,
      dataDir: this.dataDir,
      grantedPermissions: this.manifest.permissions,
      config: this.config,
    });
    const startRes = await this.call('start', {});

    this.registry.registerPlugin(this.id, this.manifest.features, {
      invokeAction: (params) => this.executeAction(params),
      getContext: (params) => this.getContext(params.feature, params.conversationId),
    });

    this.setState('running');
    clearTimeout(this.stableTimer);
    this.stableTimer = setTimeout(() => {
      if (this.state === 'running') {
        this.consecutiveCrashes = 0;
      }
    }, this.stableWindowMs);
    this.stableTimer.unref?.();

    return { init: initRes, start: startRes };
  }

  private handleCrash(reason: string): void {
    clearTimeout(this.stableTimer);
    this.registry.unregisterPlugin(this.id);
    this.rejectAllPending(new RpcCallError(RPC_ERROR_CODES.INTERNAL_ERROR, `Plugin crashed: ${reason}`));

    this.consecutiveCrashes += 1;
    this.logger?.warn(
      `Plugin "${this.id}" crashed (${this.consecutiveCrashes}/${this.maxConsecutiveCrashes}): ${reason}`,
    );

    if (this.consecutiveCrashes >= this.maxConsecutiveCrashes) {
      this.setState('disabled', `disabled after ${this.consecutiveCrashes} consecutive crashes`);
      void this.managedProcesses.stopAll();
      return;
    }

    const delayMs = this.backoffBaseMs * Math.pow(2, this.consecutiveCrashes - 1);
    this.totalRestarts += 1;
    this.setState('restarting', `restarting in ${delayMs}ms`);

    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      if (this.stopping || this.state === 'disabled' || this.state === 'stopped') return;
      this.spawnAndBoot(true).catch((err) => {
        // If spawnAndBoot failed before exit event fired (e.g. RPC timeout), ensure child is killed
        // and crash accounting proceeds via exit or direct fallback.
        this.logger?.error(`Plugin "${this.id}" restart failed`, err);
        if (this.child && this.child.exitCode === null) {
          try {
            this.child.kill('SIGKILL');
          } catch {
            // Ignore.
          }
        }
      });
    }, delayMs);
    this.restartTimer.unref?.();
  }

  private cleanupProcessHandles(): void {
    if (this.rl) {
      try {
        this.rl.close();
      } catch {
        // Ignore.
      }
      this.rl = null;
    }
    this.child = null;
  }

  private rejectAllPending(err: Error): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      this.pending.delete(id);
      req.reject(err);
    }
  }

  private writeRaw(line: string): void {
    if (!this.child || !this.child.stdin || !this.child.stdin.writable) {
      throw new RpcCallError(RPC_ERROR_CODES.INTERNAL_ERROR, `Plugin "${this.id}" stdin is not writable`);
    }
    this.child.stdin.write(line + '\n');
  }

  /** Sends a plain non-JSON-RPC line to plugin stdin (e.g. for stdio channel testing). */
  sendRawLine(line: string): void {
    this.writeRaw(line);
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      this.logger?.warn(`[plugin:${this.id}:stdout] non-JSON line ignored`);
      return;
    }

    // Response to a core -> plugin request
    if (
      typeof msg.id === 'number' &&
      (Object.prototype.hasOwnProperty.call(msg, 'result') ||
        Object.prototype.hasOwnProperty.call(msg, 'error'))
    ) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg.id);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { code?: number; message?: string };
        pending.reject(
          new RpcCallError(
            typeof errObj.code === 'number' ? errObj.code : RPC_ERROR_CODES.INTERNAL_ERROR,
            String(errObj.message ?? 'plugin RPC error'),
          ),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Incoming notification or request from plugin -> core
    if (typeof msg.method === 'string') {
      void this.handleIncomingRpc(msg);
    }
  }

  private async handleIncomingRpc(msg: Record<string, unknown>): Promise<void> {
    const method = msg.method as string;
    const hasId = typeof msg.id === 'number' || typeof msg.id === 'string';
    const id = hasId ? (msg.id as number | string) : null;
    const params =
      typeof msg.params === 'object' && msg.params !== null && !Array.isArray(msg.params)
        ? (msg.params as Record<string, unknown>)
        : {};

    if (method === 'event.emit') {
      const res = await this.eventBus.publish(params);
      if (!res.ok) {
        this.logger?.warn(
          `Plugin "${this.id}" emitted invalid event: ${res.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
        );
      }
      return;
    }

    if (method === 'secrets.get') {
      if (!hasId) return;
      const name = typeof params.name === 'string' ? params.name : '';
      if (!name || !this.ownedSecrets.has(name)) {
        this.writeRaw(
          JSON.stringify(
            createRpcError(
              id,
              RPC_ERROR_CODES.SECRET_DENIED,
              `secret "${name}" does not belong to plugin "${this.id}"`,
            ),
          ),
        );
        return;
      }
      const value = this.secretsStore ? this.secretsStore.get(name) ?? null : null;
      this.writeRaw(JSON.stringify({ jsonrpc: '2.0', id, result: { name, value } }));
      return;
    }

    if (hasId) {
      this.writeRaw(
        JSON.stringify(
          createRpcError(id, RPC_ERROR_CODES.METHOD_NOT_FOUND, `unknown core method: ${method}`),
        ),
      );
    }
  }

  call<M extends CoreToPluginMethod>(
    method: M,
    params: CoreToPluginMethodMap[M]['params'],
    timeoutMs: number = this.rpcTimeoutMs,
  ): Promise<CoreToPluginMethodMap[M]['result']> {
    const id = this.nextRpcId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });

    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(
          new RpcCallError(
            RPC_ERROR_CODES.TIMEOUT,
            `RPC "${method}" to plugin "${this.id}" timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(id, {
        resolve: resolvePromise as (value: unknown) => void,
        reject: rejectPromise,
        timer,
      });

      try {
        this.writeRaw(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  health(): Promise<HealthResult> {
    return this.call('health', {});
  }

  onConfigChanged(config: Record<string, unknown>): Promise<OnConfigChangedResult> {
    this.config = config;
    return this.call('onConfigChanged', { config });
  }

  getContext(feature: string, conversationId?: string): Promise<ContextGetResult> {
    const params: ContextGetParams =
      conversationId !== undefined ? { feature, conversationId } : { feature };
    return this.call('context.get', params);
  }

  executeAction(params: ActionExecuteParams): Promise<ActionExecuteResult> {
    return this.call('action.execute', params);
  }

  async stop(graceMs = 1000): Promise<StopResult> {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    clearTimeout(this.stableTimer);
    this.registry.unregisterPlugin(this.id);

    const child = this.child;
    if (child && child.exitCode === null) {
      try {
        await this.call('stop', {}, Math.min(graceMs, 800));
      } catch {
        // Best-effort RPC stop.
      }
      try {
        child.stdin?.end();
      } catch {
        // Ignore.
      }
      await new Promise<void>((resolveWait) => {
        if (child.exitCode !== null) {
          resolveWait();
          return;
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolveWait();
        };
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore.
          }
          finish();
        }, graceMs);
        timer.unref?.();
        child.once('exit', finish);
        try {
          child.kill();
        } catch {
          finish();
        }
      });
    }

    this.rejectAllPending(new RpcCallError(RPC_ERROR_CODES.INTERNAL_ERROR, 'Plugin stopped'));
    this.cleanupProcessHandles();
    await this.managedProcesses.stopAll(graceMs);
    this.setState('stopped');
    return { stopped: true };
  }
}
