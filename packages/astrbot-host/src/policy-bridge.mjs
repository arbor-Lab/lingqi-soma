/**
 * Core policy & EventBus bridge helpers for AstrBot compatibility host plugins.
 * Routes action execution through core PolicyEngine (three-tier approval + hard baseline deny)
 * and dispatches normalized channel.message.received events with handled:true double-reply guard.
 */

const HARD_DENIED_DEFAULT = new Set(['actuator.shell', 'actuator.input', 'sense.screen']);

function lookupManifestPermission(manifest, permissionId) {
  if (!manifest || !Array.isArray(manifest.permissions)) return undefined;
  return manifest.permissions.find((p) => p && p.id === permissionId);
}

/**
 * Execute an AstrBot plugin action through the Core PolicyEngine first.
 */
export async function executeAstrBotActionWithPolicy({
  policyEngine,
  registry,
  pluginId,
  manifest,
  featureId,
  params = {},
  permissionId = 'identity.send-as-user',
  userPolicy,
  reason,
  target,
}) {
  const declared = lookupManifestPermission(manifest, permissionId);
  const manifestPolicy =
    declared?.policy ?? (HARD_DENIED_DEFAULT.has(permissionId) ? 'deny' : 'ask-on-call');

  const decision = await policyEngine.evaluate({
    pluginId,
    feature: featureId,
    permissionId,
    reason: reason || `invoke AstrBot feature "${featureId}"`,
    target,
    paramsSummary: JSON.stringify(params ?? {}),
    manifestPolicy,
    userPolicy,
    scope: declared?.scope,
  });

  if (!decision.allowed) {
    return {
      status: 'rejected',
      errorCode: decision.code,
      error: decision.reason,
      policy: decision.policy,
    };
  }

  return registry.invokeAction(featureId, { params }, pluginId);
}

/**
 * Subscribe an AstrBot plugin to `channel.message.received` at high priority.
 * When the plugin returns `handled: true`, returns `{ handled: true }` so downstream
 * `isDefault: true` consumers (e.g. Brain) are skipped to prevent double replies.
 */
export function attachAstrBotMessageBridge({
  eventBus,
  registry,
  pluginId,
  priority = 50,
  onReply,
}) {
  return eventBus.subscribe(
    'channel.message.received',
    async (event) => {
      let res;
      try {
        res = await registry.invokeAction(
          'astrbot.message.handle',
          { params: { event } },
          pluginId,
        );
      } catch {
        return;
      }
      if (!res || res.status !== 'succeeded' || !res.data || typeof res.data !== 'object') {
        return;
      }
      const replies = Array.isArray(res.data.replies) ? res.data.replies : [];
      if (replies.length > 0 && typeof onReply === 'function') {
        await onReply(replies, event);
      }
      if (res.data.handled === true) {
        return { handled: true };
      }
    },
    {
      priority,
      isDefault: false,
      id: `astrbot-bridge:${pluginId}`,
    },
  );
}
