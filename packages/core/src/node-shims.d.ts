interface ImportMeta {
  url: string;
}

declare function structuredClone<T>(value: T): T;

type TimerHandle = { unref?: () => void };
declare function setTimeout(fn: () => void, ms?: number): TimerHandle;
declare function clearTimeout(handle: TimerHandle | undefined): void;

declare const console: {
  log(...args: unknown[]): void;
};

declare const process: {
  pid: number;
  platform: string;
  execPath: string;
  argv: string[];
  env: Record<string, string | undefined>;
  on(event: 'SIGINT' | 'SIGTERM', listener: () => void): void;
  exit(code?: number): never;
};

declare class AbortSignal {
  readonly aborted: boolean;
}

declare class AbortController {
  readonly signal: AbortSignal;
  abort(): void;
}

declare class TextDecoder {
  decode(input?: Uint8Array, options?: { stream?: boolean }): string;
}

interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
  readonly body: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
    };
  } | null;
}

declare function fetch(
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
): Promise<FetchResponse>;

declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, options?: { recursive?: boolean; mode?: number }): string | undefined;
  export function mkdtempSync(prefix: string): string;
  export function readFileSync(path: string, encoding: 'utf8' | 'utf-8'): string;
  export function writeFileSync(
    path: string,
    data: string,
    options?: { encoding?: 'utf8' | 'utf-8'; mode?: number },
  ): void;
  export function appendFileSync(
    path: string,
    data: string,
    options?: { encoding?: 'utf8' | 'utf-8' },
  ): void;
  export function renameSync(oldPath: string, newPath: string): void;
  export function chmodSync(path: string, mode: number): void;
  export function unlinkSync(path: string): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function readdirSync(path: string): string[];
  export function statSync(path: string): {
    isDirectory(): boolean;
    isFile(): boolean;
    mtimeMs: number;
    size: number;
  };
}

declare module 'node:sqlite' {
  export interface StatementSync {
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Array<Record<string, unknown>>;
  }
  export class DatabaseSync {
    constructor(location: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}

declare module 'node:path' {
  export function dirname(p: string): string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
}

declare module 'node:os' {
  export function tmpdir(): string;
}

declare module 'node:url' {
  export function fileURLToPath(url: string): string;
}

declare module 'node:crypto' {
  export function randomBytes(size: number): { toString(encoding: 'hex'): string };
}

declare module 'node:http' {
  export interface IncomingMessage {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    on(event: 'data', listener: (chunk: Uint8Array | string) => void): this;
    on(event: 'end', listener: () => void): this;
  }
  export interface ServerResponse {
    writeHead(statusCode: number, headers?: Record<string, string>): this;
    write(chunk: string): boolean;
    end(chunk?: string): void;
  }
  export interface Server {
    listen(port: number, host: string, cb?: () => void): this;
    address(): { port: number; address: string } | string | null;
    close(cb?: (err?: Error) => void): this;
  }
  export function createServer(
    listener: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
  ): Server;
}

declare module 'node:child_process' {
  export interface ReadableStreamLike {
    setEncoding?(encoding: string): void;
    on(event: 'data', listener: (chunk: string | { toString(enc?: string): string }) => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
  }
  export interface WritableStreamLike {
    writable: boolean;
    write(chunk: string): boolean;
    end(): void;
    on(event: 'error', listener: (err: Error) => void): this;
  }
  export interface ChildProcess {
    pid?: number;
    killed: boolean;
    exitCode: number | null;
    stdin: WritableStreamLike | null;
    stdout: ReadableStreamLike | null;
    stderr: ReadableStreamLike | null;
    kill(signal?: string | number): boolean;
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    once(event: 'exit', listener: (code: number | null, signal: string | null) => void): this;
    once(event: 'error', listener: (err: Error) => void): this;
  }
  export interface SpawnOptions {
    cwd?: string;
    env?: Record<string, string | undefined>;
    stdio?: 'pipe' | 'ignore' | Array<'pipe' | 'ignore'>;
    windowsHide?: boolean;
  }
  export function spawn(command: string, args: string[], options?: SpawnOptions): ChildProcess;
}

declare module 'node:readline' {
  import type { ReadableStreamLike } from 'node:child_process';
  export interface Interface {
    on(event: 'line', listener: (line: string) => void): this;
    on(event: 'close', listener: () => void): this;
    close(): void;
  }
  export function createInterface(options: {
    input: ReadableStreamLike;
    crlfDelay?: number;
  }): Interface;
}

declare module 'node:test' {
  export function describe(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
}

declare module 'node:assert/strict' {
  export function equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
  export function notEqual<T>(actual: unknown, expected: T, message?: string): void;
  export function deepEqual<T>(actual: unknown, expected: T, message?: string): void;
  export function ok(value: unknown, message?: string): asserts value;
  export function match(string: string, regexp: RegExp, message?: string): void;
  export function throws(fn: () => unknown, error?: RegExp | ((err: unknown) => boolean)): void;
  export function rejects(
    fn: Promise<unknown> | (() => Promise<unknown>),
    error?: RegExp | ((err: unknown) => boolean),
  ): Promise<void>;
}
