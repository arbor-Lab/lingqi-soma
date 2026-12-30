/**
 * Plugin manifest types and runtime validator aligned with
 * docs/rfc/schemas/manifest.schema.json (RFC-0001 v2).
 */

export const CORE_API_VERSION = '1.0' as const;

export const PART_KINDS = [
  'text',
  'image',
  'audio',
  'video',
  'file',
  'sticker',
  'location',
  'unknown',
] as const;
export type PartKind = (typeof PART_KINDS)[number];

export const FEATURE_KINDS = [
  'event-source',
  'action',
  'context-provider',
  'provider',
] as const;
export type FeatureKind = (typeof FEATURE_KINDS)[number];

export const PERMISSION_IDS = [
  'sense.screen',
  'sense.microphone',
  'sense.camera',
  'sense.files',
  'actuator.input',
  'actuator.shell',
  'actuator.browser',
  'identity.send-as-user',
  'network.outbound',
  'memory.read',
  'memory.write',
  'persona.read',
] as const;
export type PermissionId = (typeof PERMISSION_IDS)[number];

export const APPROVAL_POLICIES = ['auto-allow', 'ask-on-call', 'deny'] as const;
export type ApprovalPolicy = (typeof APPROVAL_POLICIES)[number];

export const PLATFORMS = ['windows', 'macos', 'linux'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLUGIN_CATEGORIES = ['channel', 'provider', 'extension'] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

export const PROVIDER_ROLES = ['main', 'planner', 'vision', 'tts', 'memory'] as const;
export type ProviderRole = (typeof PROVIDER_ROLES)[number];

export const SECRETS_DELIVERIES = ['rpc', 'env'] as const;
export type SecretsDelivery = (typeof SECRETS_DELIVERIES)[number];

export interface EntryDeclaration {
  command: string[];
  transport: 'stdio';
  cwd?: string;
}

export interface FeatureDeclaration {
  id: string;
  kind: FeatureKind;
  description?: string;
  inputSchema?: string;
  exposeAsTool?: boolean;
  supportedParts?: PartKind[];
  supportsReplyTo?: boolean;
  priority?: number;
  maxChars?: number;
  role?: ProviderRole;
  vramMB?: number;
}

export interface PermissionDeclaration {
  id: PermissionId;
  scope?: Record<string, unknown>;
  policy?: ApprovalPolicy;
  reason?: string;
}

export interface ManagedProcessPort {
  key: string;
  default: number;
  required?: boolean;
}

export interface ManagedProcessHealth {
  kind: 'http' | 'port' | 'none';
  portKey?: string;
  path?: string;
  okWhen?: 'any' | 'status-ok';
}

export interface ManagedProcessDeclaration {
  id: string;
  name: string;
  command: string[];
  cwd?: string;
  ports?: ManagedProcessPort[];
  markers?: string[];
  health?: ManagedProcessHealth;
  readyTimeoutSec?: number;
}

export interface CustomPanelDeclaration {
  title: string;
  entry: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  description?: string;
  version: string;
  apiVersion: string;
  category?: PluginCategory;
  entry: EntryDeclaration;
  features: FeatureDeclaration[];
  permissions: PermissionDeclaration[];
  managedProcesses?: ManagedProcessDeclaration[];
  configSchema?: string;
  secretsDelivery?: SecretsDelivery;
  customPanel?: CustomPanelDeclaration;
  platforms: Platform[];
  license?: string;
}

export interface ValidationError {
  path: string;
  message: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ValidationError[] };

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9.-]*$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const API_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const FEATURE_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const PROCESS_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;

const TOP_LEVEL_KEYS = new Set([
  'id',
  'name',
  'description',
  'version',
  'apiVersion',
  'category',
  'entry',
  'features',
  'permissions',
  'managedProcesses',
  'configSchema',
  'secretsDelivery',
  'customPanel',
  'platforms',
  'license',
]);

const ENTRY_KEYS = new Set(['command', 'transport', 'cwd']);
const FEATURE_KEYS = new Set([
  'id',
  'kind',
  'description',
  'inputSchema',
  'exposeAsTool',
  'supportedParts',
  'supportsReplyTo',
  'priority',
  'maxChars',
  'role',
  'vramMB',
]);
const PERMISSION_KEYS = new Set(['id', 'scope', 'policy', 'reason']);
const MANAGED_PROCESS_KEYS = new Set([
  'id',
  'name',
  'command',
  'cwd',
  'ports',
  'markers',
  'health',
  'readyTimeoutSec',
]);
const PORT_KEYS = new Set(['key', 'default', 'required']);
const HEALTH_KEYS = new Set(['kind', 'portKey', 'path', 'okWhen']);
const CUSTOM_PANEL_KEYS = new Set(['title', 'entry']);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function checkAdditionalProps(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  path: string,
  errors: ValidationError[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push({ path: `${path}.${key}`, message: `unknown property "${key}" is not allowed` });
    }
  }
}

export function checkApiVersion(
  pluginApiVersion: string,
  coreApiVersion: string = CORE_API_VERSION,
): { ok: true } | { ok: false; message: string } {
  const pMatch = API_VERSION_RE.exec(pluginApiVersion);
  if (!pMatch) {
    return { ok: false, message: `invalid apiVersion format (expected "major.minor")` };
  }
  const cMatch = API_VERSION_RE.exec(coreApiVersion);
  if (!cMatch) {
    return { ok: false, message: `invalid core apiVersion "${coreApiVersion}"` };
  }
  const pMajor = Number(pMatch[1]);
  const pMinor = Number(pMatch[2]);
  const cMajor = Number(cMatch[1]);
  const cMinor = Number(cMatch[2]);

  if (pMajor !== cMajor) {
    return {
      ok: false,
      message: `incompatible apiVersion major (${pluginApiVersion} vs core ${coreApiVersion})`,
    };
  }
  if (pMinor > cMinor) {
    return {
      ok: false,
      message: `plugin apiVersion minor (${pluginApiVersion}) exceeds core apiVersion (${coreApiVersion})`,
    };
  }
  return { ok: true };
}

function validateFeature(item: unknown, path: string, errors: ValidationError[]): void {
  if (!isRecord(item)) {
    errors.push({ path, message: 'must be an object' });
    return;
  }
  checkAdditionalProps(item, FEATURE_KEYS, path, errors);

  if (!isNonEmptyString(item.id) || !FEATURE_ID_RE.test(item.id)) {
    errors.push({ path: `${path}.id`, message: 'must be a valid feature id' });
  }
  if (typeof item.kind !== 'string' || !(FEATURE_KINDS as readonly string[]).includes(item.kind)) {
    errors.push({
      path: `${path}.kind`,
      message: `must be one of: ${FEATURE_KINDS.join(', ')}`,
    });
  }
  if (item.description !== undefined && typeof item.description !== 'string') {
    errors.push({ path: `${path}.description`, message: 'must be a string' });
  }
  if (item.inputSchema !== undefined && !isNonEmptyString(item.inputSchema)) {
    errors.push({ path: `${path}.inputSchema`, message: 'must be a non-empty string' });
  }
  if (item.exposeAsTool !== undefined && typeof item.exposeAsTool !== 'boolean') {
    errors.push({ path: `${path}.exposeAsTool`, message: 'must be a boolean' });
  }
  if (item.supportedParts !== undefined) {
    if (!Array.isArray(item.supportedParts) || item.supportedParts.length === 0) {
      errors.push({ path: `${path}.supportedParts`, message: 'must be a non-empty array' });
    } else {
      const seen = new Set<string>();
      for (let i = 0; i < item.supportedParts.length; i++) {
        const part = item.supportedParts[i];
        if (typeof part !== 'string' || !(PART_KINDS as readonly string[]).includes(part)) {
          errors.push({
            path: `${path}.supportedParts[${i}]`,
            message: `must be one of: ${PART_KINDS.join(', ')}`,
          });
        } else if (seen.has(part)) {
          errors.push({ path: `${path}.supportedParts[${i}]`, message: 'duplicate part kind' });
        } else {
          seen.add(part);
        }
      }
    }
  }
  if (item.supportsReplyTo !== undefined && typeof item.supportsReplyTo !== 'boolean') {
    errors.push({ path: `${path}.supportsReplyTo`, message: 'must be a boolean' });
  }
  if (item.priority !== undefined && (!isInt(item.priority) || item.priority < 0)) {
    errors.push({ path: `${path}.priority`, message: 'must be an integer >= 0' });
  }
  if (item.maxChars !== undefined && (!isInt(item.maxChars) || item.maxChars < 1)) {
    errors.push({ path: `${path}.maxChars`, message: 'must be an integer >= 1' });
  }
  if (
    item.role !== undefined &&
    (typeof item.role !== 'string' || !(PROVIDER_ROLES as readonly string[]).includes(item.role))
  ) {
    errors.push({ path: `${path}.role`, message: `must be one of: ${PROVIDER_ROLES.join(', ')}` });
  }
  if (item.vramMB !== undefined && (!isInt(item.vramMB) || item.vramMB < 0)) {
    errors.push({ path: `${path}.vramMB`, message: 'must be an integer >= 0' });
  }

  // Conditional rules from manifest.schema.json
  if (item.id === 'channel.send') {
    if (item.supportedParts === undefined) {
      errors.push({
        path: `${path}.supportedParts`,
        message: 'required when feature id is "channel.send"',
      });
    }
    if (item.supportsReplyTo === undefined) {
      errors.push({
        path: `${path}.supportsReplyTo`,
        message: 'required when feature id is "channel.send"',
      });
    }
  }
  if (item.kind === 'context-provider') {
    if (item.priority === undefined) {
      errors.push({
        path: `${path}.priority`,
        message: 'required when feature kind is "context-provider"',
      });
    }
    if (item.maxChars === undefined) {
      errors.push({
        path: `${path}.maxChars`,
        message: 'required when feature kind is "context-provider"',
      });
    }
  }
}

function validatePermission(item: unknown, path: string, errors: ValidationError[]): void {
  if (!isRecord(item)) {
    errors.push({ path, message: 'must be an object' });
    return;
  }
  checkAdditionalProps(item, PERMISSION_KEYS, path, errors);

  if (typeof item.id !== 'string' || !(PERMISSION_IDS as readonly string[]).includes(item.id)) {
    errors.push({ path: `${path}.id`, message: 'must be a valid v1 permission id' });
  }
  if (item.scope !== undefined && !isRecord(item.scope)) {
    errors.push({ path: `${path}.scope`, message: 'must be an object' });
  }
  if (
    item.policy !== undefined &&
    (typeof item.policy !== 'string' ||
      !(APPROVAL_POLICIES as readonly string[]).includes(item.policy))
  ) {
    errors.push({
      path: `${path}.policy`,
      message: `must be one of: ${APPROVAL_POLICIES.join(', ')}`,
    });
  }
  if (item.reason !== undefined && typeof item.reason !== 'string') {
    errors.push({ path: `${path}.reason`, message: 'must be a string' });
  }
}

function validateManagedProcess(item: unknown, path: string, errors: ValidationError[]): void {
  if (!isRecord(item)) {
    errors.push({ path, message: 'must be an object' });
    return;
  }
  checkAdditionalProps(item, MANAGED_PROCESS_KEYS, path, errors);

  if (!isNonEmptyString(item.id) || !PROCESS_ID_RE.test(item.id)) {
    errors.push({ path: `${path}.id`, message: 'must be a valid managed process id' });
  }
  if (!isNonEmptyString(item.name)) {
    errors.push({ path: `${path}.name`, message: 'must be a non-empty string' });
  }
  if (
    !Array.isArray(item.command) ||
    item.command.length === 0 ||
    !item.command.every((c) => isNonEmptyString(c))
  ) {
    errors.push({ path: `${path}.command`, message: 'must be a non-empty array of strings' });
  }
  if (item.cwd !== undefined && typeof item.cwd !== 'string') {
    errors.push({ path: `${path}.cwd`, message: 'must be a string' });
  }
  if (item.ports !== undefined) {
    if (!Array.isArray(item.ports)) {
      errors.push({ path: `${path}.ports`, message: 'must be an array' });
    } else {
      for (let i = 0; i < item.ports.length; i++) {
        const p = item.ports[i];
        const pp = `${path}.ports[${i}]`;
        if (!isRecord(p)) {
          errors.push({ path: pp, message: 'must be an object' });
          continue;
        }
        checkAdditionalProps(p, PORT_KEYS, pp, errors);
        if (!isNonEmptyString(p.key)) {
          errors.push({ path: `${pp}.key`, message: 'must be a non-empty string' });
        }
        if (!isInt(p.default) || p.default < 1024 || p.default > 65535) {
          errors.push({ path: `${pp}.default`, message: 'must be an integer in 1024..65535' });
        }
        if (p.required !== undefined && typeof p.required !== 'boolean') {
          errors.push({ path: `${pp}.required`, message: 'must be a boolean' });
        }
      }
    }
  }
  if (item.markers !== undefined) {
    if (!Array.isArray(item.markers) || !item.markers.every((m) => isNonEmptyString(m))) {
      errors.push({ path: `${path}.markers`, message: 'must be an array of non-empty strings' });
    }
  }
  if (item.health !== undefined) {
    const hp = `${path}.health`;
    if (!isRecord(item.health)) {
      errors.push({ path: hp, message: 'must be an object' });
    } else {
      checkAdditionalProps(item.health, HEALTH_KEYS, hp, errors);
      if (item.health.kind !== 'http' && item.health.kind !== 'port' && item.health.kind !== 'none') {
        errors.push({ path: `${hp}.kind`, message: 'must be one of: http, port, none' });
      }
      if (item.health.portKey !== undefined && typeof item.health.portKey !== 'string') {
        errors.push({ path: `${hp}.portKey`, message: 'must be a string' });
      }
      if (item.health.path !== undefined && typeof item.health.path !== 'string') {
        errors.push({ path: `${hp}.path`, message: 'must be a string' });
      }
      if (
        item.health.okWhen !== undefined &&
        item.health.okWhen !== 'any' &&
        item.health.okWhen !== 'status-ok'
      ) {
        errors.push({ path: `${hp}.okWhen`, message: 'must be one of: any, status-ok' });
      }
    }
  }
  if (item.readyTimeoutSec !== undefined && (!isInt(item.readyTimeoutSec) || item.readyTimeoutSec < 1)) {
    errors.push({ path: `${path}.readyTimeoutSec`, message: 'must be an integer >= 1' });
  }
}

export function validateManifest(
  input: unknown,
  coreApiVersion: string = CORE_API_VERSION,
): ValidationResult<PluginManifest> {
  const errors: ValidationError[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: [{ path: '$', message: 'manifest must be a JSON object' }] };
  }

  checkAdditionalProps(input, TOP_LEVEL_KEYS, '$', errors);

  if (!isNonEmptyString(input.id) || !PLUGIN_ID_RE.test(input.id)) {
    errors.push({ path: '$.id', message: 'must match "<author>.<name>" lowercase format' });
  }
  if (!isNonEmptyString(input.name)) {
    errors.push({ path: '$.name', message: 'must be a non-empty string' });
  }
  if (input.description !== undefined && typeof input.description !== 'string') {
    errors.push({ path: '$.description', message: 'must be a string' });
  }
  if (!isNonEmptyString(input.version) || !SEMVER_RE.test(input.version)) {
    errors.push({ path: '$.version', message: 'must be a valid SemVer string' });
  }
  if (!isNonEmptyString(input.apiVersion)) {
    errors.push({ path: '$.apiVersion', message: 'must be a non-empty string' });
  } else {
    const compat = checkApiVersion(input.apiVersion, coreApiVersion);
    if (!compat.ok) {
      errors.push({ path: '$.apiVersion', message: compat.message });
    }
  }
  if (
    input.category !== undefined &&
    (typeof input.category !== 'string' ||
      !(PLUGIN_CATEGORIES as readonly string[]).includes(input.category))
  ) {
    errors.push({
      path: '$.category',
      message: `must be one of: ${PLUGIN_CATEGORIES.join(', ')}`,
    });
  }

  // entry
  if (!isRecord(input.entry)) {
    errors.push({ path: '$.entry', message: 'must be an object' });
  } else {
    checkAdditionalProps(input.entry, ENTRY_KEYS, '$.entry', errors);
    if (
      !Array.isArray(input.entry.command) ||
      input.entry.command.length === 0 ||
      !input.entry.command.every((c) => isNonEmptyString(c))
    ) {
      errors.push({
        path: '$.entry.command',
        message: 'must be a non-empty array of non-empty strings',
      });
    }
    if (input.entry.transport !== 'stdio') {
      errors.push({ path: '$.entry.transport', message: 'must be "stdio" in v1' });
    }
    if (input.entry.cwd !== undefined && !isNonEmptyString(input.entry.cwd)) {
      errors.push({ path: '$.entry.cwd', message: 'must be a non-empty string' });
    }
  }

  // features
  if (!Array.isArray(input.features) || input.features.length === 0) {
    errors.push({ path: '$.features', message: 'must be a non-empty array' });
  } else {
    for (let i = 0; i < input.features.length; i++) {
      validateFeature(input.features[i], `$.features[${i}]`, errors);
    }
  }

  // permissions
  if (!Array.isArray(input.permissions)) {
    errors.push({ path: '$.permissions', message: 'must be an array' });
  } else {
    for (let i = 0; i < input.permissions.length; i++) {
      validatePermission(input.permissions[i], `$.permissions[${i}]`, errors);
    }
  }

  // managedProcesses
  if (input.managedProcesses !== undefined) {
    if (!Array.isArray(input.managedProcesses)) {
      errors.push({ path: '$.managedProcesses', message: 'must be an array' });
    } else {
      for (let i = 0; i < input.managedProcesses.length; i++) {
        validateManagedProcess(input.managedProcesses[i], `$.managedProcesses[${i}]`, errors);
      }
    }
  }

  if (input.configSchema !== undefined && !isNonEmptyString(input.configSchema)) {
    errors.push({ path: '$.configSchema', message: 'must be a non-empty string' });
  }
  if (
    input.secretsDelivery !== undefined &&
    (typeof input.secretsDelivery !== 'string' ||
      !(SECRETS_DELIVERIES as readonly string[]).includes(input.secretsDelivery))
  ) {
    errors.push({
      path: '$.secretsDelivery',
      message: `must be one of: ${SECRETS_DELIVERIES.join(', ')}`,
    });
  }
  if (input.customPanel !== undefined) {
    if (!isRecord(input.customPanel)) {
      errors.push({ path: '$.customPanel', message: 'must be an object' });
    } else {
      checkAdditionalProps(input.customPanel, CUSTOM_PANEL_KEYS, '$.customPanel', errors);
      if (!isNonEmptyString(input.customPanel.title)) {
        errors.push({ path: '$.customPanel.title', message: 'must be a non-empty string' });
      }
      if (!isNonEmptyString(input.customPanel.entry)) {
        errors.push({ path: '$.customPanel.entry', message: 'must be a non-empty string' });
      }
    }
  }

  // platforms
  if (!Array.isArray(input.platforms) || input.platforms.length === 0) {
    errors.push({ path: '$.platforms', message: 'must be a non-empty array' });
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < input.platforms.length; i++) {
      const plat = input.platforms[i];
      if (typeof plat !== 'string' || !(PLATFORMS as readonly string[]).includes(plat)) {
        errors.push({
          path: `$.platforms[${i}]`,
          message: `must be one of: ${PLATFORMS.join(', ')}`,
        });
      } else if (seen.has(plat)) {
        errors.push({ path: `$.platforms[${i}]`, message: 'duplicate platform' });
      } else {
        seen.add(plat);
      }
    }
  }

  if (input.license !== undefined && !isNonEmptyString(input.license)) {
    errors.push({ path: '$.license', message: 'must be a non-empty string' });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: input as unknown as PluginManifest };
}
