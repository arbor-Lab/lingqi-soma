/**
 * Append-only JSONL audit log (RFC-0001 v2 Section 10.3 #4).
 * Automatically redacts any known secret values before persisting.
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ApprovalPolicy, PermissionId } from '@companionbot/protocol';
import { redactSecrets } from '../config/secrets.js';

export type AuditOutcome = 'allowed' | 'approved' | 'rejected' | 'denied';

export interface AuditEntry {
  timestamp: string;
  pluginId: string;
  feature: string;
  permissionId: PermissionId;
  policy: ApprovalPolicy;
  outcome: AuditOutcome;
  reason: string;
  paramsSummary: string;
  durationMs?: number;
}

export class AuditLog {
  private readonly filePath: string;
  private readonly getSecrets?: () => Iterable<string>;

  constructor(filePath: string, options?: { getSecrets?: () => Iterable<string> }) {
    this.filePath = filePath;
    this.getSecrets = options?.getSecrets;
  }

  record(entry: Omit<AuditEntry, 'timestamp'> & { timestamp?: string }): AuditEntry {
    const secrets = this.getSecrets ? this.getSecrets() : [];
    const sanitized: AuditEntry = {
      timestamp: entry.timestamp ?? new Date().toISOString(),
      pluginId: entry.pluginId,
      feature: entry.feature,
      permissionId: entry.permissionId,
      policy: entry.policy,
      outcome: entry.outcome,
      reason: redactSecrets(entry.reason, secrets),
      paramsSummary: redactSecrets(entry.paramsSummary, secrets).slice(0, 500),
      ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    };
    mkdirSync(dirname(this.filePath), { recursive: true });
    appendFileSync(this.filePath, JSON.stringify(sanitized) + '\n', { encoding: 'utf8' });
    return sanitized;
  }
}
