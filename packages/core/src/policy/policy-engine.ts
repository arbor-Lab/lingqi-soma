/**
 * Three-tier permission & policy engine (RFC-0001 v2 Section 10).
 * Enforces core hard baselines (actuator.shell is ALWAYS deny), scope allowTargets,
 * core-counted daily quotas, runtime approval suspension (ask-on-call), and audit logging.
 */

import type { ApprovalPolicy, PermissionId } from '@companionbot/protocol';
import type { AuditLog } from './audit-log.js';

/** Permissions permanently denied by core security baseline (RFC Section 2.2 & 10.2). */
export const CORE_HARD_DENY_PERMISSIONS: ReadonlySet<PermissionId> = new Set<PermissionId>([
  'actuator.shell',
]);

export interface PermissionScope {
  allowTargets?: string[];
  paths?: string[];
  dailyQuota?: number;
}

export interface PolicyEvaluationRequest {
  pluginId: string;
  feature: string;
  permissionId: PermissionId;
  reason: string;
  target?: string;
  paramsSummary?: string;
  manifestPolicy?: ApprovalPolicy;
  userPolicy?: ApprovalPolicy;
  scope?: PermissionScope;
  dailyQuota?: number;
}

export interface PendingApproval {
  approvalId: string;
  pluginId: string;
  feature: string;
  permissionId: PermissionId;
  reason: string;
  paramsSummary: string;
  createdAt: string;
}

export type PolicyDecision =
  | { allowed: true; policy: ApprovalPolicy; approvalId?: string }
  | { allowed: false; policy: ApprovalPolicy; code: string; reason: string };

const POLICY_RANK: Record<ApprovalPolicy, number> = {
  'auto-allow': 0,
  'ask-on-call': 1,
  deny: 2,
};

function stricterPolicy(a: ApprovalPolicy, b: ApprovalPolicy): ApprovalPolicy {
  return POLICY_RANK[a] >= POLICY_RANK[b] ? a : b;
}

export class PolicyEngine {
  private readonly auditLog?: AuditLog;
  private readonly onApprovalRequired?: (pending: PendingApproval) => void;
  private readonly nowFn: () => Date;
  private readonly quotaCounts = new Map<string, number>();
  private readonly pendingApprovals = new Map<
    string,
    {
      info: PendingApproval;
      resolve: (approved: boolean, note?: string) => void;
    }
  >();
  private nextApprovalSeq = 1;

  constructor(options?: {
    auditLog?: AuditLog;
    onApprovalRequired?: (pending: PendingApproval) => void;
    now?: () => Date;
  }) {
    this.auditLog = options?.auditLog;
    this.onApprovalRequired = options?.onApprovalRequired;
    this.nowFn = options?.now ?? (() => new Date());
  }

  private dayKey(): string {
    return this.nowFn().toISOString().slice(0, 10);
  }

  private quotaKey(pluginId: string, feature: string): string {
    return `${pluginId}::${feature}::${this.dayKey()}`;
  }

  getQuotaCount(pluginId: string, feature: string): number {
    return this.quotaCounts.get(this.quotaKey(pluginId, feature)) ?? 0;
  }

  listPendingApprovals(): PendingApproval[] {
    return Array.from(this.pendingApprovals.values()).map((entry) => entry.info);
  }

  resolveApproval(approvalId: string, approved: boolean, note?: string): boolean {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) return false;
    this.pendingApprovals.delete(approvalId);
    entry.resolve(approved, note);
    return true;
  }

  async evaluate(req: PolicyEvaluationRequest): Promise<PolicyDecision> {
    const started = Date.now();
    const paramsSummary = req.paramsSummary ?? '';

    // 1. Core hard security baseline (cannot be loosened even if auto-allow is requested).
    if (CORE_HARD_DENY_PERMISSIONS.has(req.permissionId)) {
      const reason = `permission "${req.permissionId}" is permanently denied by core security baseline`;
      this.auditLog?.record({
        pluginId: req.pluginId,
        feature: req.feature,
        permissionId: req.permissionId,
        policy: 'deny',
        outcome: 'denied',
        reason,
        paramsSummary,
        durationMs: Date.now() - started,
      });
      return { allowed: false, policy: 'deny', code: 'hard_baseline_deny', reason };
    }

    // 2. Effective approval tier: user can tighten, defaults to ask-on-call.
    const basePolicy: ApprovalPolicy = req.manifestPolicy ?? 'ask-on-call';
    const effectivePolicy: ApprovalPolicy = req.userPolicy
      ? stricterPolicy(basePolicy, req.userPolicy)
      : basePolicy;

    if (effectivePolicy === 'deny') {
      const reason = `feature "${req.feature}" is denied by policy`;
      this.auditLog?.record({
        pluginId: req.pluginId,
        feature: req.feature,
        permissionId: req.permissionId,
        policy: effectivePolicy,
        outcome: 'denied',
        reason,
        paramsSummary,
        durationMs: Date.now() - started,
      });
      return { allowed: false, policy: effectivePolicy, code: 'policy_deny', reason };
    }

    // 3. Scope check: allowTargets
    const allowTargets = req.scope?.allowTargets;
    if (Array.isArray(allowTargets) && !allowTargets.includes('*')) {
      if (!req.target || !allowTargets.includes(req.target)) {
        const reason = `target "${req.target ?? ''}" is outside allowTargets scope`;
        this.auditLog?.record({
          pluginId: req.pluginId,
          feature: req.feature,
          permissionId: req.permissionId,
          policy: effectivePolicy,
          outcome: 'denied',
          reason,
          paramsSummary,
          durationMs: Date.now() - started,
        });
        return { allowed: false, policy: effectivePolicy, code: 'scope_target_denied', reason };
      }
    }

    // 4. Core-enforced daily quota check
    const quotaLimit = req.dailyQuota ?? req.scope?.dailyQuota;
    const qKey = this.quotaKey(req.pluginId, req.feature);
    const currentCount = this.quotaCounts.get(qKey) ?? 0;
    if (typeof quotaLimit === 'number' && quotaLimit >= 0 && currentCount >= quotaLimit) {
      const reason = `daily quota exceeded (${currentCount}/${quotaLimit}) for "${req.feature}"`;
      this.auditLog?.record({
        pluginId: req.pluginId,
        feature: req.feature,
        permissionId: req.permissionId,
        policy: effectivePolicy,
        outcome: 'denied',
        reason,
        paramsSummary,
        durationMs: Date.now() - started,
      });
      return { allowed: false, policy: effectivePolicy, code: 'daily_quota_exceeded', reason };
    }

    // 5. auto-allow path
    if (effectivePolicy === 'auto-allow') {
      this.quotaCounts.set(qKey, currentCount + 1);
      this.auditLog?.record({
        pluginId: req.pluginId,
        feature: req.feature,
        permissionId: req.permissionId,
        policy: effectivePolicy,
        outcome: 'allowed',
        reason: req.reason,
        paramsSummary,
        durationMs: Date.now() - started,
      });
      return { allowed: true, policy: effectivePolicy };
    }

    // 6. ask-on-call path: suspend until user approves or rejects
    const approvalId = `apr_${this.nextApprovalSeq++}`;
    const info: PendingApproval = {
      approvalId,
      pluginId: req.pluginId,
      feature: req.feature,
      permissionId: req.permissionId,
      reason: req.reason,
      paramsSummary,
      createdAt: this.nowFn().toISOString(),
    };

    const decision = await new Promise<{ approved: boolean; note?: string }>((resolveWait) => {
      this.pendingApprovals.set(approvalId, {
        info,
        resolve: (approved, note) => resolveWait({ approved, note }),
      });
      this.onApprovalRequired?.(info);
    });

    if (!decision.approved) {
      const reason = decision.note || `user rejected approval for "${req.feature}"`;
      this.auditLog?.record({
        pluginId: req.pluginId,
        feature: req.feature,
        permissionId: req.permissionId,
        policy: effectivePolicy,
        outcome: 'rejected',
        reason,
        paramsSummary,
        durationMs: Date.now() - started,
      });
      return { allowed: false, policy: effectivePolicy, code: 'user_rejected', reason };
    }

    // Re-check quota at approval time to prevent concurrent overshoot
    const latestCount = this.quotaCounts.get(qKey) ?? 0;
    if (typeof quotaLimit === 'number' && quotaLimit >= 0 && latestCount >= quotaLimit) {
      const reason = `daily quota exceeded (${latestCount}/${quotaLimit}) for "${req.feature}"`;
      this.auditLog?.record({
        pluginId: req.pluginId,
        feature: req.feature,
        permissionId: req.permissionId,
        policy: effectivePolicy,
        outcome: 'denied',
        reason,
        paramsSummary,
        durationMs: Date.now() - started,
      });
      return { allowed: false, policy: effectivePolicy, code: 'daily_quota_exceeded', reason };
    }

    this.quotaCounts.set(qKey, latestCount + 1);
    this.auditLog?.record({
      pluginId: req.pluginId,
      feature: req.feature,
      permissionId: req.permissionId,
      policy: effectivePolicy,
      outcome: 'approved',
      reason: decision.note || req.reason,
      paramsSummary,
      durationMs: Date.now() - started,
    });
    return { allowed: true, policy: effectivePolicy, approvalId };
  }
}
