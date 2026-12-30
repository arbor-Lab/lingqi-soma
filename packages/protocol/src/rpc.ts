/**
 * Frozen JSON-RPC 2.0 method signatures and error codes for stdio plugin transport
 * (RFC-0001 v2 Sections 8 & 9; M1 Plan Section 3.2).
 */

import type { EventEnvelope, MessagePart } from './event.js';
import type { PermissionDeclaration } from './manifest.js';

export type JsonRpcId = string | number;

export interface JsonRpcRequest<TParams = unknown> {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: TParams;
}

export interface JsonRpcNotification<TParams = unknown> {
  jsonrpc: '2.0';
  method: string;
  params?: TParams;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcResponse<TResult = unknown> =
  | { jsonrpc: '2.0'; id: JsonRpcId | null; result: TResult }
  | { jsonrpc: '2.0'; id: JsonRpcId | null; error: JsonRpcErrorObject };

export const RPC_ERROR_CODES = {
  // Standard JSON-RPC 2.0
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  // CompanionBot domain errors
  NOT_INITIALIZED: -32002,
  PERMISSION_DENIED: -32003,
  SECRET_DENIED: -32004,
  RATE_LIMITED: -32005,
  TIMEOUT: -32006,
} as const;

export const CORE_TO_PLUGIN_METHODS = [
  'initialize',
  'start',
  'stop',
  'health',
  'onConfigChanged',
  'context.get',
  'action.execute',
] as const;
export type CoreToPluginMethod = (typeof CORE_TO_PLUGIN_METHODS)[number];

export const PLUGIN_TO_CORE_METHODS = ['event.emit', 'secrets.get'] as const;
export type PluginToCoreMethod = (typeof PLUGIN_TO_CORE_METHODS)[number];

export type HealthStatus = 'ok' | 'degraded' | 'error';

export type ActionStatus = 'succeeded' | 'failed' | 'rejected';

export type ChannelSendErrorCode =
  | 'unauthorized'
  | 'rate_limited'
  | 'unsupported_part'
  | 'network_error'
  | 'platform_rejected';

export interface InitializeParams {
  coreVersion: string;
  apiVersion: string;
  dataDir: string;
  grantedPermissions: PermissionDeclaration[];
  config: Record<string, unknown>;
}

export interface InitializeResult {
  features: string[];
  health: HealthStatus;
}

export interface StartResult {
  started: boolean;
}

export interface StopResult {
  stopped: boolean;
}

export interface HealthResult {
  status: HealthStatus;
  detail?: string;
}

export interface OnConfigChangedParams {
  config: Record<string, unknown>;
}

export interface OnConfigChangedResult {
  applied: boolean;
  restartRequired?: boolean;
}

export interface ContextGetParams {
  feature: string;
  conversationId?: string;
}

export interface ContextGetResult {
  feature: string;
  text: string;
  ttlMs?: number;
}

export interface ActionExecuteParams {
  actionId?: string;
  action?: string;
  feature?: string;
  params?: Record<string, unknown>;
  target?: { channelId: string; conversationId: string };
  parts?: MessagePart[];
  replyTo?: string | null;
  requestedBy?: string;
  reason?: string;
}

export interface ActionExecuteResult {
  status: ActionStatus;
  durationMs?: number;
  messageId?: string;
  detail?: string;
  error?: string;
  errorCode?: ChannelSendErrorCode | string;
  data?: unknown;
}

export interface SecretsGetParams {
  name: string;
}

export interface SecretsGetResult {
  name: string;
  value: string | null;
}

export interface CoreToPluginMethodMap {
  initialize: { params: InitializeParams; result: InitializeResult };
  start: { params: Record<string, never>; result: StartResult };
  stop: { params: Record<string, never>; result: StopResult };
  health: { params: Record<string, never>; result: HealthResult };
  onConfigChanged: { params: OnConfigChangedParams; result: OnConfigChangedResult };
  'context.get': { params: ContextGetParams; result: ContextGetResult };
  'action.execute': { params: ActionExecuteParams; result: ActionExecuteResult };
}

export interface PluginToCoreMethodMap {
  'event.emit': { params: EventEnvelope; result: void };
  'secrets.get': { params: SecretsGetParams; result: SecretsGetResult };
}

export function createRpcRequest<M extends CoreToPluginMethod>(
  id: JsonRpcId,
  method: M,
  params: CoreToPluginMethodMap[M]['params'],
): JsonRpcRequest<CoreToPluginMethodMap[M]['params']> {
  return { jsonrpc: '2.0', id, method, params };
}

export function createRpcNotification<TParams>(
  method: string,
  params: TParams,
): JsonRpcNotification<TParams> {
  return { jsonrpc: '2.0', method, params };
}

export function createRpcError(
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse<never> {
  return {
    jsonrpc: '2.0',
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}
