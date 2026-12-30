/**
 * Persona content pack loader & prompt renderer (RFC-0001 v2 Section 4 & 12).
 * Purely data-driven: loads user-supplied persona files on demand with UTF-8 BOM stripping.
 */

import { existsSync, readFileSync } from 'node:fs';

export interface PersonaPack {
  id?: string;
  name?: string;
  identity: string;
  examples?: string[];
  rules?: string[];
}

export function loadPersonaFromFiles(options: {
  personaPath: string;
  examplesPath?: string;
  id?: string;
  name?: string;
}): PersonaPack {
  const identity = existsSync(options.personaPath)
    ? readFileSync(options.personaPath, 'utf8').replace(/^\uFEFF/, '').trim()
    : '';

  let examples: string[] = [];
  if (options.examplesPath && existsSync(options.examplesPath)) {
    const raw = readFileSync(options.examplesPath, 'utf8').replace(/^\uFEFF/, '');
    examples = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));
  }

  return {
    ...(options.id ? { id: options.id } : {}),
    ...(options.name ? { name: options.name } : {}),
    identity,
    ...(examples.length > 0 ? { examples } : {}),
  };
}

export function renderPersonaPrompt(pack: PersonaPack): string {
  const blocks: string[] = [];
  if (pack.identity.trim()) {
    blocks.push(pack.identity.trim());
  }
  if (pack.rules && pack.rules.length > 0) {
    const cleanRules = pack.rules.map((r) => r.trim()).filter(Boolean);
    if (cleanRules.length > 0) {
      blocks.push(cleanRules.join('\n'));
    }
  }
  if (pack.examples && pack.examples.length > 0) {
    const cleanExamples = pack.examples.map((e) => e.trim()).filter(Boolean);
    if (cleanExamples.length > 0) {
      blocks.push(`说话风格参考：\n${cleanExamples.join('\n')}`);
    }
  }
  return blocks.join('\n\n');
}
