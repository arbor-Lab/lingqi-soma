/**
 * AstrBot plugin installer & RFC-0001 v2 manifest generator.
 * Zero external dependencies; never runs pip, never touches the network, never creates a venv.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../../protocol/dist/index.js';
import { parseYamlSubset } from './yaml-subset.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_RUNNER_PATH = resolve(HERE, '..', 'python', 'runner.py');

const SECRET_KEY_RE = /(?:key|token|secret|password)/i;

const ASTRBOT_TYPE_MAP = {
  string: 'string',
  text: 'string',
  int: 'integer',
  float: 'number',
  bool: 'boolean',
  list: 'array',
  object: 'object',
};

const RISKY_REQ_RE = /(?:^|\s)(?:git\+|hg\+|svn\+|bzr\+|https?:\/\/|--index-url|--extra-index-url|--find-links|-f\s|-e\s|--editable\b)/i;
const LOCAL_PATH_REQ_RE = /^(?:\.\.?[\\/]|[A-Za-z]:[\\/]|\/|file:\/\/)/;

const PY_STDLIB_HINTS = new Set([
  'asyncio', 'collections', 'datetime', 'functools', 'hashlib', 'hmac',
  'importlib', 'inspect', 'io', 'itertools', 'json', 'logging', 'math',
  'os', 'pathlib', 're', 'secrets', 'string', 'sys', 'time', 'typing',
  'urllib', 'uuid', 'dataclasses', 'enum', 'ast', 'copy', 'decimal',
]);

/**
 * Convert a raw plugin/feature name into a safe lowercase slug matching protocol rules.
 */
export function toSlug(raw, fallback = 'item') {
  const slug = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

/**
 * Convert AstrBot `_conf_schema.json` into JSON Schema Draft 2020-12.
 * Secret-looking fields are always tagged `format: "secret"`.
 */
export function parseConfSchema(rawJson) {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    throw new Error('_conf_schema.json must be a JSON object');
  }
  const properties = {};
  const secretFields = [];

  for (const [key, def] of Object.entries(rawJson)) {
    if (!def || typeof def !== 'object' || Array.isArray(def)) {
      continue;
    }
    const rawType = typeof def.type === 'string' ? def.type.toLowerCase() : 'string';
    const jsonType = ASTRBOT_TYPE_MAP[rawType] ?? 'string';
    const prop = {
      type: jsonType,
      ...(typeof def.description === 'string' ? { description: def.description } : {}),
      ...(def.default !== undefined ? { default: def.default } : {}),
      ...(Array.isArray(def.options) ? { enum: def.options } : {}),
      ...(typeof def.hint === 'string' ? { 'x-ui-hint': def.hint } : {}),
    };
    if (SECRET_KEY_RE.test(key) || def.format === 'secret') {
      prop.format = 'secret';
      secretFields.push(key);
    }
    if (rawType === 'text') {
      prop['x-ui-widget'] = 'textarea';
    }
    properties[key] = prop;
  }

  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties,
    additionalProperties: false,
    'x-secret-fields': secretFields,
  };
}

/**
 * Read-only parser for `requirements.txt`.
 * Never installs packages and never accesses the network.
 */
export function parseRequirementsTxt(content, { installedPackages } = {}) {
  const declared = [];
  const missing = [];
  const blockedDirectives = [];
  const installedSet = installedPackages ? new Set([...installedPackages].map((p) => p.toLowerCase())) : null;

  const lines = String(content || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (RISKY_REQ_RE.test(trimmed) || LOCAL_PATH_REQ_RE.test(trimmed)) {
      blockedDirectives.push({ line: i + 1, raw: trimmed, reason: 'disallowed_source_directive' });
      continue;
    }

    const pkgMatch = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(trimmed);
    if (!pkgMatch) {
      blockedDirectives.push({ line: i + 1, raw: trimmed, reason: 'unrecognized_requirement_syntax' });
      continue;
    }
    const pkgName = pkgMatch[1];
    declared.push(trimmed);

    const lower = pkgName.toLowerCase();
    const isInstalled = installedSet ? installedSet.has(lower) : PY_STDLIB_HINTS.has(lower);
    if (!isInstalled) {
      missing.push(trimmed);
    }
  }

  return {
    declared,
    missing,
    blockedDirectives,
    autoInstall: false,
  };
}

/**
 * Extract the first docstring line immediately following a `def` / `async def` line.
 */
function extractFirstDocLine(lines, defLineIndex) {
  for (let i = defLineIndex + 1; i < Math.min(lines.length, defLineIndex + 6); i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const tripleDouble = /^"""(.*)/.exec(trimmed);
    const tripleSingle = /^'''(.*)/.exec(trimmed);
    const match = tripleDouble || tripleSingle;
    if (match) {
      const rest = match[1].replace(/("""|''').*$/, '').trim();
      return rest;
    }
    break;
  }
  return '';
}

/**
 * Statically scan AstrBot `main.py` for Star classes and `@filter.*` decorators.
 */
export function scanMainPy(source) {
  const text = String(source || '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);

  const starClasses = [];
  const registers = [];
  const commands = [];
  const llmTools = [];
  const regexHandlers = [];
  const messageHandlers = [];

  /** @type {Array<{kind: string, arg: string, line: number}>} */
  let pendingDecorators = [];

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const regMatch = /^@register\(\s*(?:['"]([^'"]*)['"])?/.exec(trimmed);
    if (regMatch) {
      registers.push({ name: regMatch[1] ?? '', line: i + 1 });
      continue;
    }

    const classMatch = /^class\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*[^)]*\bStar\b[^)]*\)\s*:/.exec(trimmed);
    if (classMatch) {
      starClasses.push({ name: classMatch[1], line: i + 1 });
      pendingDecorators = [];
      continue;
    }

    const cmdMatch = /^@filter\.command\(\s*['"]([^'"]+)['"]/.exec(trimmed);
    if (cmdMatch) {
      pendingDecorators.push({ kind: 'command', arg: cmdMatch[1], line: i + 1 });
      continue;
    }

    const toolMatch = /^@filter\.llm_tool\(\s*(?:name\s*=\s*)?['"]([^'"]+)['"]/.exec(trimmed);
    if (toolMatch) {
      pendingDecorators.push({ kind: 'llm_tool', arg: toolMatch[1], line: i + 1 });
      continue;
    }

    const toolBareMatch = /^@filter\.llm_tool\(\s*\)/.exec(trimmed);
    if (toolBareMatch) {
      pendingDecorators.push({ kind: 'llm_tool', arg: '', line: i + 1 });
      continue;
    }

    const regexMatch = /^@filter\.regex\(\s*r?['"]([^'"]+)['"]/.exec(trimmed);
    if (regexMatch) {
      pendingDecorators.push({ kind: 'regex', arg: regexMatch[1], line: i + 1 });
      continue;
    }

    const evtMatch = /^@filter\.event_message_type\(\s*([^)]*)\)/.exec(trimmed);
    if (evtMatch) {
      pendingDecorators.push({ kind: 'event_message_type', arg: evtMatch[1].trim(), line: i + 1 });
      continue;
    }

    const defMatch = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmed);
    if (defMatch) {
      const fnName = defMatch[1];
      const doc = extractFirstDocLine(lines, i);
      for (const dec of pendingDecorators) {
        if (dec.kind === 'command') {
          commands.push({
            command: dec.arg,
            handler: fnName,
            description: doc || `Execute AstrBot command /${dec.arg}`,
            line: dec.line,
          });
        } else if (dec.kind === 'llm_tool') {
          const toolName = dec.arg || fnName;
          llmTools.push({
            name: toolName,
            handler: fnName,
            description: doc || `Invoke AstrBot LLM tool ${toolName}`,
            line: dec.line,
          });
        } else if (dec.kind === 'regex') {
          regexHandlers.push({
            pattern: dec.arg,
            handler: fnName,
            description: doc || `Handle message matching regex ${dec.arg}`,
            line: dec.line,
          });
        } else if (dec.kind === 'event_message_type') {
          messageHandlers.push({
            eventType: dec.arg || 'ALL',
            handler: fnName,
            description: doc || `Handle AstrBot message event (${dec.arg || 'ALL'})`,
            line: dec.line,
          });
        }
      }
      pendingDecorators = [];
      continue;
    }

    if (!trimmed.startsWith('@')) {
      pendingDecorators = [];
    }
  }

  return {
    starClasses,
    registers,
    commands,
    llmTools,
    regexHandlers,
    messageHandlers,
  };
}

/**
 * Parse an AstrBot plugin directory and produce a validated RFC-0001 v2 manifest
 * without installing dependencies, creating a venv, or executing plugin code.
 */
export function buildManifestFromAstrBotDir(sourceDir, options = {}) {
  const absSource = resolve(sourceDir);
  const metadataPath = join(absSource, 'metadata.yaml');
  const mainPyPath = join(absSource, 'main.py');

  if (!existsSync(metadataPath)) {
    throw new Error(`metadata.yaml not found in ${absSource}`);
  }
  if (!existsSync(mainPyPath)) {
    throw new Error(`main.py not found in ${absSource}`);
  }

  const metadata = parseYamlSubset(readFileSync(metadataPath, 'utf8'));
  const rawName = String(metadata.name || '').trim();
  if (!rawName) {
    throw new Error(`metadata.yaml missing required "name" field in ${absSource}`);
  }
  const version = String(metadata.version || '0.1.0').trim();
  const displayName = String(metadata.display_name || rawName).trim();
  const desc = String(metadata.desc || metadata.description || displayName).trim();

  const mainSource = readFileSync(mainPyPath, 'utf8');
  const scan = scanMainPy(mainSource);

  if (scan.starClasses.length === 0) {
    throw new Error(`No Star subclass found in ${mainPyPath}`);
  }

  const features = [];
  const seenFeatureIds = new Set();
  const pushFeature = (feat) => {
    if (seenFeatureIds.has(feat.id)) return;
    seenFeatureIds.add(feat.id);
    features.push(feat);
  };

  for (const cmd of scan.commands) {
    const slug = toSlug(cmd.command, 'cmd');
    pushFeature({
      id: `command.${slug}`,
      kind: 'action',
      exposeAsTool: false,
      description: cmd.description,
    });
  }

  for (const tool of scan.llmTools) {
    const slug = toSlug(tool.name, 'tool');
    pushFeature({
      id: `tool.${slug}`,
      kind: 'action',
      exposeAsTool: true,
      description: tool.description,
    });
  }

  const hasMessageHandling =
    scan.commands.length > 0 || scan.regexHandlers.length > 0 || scan.messageHandlers.length > 0;
  if (hasMessageHandling) {
    pushFeature({
      id: 'astrbot.message.handle',
      kind: 'action',
      exposeAsTool: false,
      description: 'Dispatch normalized channel.message.received events into AstrBot handlers.',
    });
    pushFeature({
      id: 'astrbot.events',
      kind: 'event-source',
      description: 'Emit normalized events from the AstrBot plugin to core.',
    });
  }

  if (features.length === 0) {
    throw new Error(`No supported AstrBot @filter decorators found in ${mainPyPath}`);
  }

  const pluginSlug = toSlug(rawName.replace(/^astrbot[_-]plugin[_-]/i, ''), 'plugin');
  const pluginId = `astrbot.${pluginSlug}`;

  const confPath = join(absSource, '_conf_schema.json');
  const configSchema = existsSync(confPath)
    ? parseConfSchema(JSON.parse(readFileSync(confPath, 'utf8').replace(/^\uFEFF/, '')))
    : null;

  const reqPath = join(absSource, 'requirements.txt');
  const requirements = existsSync(reqPath)
    ? parseRequirementsTxt(readFileSync(reqPath, 'utf8'), {
        installedPackages: options.installedPackages,
      })
    : { declared: [], missing: [], blockedDirectives: [], autoInstall: false };

  const runnerPyPath = options.runnerPath ? resolve(options.runnerPath) : DEFAULT_RUNNER_PATH;
  const pythonBin = options.pythonBin || 'python';

  const manifest = {
    id: pluginId,
    name: displayName,
    description: desc,
    version,
    apiVersion: '1.0',
    category: 'extension',
    entry: {
      command: [pythonBin, '-B', runnerPyPath, '--plugin-dir', absSource],
      transport: 'stdio',
    },
    features,
    // Default least-privilege permissions (RFC-0001 v2 Section 10).
    permissions: [
      {
        id: 'actuator.shell',
        policy: 'deny',
        reason: 'AstrBot plugins are permanently denied shell execution.',
      },
      {
        id: 'actuator.input',
        policy: 'deny',
        reason: 'AstrBot plugins are denied OS input simulation by default.',
      },
      {
        id: 'sense.screen',
        policy: 'deny',
        reason: 'AstrBot plugins are denied screen capture by default.',
      },
      {
        id: 'identity.send-as-user',
        scope: { dailyQuota: 50 },
        policy: 'ask-on-call',
        reason: 'Replies from AstrBot plugins require policy approval and daily quota tracking.',
      },
    ],
    managedProcesses: [],
    ...(configSchema ? { configSchema: 'config.schema.json' } : {}),
    secretsDelivery: 'rpc',
    platforms: ['windows', 'macos', 'linux'],
    ...(metadata.license ? { license: String(metadata.license) } : { license: 'MIT' }),
  };

  const validation = validateManifest(manifest);
  if (!validation.ok) {
    const detail = validation.errors.map((e) => `${e.path}: ${e.message}`).join('; ');
    throw new Error(`Generated manifest for "${pluginId}" failed protocol validation: ${detail}`);
  }

  return {
    manifest: validation.value,
    validation,
    configSchema,
    requirements,
    scan,
    metadata,
    venv: {
      enabled: false,
      path: '<dataDir>/.venv',
      created: false,
      mode: 'interface-only',
    },
  };
}

/**
 * Write generated manifest/config-schema/install metadata into `outDir`.
 * Never copies/mutates `sourceDir`, never installs pip deps, never creates a venv.
 */
export function installAstrBotPlugin({ sourceDir, outDir, runnerPath, pythonBin, installedPackages }) {
  const absOut = resolve(outDir);
  const built = buildManifestFromAstrBotDir(sourceDir, {
    runnerPath,
    pythonBin,
    installedPackages,
  });

  mkdirSync(absOut, { recursive: true });
  const manifestPath = join(absOut, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(built.manifest, null, 2) + '\n', 'utf8');

  let configSchemaPath = null;
  if (built.configSchema) {
    configSchemaPath = join(absOut, 'config.schema.json');
    writeFileSync(configSchemaPath, JSON.stringify(built.configSchema, null, 2) + '\n', 'utf8');
  }

  const installMetaPath = join(absOut, 'install-meta.json');
  writeFileSync(
    installMetaPath,
    JSON.stringify(
      {
        pluginId: built.manifest.id,
        sourceDir: resolve(sourceDir),
        requirements: built.requirements,
        venv: built.venv,
        scan: built.scan,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  return {
    ...built,
    outDir: absOut,
    manifestPath,
    configSchemaPath,
    installMetaPath,
  };
}
