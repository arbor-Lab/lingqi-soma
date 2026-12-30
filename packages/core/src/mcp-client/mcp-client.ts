/**
 * Minimal hand-written MCP Client over stdio JSON-RPC 2.0 (zero runtime dependencies).
 *
 * Implemented MCP surface:
 *   - initialize handshake + notifications/initialized
 *   - tools/list
 *   - tools/call
 *   - clean subprocess teardown + RPC timeout
 *
 * Explicitly NOT implemented in B3 (documented per M1 B3 task scope):
 *   - resources/list, resources/read, resources/subscribe
 *   - prompts/list, prompts/get
 *   - sampling/createMessage, roots/list, logging/setLevel
 *   - cursor pagination for tools/list
 *   - Streamable HTTP / SSE transports (stdio only)
 *   - server-initiated notifications / progress tokens
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';
import { RPC_ERROR_CODES } from '@companionbot/protocol';
import { RpcCallError } from '../plugin-host/plugin-instance.js';

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolCallResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  isError?: boolean;
}

export interface McpStdioClientOptions {
  command: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  clientName?: string;
  clientVersion?: string;
  rpcTimeoutMs?: number;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class McpStdioClient {
  private readonly options: McpStdioClientOptions;
  private readonly rpcTimeoutMs: number;
  private child: ChildProcess | null = null;
  private rl: ReadlineInterface | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private connected = false;

  constructor(options: McpStdioClientOptions) {
    if (!options.command || options.command.length === 0) {
      throw new Error('MCP server command must be a non-empty array');
    }
    this.options = options;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 5000;
  }

  async connect(): Promise<{ protocolVersion?: string; serverInfo?: Record<string, unknown> }> {
    if (this.connected) return {};
    const [bin, ...args] = this.options.command;
    const child = spawn(bin, args, {
      cwd: this.options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...(this.options.env ?? {}) },
    });
    this.child = child;

    child.once('exit', (code, signal) => {
      this.connected = false;
      this.rejectAllPending(
        new RpcCallError(
          RPC_ERROR_CODES.INTERNAL_ERROR,
          `MCP server exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
        ),
      );
    });
    child.once('error', (err) => {
      this.connected = false;
      this.rejectAllPending(new RpcCallError(RPC_ERROR_CODES.INTERNAL_ERROR, err.message));
    });
    child.stdin?.on('error', () => {
      // Handled by exit event.
    });

    if (child.stdout) {
      this.rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
      this.rl.on('line', (line) => this.handleLine(line));
    }

    const initRes = (await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: {
        name: this.options.clientName ?? 'companionbot-core',
        version: this.options.clientVersion ?? '0.1.0',
      },
    })) as { protocolVersion?: string; serverInfo?: Record<string, unknown> };

    this.notify('notifications/initialized', {});
    this.connected = true;
    return initRes ?? {};
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const res = (await this.request('tools/list', {})) as { tools?: McpToolDefinition[] };
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolCallResult> {
    const res = (await this.request('tools/call', { name, arguments: args })) as McpToolCallResult;
    return {
      content: Array.isArray(res?.content) ? res.content : [],
      isError: Boolean(res?.isError),
    };
  }

  async close(graceMs = 800): Promise<void> {
    this.connected = false;
    const child = this.child;
    if (child && child.exitCode === null) {
      try {
        child.stdin?.end();
      } catch {
        // Ignore.
      }
      await new Promise<void>((resolveWait) => {
        if (child.exitCode !== null) {
          resolveWait();
          return;
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolveWait();
        };
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore.
          }
          finish();
        }, graceMs);
        timer.unref?.();
        child.once('exit', finish);
        try {
          child.kill();
        } catch {
          finish();
        }
      });
    }
    this.rejectAllPending(new RpcCallError(RPC_ERROR_CODES.INTERNAL_ERROR, 'MCP client closed'));
    if (this.rl) {
      try {
        this.rl.close();
      } catch {
        // Ignore.
      }
      this.rl = null;
    }
    this.child = null;
  }

  private writeLine(obj: Record<string, unknown>): void {
    if (!this.child || !this.child.stdin || !this.child.stdin.writable) {
      throw new RpcCallError(RPC_ERROR_CODES.INTERNAL_ERROR, 'MCP server stdin is not writable');
    }
    this.child.stdin.write(JSON.stringify(obj) + '\n');
  }

  private notify(method: string, params: Record<string, unknown>): void {
    this.writeLine({ jsonrpc: '2.0', method, params });
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(
          new RpcCallError(
            RPC_ERROR_CODES.TIMEOUT,
            `MCP request "${method}" timed out after ${this.rpcTimeoutMs}ms`,
          ),
        );
      }, this.rpcTimeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        this.writeLine({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(msg.id);
      if (msg.error && typeof msg.error === 'object') {
        const err = msg.error as { code?: number; message?: string };
        pending.reject(
          new RpcCallError(
            typeof err.code === 'number' ? err.code : RPC_ERROR_CODES.INTERNAL_ERROR,
            String(err.message ?? 'MCP error'),
          ),
        );
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      this.pending.delete(id);
      req.reject(err);
    }
  }
}
