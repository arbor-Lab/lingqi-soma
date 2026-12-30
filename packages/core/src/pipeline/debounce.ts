/**
 * Inbound message debouncer (default 1200ms window, RFC-0001 v2 Section 5.4 #2).
 * Coalesces rapid consecutive messages on the same key into a single merged batch.
 */

export interface DebounceBatch<T> {
  key: string;
  items: T[];
}

export class MessageDebouncer<T = string> {
  private readonly debounceMs: number;
  private readonly onFlush: (batch: DebounceBatch<T>) => void | Promise<void>;
  private readonly slots = new Map<
    string,
    { items: T[]; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(options: {
    debounceMs?: number;
    onFlush: (batch: DebounceBatch<T>) => void | Promise<void>;
  }) {
    this.debounceMs = Math.max(0, options.debounceMs ?? 1200);
    this.onFlush = options.onFlush;
  }

  push(key: string, item: T): void {
    const existing = this.slots.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      existing.items.push(item);
      existing.timer = setTimeout(() => this.flush(key), this.debounceMs);
      existing.timer.unref?.();
      return;
    }
    const timer = setTimeout(() => this.flush(key), this.debounceMs);
    timer.unref?.();
    this.slots.set(key, { items: [item], timer });
  }

  private flush(key: string): void {
    const slot = this.slots.get(key);
    if (!slot) return;
    clearTimeout(slot.timer);
    this.slots.delete(key);
    void this.onFlush({ key, items: slot.items });
  }

  cancelAll(): void {
    for (const slot of this.slots.values()) {
      clearTimeout(slot.timer);
    }
    this.slots.clear();
  }
}
