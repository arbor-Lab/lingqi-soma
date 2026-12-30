/**
 * Feature Registry (RFC-0001 v2 Section 5.2 #3 & Section 6.1).
 * Tracks event-source / action / context-provider / provider features by plugin,
 * supports action invocation and priority-ordered context-provider enumeration,
 * and cleans up cleanly when a plugin stops or is disabled.
 */

import type {
  ActionExecuteParams,
  ActionExecuteResult,
  ContextGetParams,
  ContextGetResult,
  FeatureDeclaration,
  FeatureKind,
} from '@companionbot/protocol';

export interface PluginFeatureHandlers {
  invokeAction: (params: ActionExecuteParams) => Promise<ActionExecuteResult>;
  getContext: (params: ContextGetParams) => Promise<ContextGetResult>;
}

export interface RegisteredFeature {
  pluginId: string;
  feature: FeatureDeclaration;
  handlers: PluginFeatureHandlers;
}

export class FeatureRegistry {
  private readonly entries = new Map<string, RegisteredFeature>();

  private keyOf(pluginId: string, featureId: string): string {
    return `${pluginId}::${featureId}`;
  }

  registerPlugin(
    pluginId: string,
    features: FeatureDeclaration[],
    handlers: PluginFeatureHandlers,
  ): void {
    this.unregisterPlugin(pluginId);
    for (const feature of features) {
      this.entries.set(this.keyOf(pluginId, feature.id), {
        pluginId,
        feature,
        handlers,
      });
    }
  }

  unregisterPlugin(pluginId: string): void {
    for (const [key, entry] of this.entries.entries()) {
      if (entry.pluginId === pluginId) {
        this.entries.delete(key);
      }
    }
  }

  listAll(): RegisteredFeature[] {
    return Array.from(this.entries.values());
  }

  listByKind(kind: FeatureKind): RegisteredFeature[] {
    const matched = Array.from(this.entries.values()).filter((e) => e.feature.kind === kind);
    if (kind === 'context-provider') {
      // RFC Section 9.4: higher numeric priority is merged first.
      matched.sort((a, b) => (b.feature.priority ?? 0) - (a.feature.priority ?? 0));
    }
    return matched;
  }

  listContextProviders(): RegisteredFeature[] {
    return this.listByKind('context-provider');
  }

  findAction(featureId: string, pluginId?: string): RegisteredFeature | undefined {
    if (pluginId) {
      const exact = this.entries.get(this.keyOf(pluginId, featureId));
      return exact && exact.feature.kind === 'action' ? exact : undefined;
    }
    for (const entry of this.entries.values()) {
      if (entry.feature.kind === 'action' && entry.feature.id === featureId) {
        return entry;
      }
    }
    return undefined;
  }

  async invokeAction(
    featureId: string,
    params: ActionExecuteParams,
    pluginId?: string,
  ): Promise<ActionExecuteResult> {
    const entry = this.findAction(featureId, pluginId);
    if (!entry) {
      throw new Error(
        pluginId
          ? `Action "${featureId}" not registered for plugin "${pluginId}"`
          : `Action "${featureId}" is not registered`,
      );
    }
    return entry.handlers.invokeAction({
      ...params,
      action: params.action ?? featureId,
      feature: params.feature ?? featureId,
    });
  }
}
