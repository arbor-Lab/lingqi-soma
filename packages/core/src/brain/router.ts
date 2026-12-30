/**
 * Role-based Brain router (RFC-0001 v2 Section 12.1).
 * Routes requests by ProviderRole (main / planner / vision / tts / memory)
 * and coordinates local VRAM exclusion via ModelArbiter when a route is local.
 */

import type { ProviderRole } from '@companionbot/protocol';
import type { ModelArbiter } from './arbiter.js';
import {
  OpenAICompatClient,
  type ChatCompletionRequest,
  type ChatCompletionResponse,
} from './openai-client.js';

export interface BrainRouteConfig {
  role: ProviderRole;
  baseUrl: string;
  model: string;
  apiKey?: string;
  stream?: boolean;
  local?: boolean;
  vramMB?: number;
  timeoutMs?: number;
}

export class BrainRouter {
  private readonly routes = new Map<ProviderRole, BrainRouteConfig>();
  private readonly arbiter?: ModelArbiter;

  constructor(options: { routes?: BrainRouteConfig[]; arbiter?: ModelArbiter } = {}) {
    this.arbiter = options.arbiter;
    for (const route of options.routes ?? []) {
      this.setRoute(route);
    }
  }

  setRoute(route: BrainRouteConfig): void {
    this.routes.set(route.role, route);
  }

  getRoute(role: ProviderRole): BrainRouteConfig | undefined {
    return this.routes.get(role);
  }

  listRoles(): ProviderRole[] {
    return Array.from(this.routes.keys());
  }

  async complete(
    role: ProviderRole,
    request: Omit<ChatCompletionRequest, 'model'> & { model?: string },
    onDelta?: (deltaText: string) => void,
  ): Promise<ChatCompletionResponse> {
    const route = this.routes.get(role);
    if (!route) {
      throw new Error(`No Brain route configured for role "${role}"`);
    }
    const model = request.model ?? route.model;
    const client = new OpenAICompatClient({
      baseUrl: route.baseUrl,
      apiKey: route.apiKey,
      timeoutMs: route.timeoutMs,
    });

    if (route.local && this.arbiter) {
      let response!: ChatCompletionResponse;
      await this.arbiter.ensureExclusive(model, async () => {
        response = await client.complete(
          { ...request, model, stream: request.stream ?? route.stream },
          onDelta,
        );
      });
      return response;
    }

    return client.complete({ ...request, model, stream: request.stream ?? route.stream }, onDelta);
  }
}
