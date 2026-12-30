import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AuditLog,
  McpStdioClient,
  PolicyEngine,
  type AuditEntry,
  type PendingApproval,
} from '../index.js';

describe('PolicyEngine & AuditLog (B3)', () => {
  it('hard-denies actuator.shell even when auto-allow is requested, and enforces allowTargets & dailyQuota', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b3-policy-'));
    const auditFile = join(dir, 'audit.jsonl');
    const fakeSecret = 'sk-fake-audit-secret-5555';

    try {
      const auditLog = new AuditLog(auditFile, { getSecrets: () => [fakeSecret] });
      const pendingList: PendingApproval[] = [];
      const engine = new PolicyEngine({
        auditLog,
        onApprovalRequired: (p) => pendingList.push(p),
      });

      // 1. actuator.shell is ALWAYS deny even if both manifestPolicy and userPolicy are auto-allow
      const shellRes = await engine.evaluate({
        pluginId: 'test.shell',
        feature: 'shell.exec',
        permissionId: 'actuator.shell',
        reason: 'try running command',
        manifestPolicy: 'auto-allow',
        userPolicy: 'auto-allow',
        paramsSummary: `cmd=whoami secret=${fakeSecret}`,
      });
      assert.equal(shellRes.allowed, false);
      if (!shellRes.allowed) {
        assert.equal(shellRes.code, 'hard_baseline_deny');
      }

      // 2. Scope allowTargets rejects out-of-scope target
      const scopeDenied = await engine.evaluate({
        pluginId: 'test.qq',
        feature: 'channel.send',
        permissionId: 'identity.send-as-user',
        reason: 'send message',
        target: 'stranger_999',
        manifestPolicy: 'auto-allow',
        scope: { allowTargets: ['owner_001'] },
      });
      assert.equal(scopeDenied.allowed, false);
      if (!scopeDenied.allowed) {
        assert.equal(scopeDenied.code, 'scope_target_denied');
      }

      // 3. Daily quota enforces limit (quota = 2)
      for (let i = 1; i <= 2; i++) {
        const okRes = await engine.evaluate({
          pluginId: 'test.douyin',
          feature: 'douyin.like',
          permissionId: 'actuator.browser',
          reason: `like #${i}`,
          manifestPolicy: 'auto-allow',
          dailyQuota: 2,
        });
        assert.equal(okRes.allowed, true);
      }
      const quotaDenied = await engine.evaluate({
        pluginId: 'test.douyin',
        feature: 'douyin.like',
        permissionId: 'actuator.browser',
        reason: 'like #3',
        manifestPolicy: 'auto-allow',
        dailyQuota: 2,
      });
      assert.equal(quotaDenied.allowed, false);
      if (!quotaDenied.allowed) {
        assert.equal(quotaDenied.code, 'daily_quota_exceeded');
      }

      // 4. ask-on-call suspends until approved, then continues and writes audit.jsonl
      let resolvedFlag = false;
      const askPromise = engine
        .evaluate({
          pluginId: 'test.douyin',
          feature: 'douyin.comment',
          permissionId: 'identity.send-as-user',
          reason: 'post comment',
          target: 'owner_001',
          scope: { allowTargets: ['owner_001'] },
          manifestPolicy: 'ask-on-call',
          paramsSummary: '{"text":"好看"}',
        })
        .then((r) => {
          resolvedFlag = true;
          return r;
        });

      // Give microtask a tick to ensure it is suspended and waiting
      await new Promise<void>((r) => setTimeout(r, 20));
      assert.equal(resolvedFlag, false);
      assert.equal(pendingList.length, 1);
      assert.equal(engine.listPendingApprovals().length, 1);

      const approvalId = pendingList[0].approvalId;
      assert.equal(engine.resolveApproval(approvalId, true, '主人已同意'), true);

      const askRes = await askPromise;
      assert.equal(askRes.allowed, true);
      assert.equal(engine.listPendingApprovals().length, 0);

      // Verify audit.jsonl records & secret redaction
      const rawAudit = readFileSync(auditFile, 'utf8');
      assert.equal(rawAudit.includes(fakeSecret), false);
      assert.equal(rawAudit.includes('[REDACTED]'), true);
      const entries = rawAudit
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as AuditEntry);
      assert.equal(entries.length, 6);
      assert.equal(entries[0].outcome, 'denied');
      assert.equal(entries[1].outcome, 'denied');
      assert.equal(entries[4].outcome, 'denied');
      assert.equal(entries[5].outcome, 'approved');
      assert.equal(entries[5].feature, 'douyin.comment');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Minimal McpStdioClient (B3)', () => {
  it('performs initialize handshake, tools/list, and tools/call against a Mock MCP Server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cb-b3-mcp-'));
    const serverScript = join(dir, 'mock-mcp.mjs');
    writeFileSync(
      serverScript,
      [
        "import readline from 'node:readline';",
        'const rl = readline.createInterface({ input: process.stdin });',
        "rl.on('line', (line) => {",
        '  if (!line.trim()) return;',
        '  const msg = JSON.parse(line);',
        "  if (msg.method === 'initialize') {",
        "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'mock-mcp', version: '0.1.0' }, capabilities: { tools: {} } } }));",
        "  } else if (msg.method === 'tools/list') {",
        "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'add', description: 'Add two numbers', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } } }] } }));",
        "  } else if (msg.method === 'tools/call') {",
        '    const { a, b } = msg.params.arguments;',
        "    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(a + b) }], isError: false } }));",
        '  }',
        '});',
      ].join('\n'),
      { encoding: 'utf8' },
    );

    const client = new McpStdioClient({ command: [process.execPath, serverScript] });
    try {
      const init = await client.connect();
      assert.equal(init.protocolVersion, '2024-11-05');

      const tools = await client.listTools();
      assert.equal(tools.length, 1);
      assert.equal(tools[0].name, 'add');

      const callRes = await client.callTool('add', { a: 19, b: 23 });
      assert.equal(callRes.isError, false);
      assert.equal(callRes.content[0].text, '42');
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
