/**
 * PluginHost: discovers/loads plugin manifests, validates against RFC-0001 v2
 * contract via @companionbot/protocol, and supervises out-of-process PluginInstances.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CORE_API_VERSION,
  validateManifest,
  type ValidationError,
} from '@companionbot/protocol';
import type { Logger, SecretsStore } from '../config/secrets.js';
import type { EventBus } from '../event-bus/event-bus.js';
import type { FeatureRegistry } from '../registry/feature-registry.js';
import { PluginInstance, type PluginState } from './plugin-instance.js';

export class ManifestLoadError extends Error {
  readonly errors: ValidationError[];
  constructor(message: string, errors: ValidationError[]) {
    super(message);
    this.name = 'ManifestLoadError';
    this.errors = errors;
  }
}

export interface PluginHostOptions {
  dataRoot: string;
  coreVersion?: string;
  apiVersion?: string;
  eventBus: EventBus;
  registry: FeatureRegistry;
  secretsStore?: SecretsStore;
  commandOverrides?: Record<string, string>;
  logger?: Logger;
}

export interface LoadPluginOptions {
  ownedSecrets?: string[];
  config?: Record<string, unknown>;
  rpcTimeoutMs?: number;
  maxConsecutiveCrashes?: number;
  backoffBaseMs?: number;
  stableWindowMs?: number;
  onStateChange?: (state: PluginState, detail?: string) => void;
}

export class PluginHost {
  private readonly options: PluginHostOptions;
  private readonly instances = new Map<string, PluginInstance>();

  constructor(options: PluginHostOptions) {
    this.options = options;
  }

  loadFromDir(pluginDir: string, loadOpts?: LoadPluginOptions): PluginInstance {
    const manifestPath = join(pluginDir, 'manifest.json');
    if (!existsSync(manifestPath)) {
      throw new ManifestLoadError(`manifest.json not found in ${pluginDir}`, [
        { path: '$', message: 'manifest.json not found' },
      ]);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      throw new ManifestLoadError(`manifest.json is not valid JSON in ${pluginDir}`, [
        { path: '$', message: 'invalid JSON' },
      ]);
    }

    const validated = validateManifest(raw, this.options.apiVersion ?? CORE_API_VERSION);
    if (!validated.ok) {
      throw new ManifestLoadError(
        `Invalid plugin manifest in ${pluginDir}: ${validated.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
        validated.errors,
      );
    }

    const manifest = validated.value;
    if (this.instances.has(manifest.id)) {
      throw new Error(`Plugin "${manifest.id}" is already loaded`);
    }

    const instance = new PluginInstance({
      pluginDir,
      manifest,
      dataDir: join(this.options.dataRoot, 'plugins', manifest.id),
      coreVersion: this.options.coreVersion,
      eventBus: this.options.eventBus,
      registry: this.options.registry,
      secretsStore: this.options.secretsStore,
      ownedSecrets: loadOpts?.ownedSecrets,
      config: loadOpts?.config,
      rpcTimeoutMs: loadOpts?.rpcTimeoutMs,
      maxConsecutiveCrashes: loadOpts?.maxConsecutiveCrashes,
      backoffBaseMs: loadOpts?.backoffBaseMs,
      stableWindowMs: loadOpts?.stableWindowMs,
      commandOverrides: this.options.commandOverrides,
      logger: this.options.logger,
      onStateChange: loadOpts?.onStateChange,
    });

    this.instances.set(manifest.id, instance);
    return instance;
  }

  getPlugin(pluginId: string): PluginInstance | undefined {
    return this.instances.get(pluginId);
  }

  listPlugins(): PluginInstance[] {
    return Array.from(this.instances.values());
  }

  async startPlugin(pluginId: string) {
    const instance = this.instances.get(pluginId);
    if (!instance) throw new Error(`Plugin "${pluginId}" is not loaded`);
    return instance.start();
  }

  async stopPlugin(pluginId: string) {
    const instance = this.instances.get(pluginId);
    if (!instance) throw new Error(`Plugin "${pluginId}" is not loaded`);
    return instance.stop();
  }

  async stopAll(): Promise<void> {
    await Promise.all(Array.from(this.instances.values()).map((inst) => inst.stop()));
  }
}
