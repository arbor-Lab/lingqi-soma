/**
 * OpenAI-compatible Brain client (/v1/chat/completions) with non-streaming JSON,
 * SSE streaming parser, and Tool Calling support (RFC-0001 v2 Section 12.1).
 *
 * Note: v1 standardizes on OpenAI-compatible Chat Completions. Native DeepSeek/Anthropic
 * Messages endpoints are intentionally out of scope for B3 (tracked in M1 Plan Risk #4).
 */

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatMessage {
  role: ChatRole;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  stream?: boolean;
  temperature?: number;
  max_tokens?: number;
}

export interface ChatCompletionResponse {
  content: string;
  reasoningContent?: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  llmRttMs?: number;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
}

export interface OpenAICompatClientOptions {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}

interface RawChoiceMessage {
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: Array<{
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

interface RawStreamDelta {
  content?: string | null;
  reasoning_content?: string | null;
  tool_calls?: Array<{
    index?: number;
    id?: string;
    type?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

export class OpenAICompatClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(options: OpenAICompatClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 30000;
  }

  async complete(
    request: ChatCompletionRequest,
    onDelta?: (deltaText: string) => void,
  ): Promise<ChatCompletionResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();

    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
      stream: Boolean(request.stream),
    };
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools;
    }
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.max_tokens !== undefined) body.max_tokens = request.max_tokens;

    try {
      const fetchStart = Date.now();
      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Brain API HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }

      const parsed = request.stream
        ? await this.parseSseStream(res, onDelta)
        : this.parseJsonResponse(await res.json());
      parsed.llmRttMs = Date.now() - fetchStart;
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  }

  private parseJsonResponse(raw: unknown): ChatCompletionResponse {
    const data = raw as {
      choices?: Array<{ message?: RawChoiceMessage; finish_reason?: string | null }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const choice = data?.choices?.[0];
    const msg = choice?.message;
    const toolCalls: ToolCall[] = (msg?.tool_calls ?? []).map((tc, idx) => ({
      id: tc.id || `call_${idx}`,
      type: 'function',
      function: {
        name: tc.function?.name ?? '',
        arguments: tc.function?.arguments ?? '{}',
      },
    }));

    return {
      content: typeof msg?.content === 'string' ? msg.content : '',
      reasoningContent:
        typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : undefined,
      toolCalls,
      finishReason: choice?.finish_reason ?? null,
      usage: data?.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          }
        : undefined,
    };
  }

  private async parseSseStream(
    res: {
      body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } } | null;
      text(): Promise<string>;
    },
    onDelta?: (deltaText: string) => void,
  ): Promise<ChatCompletionResponse> {
    let content = '';
    let reasoning = '';
    let finishReason: string | null = null;
    const toolCallAcc = new Map<number, ToolCall>();

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let chunk: {
        choices?: Array<{ delta?: RawStreamDelta; finish_reason?: string | null }>;
      };
      try {
        chunk = JSON.parse(payload) as typeof chunk;
      } catch {
        return;
      }
      const choice = chunk.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta;
      if (!delta) return;

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        onDelta?.(delta.content);
      }
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
        reasoning += delta.reasoning_content;
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : 0;
          const existing = toolCallAcc.get(idx) ?? {
            id: tc.id || `call_${idx}`,
            type: 'function' as const,
            function: { name: '', arguments: '' },
          };
          if (tc.id) existing.id = tc.id;
          if (tc.function?.name) existing.function.name += tc.function.name;
          if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
          toolCallAcc.set(idx, existing);
        }
      }
    };

    if (res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) processLine(line);
      }
      if (buffer.trim()) processLine(buffer);
    } else {
      const fullText = await res.text();
      for (const line of fullText.split(/\r?\n/)) processLine(line);
    }

    const toolCalls = Array.from(toolCallAcc.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, tc]) => tc);

    return {
      content,
      reasoningContent: reasoning || undefined,
      toolCalls,
      finishReason,
    };
  }
}
