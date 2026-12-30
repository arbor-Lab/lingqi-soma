/**
 * Proactive action throttling, cooldown, quiet-hours, and daily-quota gate
 * (RFC-0001 v2 Section 5.4 #3).
 *
 * Intentionally provides ONLY the core throttling/quota framework; concrete
 * proactive trigger strategies are left to plugins (M2+).
 */

export interface ProactiveGateOptions {
  /** Minimum interval between proactive actions for the same key (default: 10 min). */
  cooldownMs?: number;
  /** Maximum proactive actions per day per key (default: 10). */
  dailyQuota?: number;
  /** Optional quiet hours in local clock (e.g. startHour: 23, endHour: 8). */
  quietHours?: { startHour: number; endHour: number };
  /** Injectable clock for deterministic testing. */
  now?: () => Date;
}

export type ProactiveDecision =
  | { allowed: true; remainingToday: number }
  | {
      allowed: false;
      code: 'cooldown' | 'daily_quota' | 'quiet_hours';
      retryAfterMs?: number;
      reason: string;
    };

export class ProactiveGate {
  private readonly cooldownMs: number;
  private readonly dailyQuota: number;
  private readonly quietHours?: { startHour: number; endHour: number };
  private readonly nowFn: () => Date;
  private readonly lastAt = new Map<string, number>();
  private readonly dailyCounts = new Map<string, number>();

  constructor(options: ProactiveGateOptions = {}) {
    this.cooldownMs = Math.max(0, options.cooldownMs ?? 600_000);
    this.dailyQuota = Math.max(0, options.dailyQuota ?? 10);
    this.quietHours = options.quietHours;
    this.nowFn = options.now ?? (() => new Date());
  }

  private dayKey(d: Date): string {
    return d.toISOString().slice(0, 10);
  }

  private isQuietHour(d: Date): boolean {
    if (!this.quietHours) return false;
    const hour = d.getHours();
    const { startHour, endHour } = this.quietHours;
    if (startHour === endHour) return false;
    if (startHour < endHour) {
      return hour >= startHour && hour < endHour;
    }
    // Overnight window, e.g. 23 -> 8
    return hour >= startHour || hour < endHour;
  }

  checkAndConsume(key: string, reason = ''): ProactiveDecision {
    const now = this.nowFn();
    const nowMs = now.getTime();

    if (this.isQuietHour(now)) {
      return {
        allowed: false,
        code: 'quiet_hours',
        reason: `proactive action "${key}" blocked during quiet hours${reason ? ` (${reason})` : ''}`,
      };
    }

    const prev = this.lastAt.get(key);
    if (prev !== undefined && nowMs - prev < this.cooldownMs) {
      const retryAfterMs = this.cooldownMs - (nowMs - prev);
      return {
        allowed: false,
        code: 'cooldown',
        retryAfterMs,
        reason: `proactive action "${key}" in cooldown (${retryAfterMs}ms remaining)`,
      };
    }

    const qKey = `${key}::${this.dayKey(now)}`;
    const used = this.dailyCounts.get(qKey) ?? 0;
    if (used >= this.dailyQuota) {
      return {
        allowed: false,
        code: 'daily_quota',
        reason: `proactive daily quota exceeded (${used}/${this.dailyQuota}) for "${key}"`,
      };
    }

    this.lastAt.set(key, nowMs);
    this.dailyCounts.set(qKey, used + 1);
    return {
      allowed: true,
      remainingToday: this.dailyQuota - (used + 1),
    };
  }

  getStats(key: string): { usedToday: number; dailyQuota: number; lastAtMs: number | null } {
    const now = this.nowFn();
    const qKey = `${key}::${this.dayKey(now)}`;
    return {
      usedToday: this.dailyCounts.get(qKey) ?? 0,
      dailyQuota: this.dailyQuota,
      lastAtMs: this.lastAt.get(key) ?? null,
    };
  }
}
