import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateAstrBotWrapper } from '../src/generate.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const REL_MANIFEST = resolve(REPO_ROOT, 'packages', 'plugin-relationship', 'manifest.json');

function findPython() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const py314 = join(localAppData, 'Python', 'pythoncore-3.14-64', 'python.exe');
  if (localAppData && existsSync(py314)) return py314;
  return 'python';
}

describe('@companionbot/astrbot-wrapper generator', () => {
  it('generates valid metadata.yaml + py_compile-clean main.py with deterministic idempotency', () => {
    const out1 = mkdtempSync(join(tmpdir(), 'cb-m2-astr-1-'));
    const out2 = mkdtempSync(join(tmpdir(), 'cb-m2-astr-2-'));
    try {
      const r1 = generateAstrBotWrapper({ manifestPath: REL_MANIFEST, outDir: out1 });
      const r2 = generateAstrBotWrapper({ manifestPath: REL_MANIFEST, outDir: out2 });

      // Idempotent / deterministic output
      assert.equal(r1.metadataYaml, r2.metadataYaml);
      assert.equal(r1.mainPy, r2.mainPy);

      // metadata.yaml required AstrBot fields
      const meta = readFileSync(r1.metadataPath, 'utf8');
      assert.ok(meta.includes('name: astrbot_plugin_official_relationship'));
      assert.ok(meta.includes('author: official'));
      assert.ok(meta.includes('version: 0.1.0'));
      assert.ok(meta.includes('desc: '));

      // main.py bridge protocol literals & no absolute machine paths
      const py = readFileSync(r1.mainPyPath, 'utf8');
      for (const token of [
        '@register(',
        'class OfficialRelationshipAstrBotPlugin(Star):',
        '"initialize"',
        '"start"',
        '"stop"',
        '"health"',
        '"onConfigChanged"',
        '"context.get"',
        '"action.execute"',
        'relationship.context',
        'relationship.adjust',
        'relationship.experience',
        'relationship.forgive',
      ]) {
        assert.ok(py.includes(token), `expected main.py to include ${token}`);
      }
      assert.equal(py.includes('D:\\AI_Assistant'), false);
      assert.equal(py.includes('C:\\Users'), false);

      // Python syntax verification via py_compile
      const pyBin = findPython();
      const check = spawnSync(pyBin, ['-m', 'py_compile', r1.mainPyPath], { encoding: 'utf8' });
      assert.equal(check.status, 0, `py_compile failed: ${check.stderr}`);
    } finally {
      rmSync(out1, { recursive: true, force: true });
      rmSync(out2, { recursive: true, force: true });
    }
  });
});
