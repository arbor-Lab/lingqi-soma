/**
 * Managed external local processes declared in manifest.managedProcesses[]
 * (RFC-0001 v2 Section 6.2 #3 & Section 7).
 * Spawned alongside their owning plugin and torn down cleanly on plugin stop/disable.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import type { ManagedProcessDeclaration } from '@companionbot/protocol';
import type { Logger } from '../config/secrets.js';

interface RunningManagedProcess {
  spec: ManagedProcessDeclaration;
  child: ChildProcess;
  running: boolean;
}

export class ManagedProcessManager {
  private readonly pluginDir: string;
  private readonly specs: ManagedProcessDeclaration[];
  private readonly commandOverrides: Record<string, string>;
  private readonly logger?: Logger;
  private readonly active = new Map<string, RunningManagedProcess>();

  constructor(options: {
    pluginDir: string;
    specs: ManagedProcessDeclaration[];
    commandOverrides?: Record<string, string>;
    logger?: Logger;
  }) {
    this.pluginDir = options.pluginDir;
    this.specs = options.specs;
    this.commandOverrides = options.commandOverrides ?? {};
    this.logger = options.logger;
  }

  startAll(): void {
    for (const spec of this.specs) {
      if (this.active.get(spec.id)?.running) continue;
      const [rawBin, ...args] = spec.command;
      const bin = this.commandOverrides[rawBin] ?? rawBin;
      const cwd = spec.cwd ? resolve(this.pluginDir, spec.cwd) : this.pluginDir;
      const child = spawn(bin, args, {
        cwd,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      });
      const record: RunningManagedProcess = { spec, child, running: true };
      child.once('exit', () => {
        record.running = false;
      });
      child.once('error', (err) => {
        record.running = false;
        this.logger?.error(`Managed process "${spec.id}" error`, err);
      });
      this.active.set(spec.id, record);
    }
  }

  async stopAll(graceMs = 800): Promise<void> {
    const waits: Array<Promise<void>> = [];
    for (const record of this.active.values()) {
      if (!record.running || record.child.exitCode !== null) continue;
      waits.push(
        new Promise<void>((resolveWait) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            record.running = false;
            resolveWait();
          };
          const timer = setTimeout(() => {
            try {
              record.child.kill('SIGKILL');
            } catch {
              // Ignore if already exited.
            }
            finish();
          }, graceMs);
          timer.unref?.();
          record.child.once('exit', finish);
          try {
            record.child.kill();
          } catch {
            finish();
          }
        }),
      );
    }
    await Promise.all(waits);
    this.active.clear();
  }

  listStatus(): Array<{ id: string; pid: number | undefined; running: boolean }> {
    return Array.from(this.active.values()).map((r) => ({
      id: r.spec.id,
      pid: r.child.pid,
      running: r.running && r.child.exitCode === null,
    }));
  }
}
