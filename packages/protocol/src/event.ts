/**
 * Event envelope and normalized channel message types & validator aligned with
 * docs/rfc/schemas/event.schema.json (RFC-0001 v2 Sections 9.1 & 9.2).
 */

import { PART_KINDS, type PartKind, type ValidationError, type ValidationResult } from './manifest.js';

export interface MessageSender {
  id: string;
  displayName: string;
  isSelf: boolean;
  [key: string]: unknown;
}

export interface MessagePart {
  kind: PartKind;
  text?: string;
  uri?: string;
  mimeType?: string;
  stickerId?: string;
  durationMs?: number;
  filename?: string;
  latitude?: number;
  longitude?: number;
  rawRef?: string;
  [key: string]: unknown;
}

export interface ChannelMessagePayload {
  channelId: string;
  conversationId: string;
  sender: MessageSender;
  parts: MessagePart[];
  replyTo?: string | null;
  platformMeta?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface EventEnvelope<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  eventId: string;
  type: string;
  source: string;
  timestamp: string;
  correlationId?: string | null;
  payload: TPayload;
  [key: string]: unknown;
}

const EVENT_TYPE_RE = /^[a-z0-9-]+\.[a-z0-9-]+\.[a-z0-9-]+$/;
const SOURCE_ID_RE = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9.-]*$/;
const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function validateMessagePart(part: unknown, path: string, errors: ValidationError[]): void {
  if (!isRecord(part)) {
    errors.push({ path, message: 'must be an object' });
    return;
  }
  if (typeof part.kind !== 'string' || !(PART_KINDS as readonly string[]).includes(part.kind)) {
    errors.push({ path: `${path}.kind`, message: `must be one of: ${PART_KINDS.join(', ')}` });
    return;
  }
  if (part.text !== undefined && typeof part.text !== 'string') {
    errors.push({ path: `${path}.text`, message: 'must be a string' });
  }
  if (part.uri !== undefined && !isNonEmptyString(part.uri)) {
    errors.push({ path: `${path}.uri`, message: 'must be a non-empty string' });
  }
  if (part.mimeType !== undefined && typeof part.mimeType !== 'string') {
    errors.push({ path: `${path}.mimeType`, message: 'must be a string' });
  }
  if (part.stickerId !== undefined && !isNonEmptyString(part.stickerId)) {
    errors.push({ path: `${path}.stickerId`, message: 'must be a non-empty string' });
  }
  if (
    part.durationMs !== undefined &&
    (typeof part.durationMs !== 'number' || !Number.isInteger(part.durationMs) || part.durationMs < 0)
  ) {
    errors.push({ path: `${path}.durationMs`, message: 'must be an integer >= 0' });
  }
  if (part.filename !== undefined && typeof part.filename !== 'string') {
    errors.push({ path: `${path}.filename`, message: 'must be a string' });
  }
  if (part.latitude !== undefined && typeof part.latitude !== 'number') {
    errors.push({ path: `${path}.latitude`, message: 'must be a number' });
  }
  if (part.longitude !== undefined && typeof part.longitude !== 'number') {
    errors.push({ path: `${path}.longitude`, message: 'must be a number' });
  }
  if (part.rawRef !== undefined && typeof part.rawRef !== 'string') {
    errors.push({ path: `${path}.rawRef`, message: 'must be a string' });
  }

  if (part.kind === 'text' && part.text === undefined) {
    errors.push({ path: `${path}.text`, message: 'required when part kind is "text"' });
  }
  if (part.kind === 'sticker' && part.stickerId === undefined) {
    errors.push({ path: `${path}.stickerId`, message: 'required when part kind is "sticker"' });
  }
}

function validateChannelMessagePayload(
  payload: Record<string, unknown>,
  path: string,
  errors: ValidationError[],
): void {
  if (!isNonEmptyString(payload.channelId)) {
    errors.push({ path: `${path}.channelId`, message: 'must be a non-empty string' });
  }
  if (!isNonEmptyString(payload.conversationId)) {
    errors.push({ path: `${path}.conversationId`, message: 'must be a non-empty string' });
  }
  if (!isRecord(payload.sender)) {
    errors.push({ path: `${path}.sender`, message: 'must be an object' });
  } else {
    if (!isNonEmptyString(payload.sender.id)) {
      errors.push({ path: `${path}.sender.id`, message: 'must be a non-empty string' });
    }
    if (typeof payload.sender.displayName !== 'string') {
      errors.push({ path: `${path}.sender.displayName`, message: 'must be a string' });
    }
    if (typeof payload.sender.isSelf !== 'boolean') {
      errors.push({ path: `${path}.sender.isSelf`, message: 'must be a boolean' });
    }
  }
  if (!Array.isArray(payload.parts) || payload.parts.length === 0) {
    errors.push({ path: `${path}.parts`, message: 'must be a non-empty array' });
  } else {
    for (let i = 0; i < payload.parts.length; i++) {
      validateMessagePart(payload.parts[i], `${path}.parts[${i}]`, errors);
    }
  }
  if (payload.replyTo !== undefined && payload.replyTo !== null && typeof payload.replyTo !== 'string') {
    errors.push({ path: `${path}.replyTo`, message: 'must be a string or null' });
  }
  if (payload.platformMeta !== undefined && !isRecord(payload.platformMeta)) {
    errors.push({ path: `${path}.platformMeta`, message: 'must be an object' });
  }
}

export function validateEvent(input: unknown): ValidationResult<EventEnvelope> {
  const errors: ValidationError[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: [{ path: '$', message: 'event must be a JSON object' }] };
  }

  if (!isNonEmptyString(input.eventId)) {
    errors.push({ path: '$.eventId', message: 'must be a non-empty string' });
  }
  if (!isNonEmptyString(input.type) || !EVENT_TYPE_RE.test(input.type)) {
    errors.push({ path: '$.type', message: 'must match "<domain>.<object>.<action>" format' });
  }
  if (!isNonEmptyString(input.source) || !SOURCE_ID_RE.test(input.source)) {
    errors.push({ path: '$.source', message: 'must be a valid plugin id' });
  }
  if (
    !isNonEmptyString(input.timestamp) ||
    !ISO_DATETIME_RE.test(input.timestamp) ||
    Number.isNaN(Date.parse(input.timestamp))
  ) {
    errors.push({ path: '$.timestamp', message: 'must be a valid ISO-8601 date-time string' });
  }
  if (
    input.correlationId !== undefined &&
    input.correlationId !== null &&
    typeof input.correlationId !== 'string'
  ) {
    errors.push({ path: '$.correlationId', message: 'must be a string or null' });
  }
  if (!isRecord(input.payload)) {
    errors.push({ path: '$.payload', message: 'must be an object' });
  } else if (input.type === 'channel.message.received') {
    validateChannelMessagePayload(input.payload, '$.payload', errors);
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: input as EventEnvelope };
}
