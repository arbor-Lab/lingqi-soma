/**
 * Interface-only OneBot v11 HTTP + minimal RFC 6455 WebSocket client.
 * Zero external dependencies (Node built-ins only).
 * No SnowLuma, no QQ login state, no hardcoded tokens.
 */

import http from 'node:http';
import https from 'node:https';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { URL } from 'node:url';

export const DEFAULT_CHANNEL_ID = 'official.channel-qq';
export const DEFAULT_TOKEN_SECRET_NAME = 'qq.onebot.token';
export const DEFAULT_TIMEOUT_MS = 3000;
export const DEFAULT_POLL_INTERVAL_MS = 2000;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;
const SUPPORTED_SEND_PARTS = new Set(['text', 'image']);

export function redactToken(text, token) {
  let out = String(text ?? '');
  if (typeof token === 'string' && token.length >= 4 && out.includes(token)) {
    out = out.split(token).join('[REDACTED]');
  }
  return out;
}

export function parseConversationId(conversationId) {
  if (typeof conversationId !== 'string') return null;
  const m = /^qq:(private|group):(.+)$/.exec(conversationId.trim());
  if (!m) return null;
  const id = m[2].trim();
  if (!id) return null;
  return { type: m[1], id };
}

function toOneBotId(idStr) {
  if (/^\d+$/.test(idStr)) {
    const n = Number(idStr);
    if (Number.isSafeInteger(n)) return n;
  }
  return idStr;
}

function unescapeCqValue(val) {
  return String(val ?? '')
    .replace(/&#44;/g, ',')
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&amp;/g, '&');
}

function parseCqString(input) {
  const parts = [];
  let replyTo = null;
  const re = /\[CQ:([a-zA-Z0-9_-]+)(?:,([^\]]*))?\]/g;
  let lastIndex = 0;
  let match;

  while ((match = re.exec(input)) !== null) {
    if (match.index > lastIndex) {
      const text = unescapeCqValue(input.slice(lastIndex, match.index));
      if (text.length > 0) parts.push({ kind: 'text', text });
    }
    const type = match[1].toLowerCase();
    const rawParams = match[2] || '';
    const data = {};
    for (const pair of rawParams.split(',')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq === -1) continue;
      const k = pair.slice(0, eq).trim();
      const v = unescapeCqValue(pair.slice(eq + 1));
      data[k] = v;
    }

    if (type === 'reply') {
      if (data.id !== undefined && data.id !== '') {
        replyTo = String(data.id);
      }
    } else if (type === 'image') {
      const uri = data.url || data.file;
      if (uri) {
        const part = { kind: 'image', uri: String(uri) };
        if (data.file && data.file !== data.url) part.filename = String(data.file);
        parts.push(part);
      }
    } else if (type === 'video') {
      const uri = data.url || data.file;
      parts.push(uri ? { kind: 'video', uri: String(uri) } : { kind: 'video' });
    } else if (type === 'record') {
      const uri = data.url || data.file;
      parts.push(uri ? { kind: 'audio', uri: String(uri) } : { kind: 'audio' });
    } else if (type === 'face') {
      parts.push({ kind: 'sticker', stickerId: String(data.id ?? '0') });
    } else if (type === 'at') {
      const who = data.qq === 'all' ? 'all' : String(data.qq ?? '');
      if (who) parts.push({ kind: 'text', text: `@${who}` });
    } else {
      parts.push({ kind: 'unknown', rawRef: type });
    }

    lastIndex = re.lastIndex;
  }

  if (lastIndex < input.length) {
    const tail = unescapeCqValue(input.slice(lastIndex));
    if (tail.length > 0) parts.push({ kind: 'text', text: tail });
  }

  return { parts, replyTo };
}

function parseSegmentArray(segments) {
  const parts = [];
  let replyTo = null;

  for (const seg of segments) {
    if (!seg || typeof seg !== 'object') continue;
    const type = String(seg.type || '').toLowerCase();
    const data = seg.data && typeof seg.data === 'object' ? seg.data : {};

    if (type === 'text') {
      const text = typeof data.text === 'string' ? data.text : String(data.text ?? '');
      if (text.length > 0) parts.push({ kind: 'text', text });
    } else if (type === 'reply') {
      if (data.id !== undefined && data.id !== null && String(data.id) !== '') {
        replyTo = String(data.id);
      }
    } else if (type === 'image') {
      const uriRaw = data.url || data.file;
      const uri = uriRaw !== undefined && uriRaw !== null ? String(uriRaw).trim() : '';
      if (uri) {
        const part = { kind: 'image', uri };
        if (data.file && String(data.file).trim() && String(data.file).trim() !== uri) {
          part.filename = String(data.file).trim();
        }
        parts.push(part);
      }
    } else if (type === 'video') {
      const uriRaw = data.url || data.file;
      const uri = uriRaw !== undefined && uriRaw !== null ? String(uriRaw).trim() : '';
      parts.push(uri ? { kind: 'video', uri } : { kind: 'video' });
    } else if (type === 'record') {
      const uriRaw = data.url || data.file;
      const uri = uriRaw !== undefined && uriRaw !== null ? String(uriRaw).trim() : '';
      parts.push(uri ? { kind: 'audio', uri } : { kind: 'audio' });
    } else if (type === 'face') {
      parts.push({ kind: 'sticker', stickerId: String(data.id ?? '0') });
    } else if (type === 'at') {
      const who = data.qq === 'all' ? 'all' : String(data.qq ?? '');
      if (who) parts.push({ kind: 'text', text: `@${who}` });
    } else if (type) {
      parts.push({ kind: 'unknown', rawRef: type });
    }
  }

  return { parts, replyTo };
}

/**
 * Normalize an OneBot v11 event into an RFC-0001 v2 `channel.message.received` envelope.
 * Returns null for non-message/meta events or events without usable content/target.
 */
export function normalizeOneBotEvent(raw, { channelId = DEFAULT_CHANNEL_ID, selfId = null } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.post_type !== 'message') return null;

  const messageType = raw.message_type;
  if (messageType !== 'private' && messageType !== 'group') return null;

  const hasUserId = raw.user_id !== undefined && raw.user_id !== null && String(raw.user_id).trim() !== '';
  const hasGroupId =
    raw.group_id !== undefined && raw.group_id !== null && String(raw.group_id).trim() !== '';

  if (messageType === 'private' && !hasUserId) return null;
  if (messageType === 'group' && !hasGroupId) return null;

  const userId = hasUserId ? String(raw.user_id).trim() : 'unknown';
  const groupId = messageType === 'group' ? String(raw.group_id).trim() : null;
  const conversationId = messageType === 'private' ? `qq:private:${userId}` : `qq:group:${groupId}`;

  let parsed = { parts: [], replyTo: null };
  if (Array.isArray(raw.message)) {
    parsed = parseSegmentArray(raw.message);
  } else if (typeof raw.message === 'string') {
    parsed = parseCqString(raw.message);
  } else if (typeof raw.raw_message === 'string') {
    parsed = parseCqString(raw.raw_message);
  }

  if (parsed.parts.length === 0) {
    if (typeof raw.raw_message === 'string' && raw.raw_message.length > 0) {
      parsed.parts = [{ kind: 'text', text: raw.raw_message }];
    } else {
      return null;
    }
  }

  const senderObj = raw.sender && typeof raw.sender === 'object' ? raw.sender : {};
  const displayNameRaw = senderObj.card || senderObj.nickname || userId;
  const rawSelfId = raw.self_id !== undefined && raw.self_id !== null ? String(raw.self_id) : null;
  const effectiveSelfId = selfId !== null && selfId !== undefined ? String(selfId) : rawSelfId;
  const isSelf =
    senderObj.isSelf === true || (effectiveSelfId !== null && effectiveSelfId === userId);

  const messageId =
    raw.message_id !== undefined && raw.message_id !== null && String(raw.message_id) !== ''
      ? String(raw.message_id)
      : null;

  let timestamp;
  if (typeof raw.time === 'number' && Number.isFinite(raw.time) && raw.time > 0) {
    const ms = raw.time < 1e12 ? raw.time * 1000 : raw.time;
    timestamp = new Date(ms).toISOString();
  } else {
    timestamp = new Date().toISOString();
  }

  const eventId = messageId ? `qq-${messageType}-${messageId}` : `qq-${messageType}-${randomUUID()}`;
  const correlationId = messageId ?? eventId;
  const handled = raw.handled === true;

  const envelope = {
    eventId,
    type: 'channel.message.received',
    source: channelId,
    timestamp,
    correlationId,
    payload: {
      channelId,
      conversationId,
      sender: {
        id: userId,
        displayName: String(displayNameRaw),
        isSelf,
      },
      parts: parsed.parts,
      replyTo: parsed.replyTo,
      platformMeta: {
        messageType,
        messageId,
        userId,
        groupId,
        handled,
      },
    },
  };

  if (handled) {
    envelope.handled = true;
  }

  return envelope;
}

export function buildOneBotSegments({ parts, replyTo }) {
  if (!Array.isArray(parts) || parts.length === 0) {
    return { ok: false, errorCode: 'unsupported_part', error: 'parts must be a non-empty array' };
  }

  const segments = [];
  if (replyTo !== undefined && replyTo !== null && String(replyTo).trim() !== '') {
    segments.push({ type: 'reply', data: { id: String(replyTo).trim() } });
  }

  let contentCount = 0;
  for (const part of parts) {
    if (!part || typeof part !== 'object' || typeof part.kind !== 'string') {
      return { ok: false, errorCode: 'unsupported_part', error: 'invalid message part' };
    }
    if (!SUPPORTED_SEND_PARTS.has(part.kind)) {
      return {
        ok: false,
        errorCode: 'unsupported_part',
        error: `unsupported_part_kind: ${part.kind}`,
      };
    }
    if (part.kind === 'text') {
      if (typeof part.text !== 'string') {
        return { ok: false, errorCode: 'unsupported_part', error: 'text part requires string text' };
      }
      segments.push({ type: 'text', data: { text: part.text } });
      contentCount += 1;
    } else if (part.kind === 'image') {
      const fileRef =
        typeof part.uri === 'string' && part.uri.trim()
          ? part.uri.trim()
          : typeof part.filename === 'string' && part.filename.trim()
            ? part.filename.trim()
            : '';
      if (!fileRef) {
        return {
          ok: false,
          errorCode: 'unsupported_part',
          error: 'image part requires uri or filename',
        };
      }
      segments.push({ type: 'image', data: { file: fileRef } });
      contentCount += 1;
    }
  }

  if (contentCount === 0) {
    return { ok: false, errorCode: 'unsupported_part', error: 'no supported content parts' };
  }

  return { ok: true, segments };
}

function encodeClientFrame(opcode, payloadBuf = Buffer.alloc(0)) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  const maskKey = randomBytes(4);
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payload[i] ^ maskKey[i & 3];
  }

  return Buffer.concat([header, maskKey, masked]);
}

/**
 * Minimal RFC 6455 WebSocket client built on node:http / node:https Upgrade.
 */
export class MinimalWsClient {
  constructor({ url, headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, onOpen, onMessage, onClose, onError }) {
    this.url = url;
    this.headers = headers;
    this.timeoutMs = timeoutMs;
    this.onOpen = onOpen;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.onError = onError;

    this._req = null;
    this._socket = null;
    this._closed = false;
    this._connected = false;
    this._buffer = Buffer.alloc(0);
    this._fragOpcode = 0;
    this._fragChunks = [];
    this._fragSize = 0;
  }

  get connected() {
    return this._connected && !this._closed;
  }

  connect() {
    if (this._closed) return;
    let parsed;
    try {
      parsed = new URL(this.url);
    } catch (err) {
      this._emitError(new Error(`invalid_ws_url: ${err?.message || err}`));
      this._finishClose(1006, 'invalid_url');
      return;
    }

    const isSecure = parsed.protocol === 'wss:';
    if (!isSecure && parsed.protocol !== 'ws:') {
      this._emitError(new Error(`unsupported_ws_protocol: ${parsed.protocol}`));
      this._finishClose(1006, 'unsupported_protocol');
      return;
    }

    const key = randomBytes(16).toString('base64');
    const expectedAccept = createHash('sha1').update(key + WS_GUID).digest('base64');
    const mod = isSecure ? https : http;

    const req = mod.request({
      hostname: parsed.hostname,
      port: parsed.port || (isSecure ? 443 : 80),
      path: `${parsed.pathname || '/'}${parsed.search || ''}`,
      method: 'GET',
      headers: {
        ...this.headers,
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
      timeout: this.timeoutMs,
    });
    this._req = req;

    req.on('upgrade', (res, socket, head) => {
      this._req = null;
      if (this._closed) {
        socket.destroy();
        return;
      }

      const accept = String(res.headers['sec-websocket-accept'] || '').trim();
      if (res.statusCode !== 101 || accept !== expectedAccept) {
        socket.destroy();
        this._emitError(new Error('ws_handshake_failed'));
        this._finishClose(1006, 'handshake_failed');
        return;
      }

      this._socket = socket;
      this._connected = true;
      socket.setNoDelay(true);

      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('error', (err) => this._emitError(err));
      socket.on('close', () => this._finishClose(1006, 'socket_closed'));

      this.onOpen?.();

      if (head && head.length > 0) {
        this._onData(head);
      }
    });

    req.on('response', (res) => {
      this._req = null;
      res.resume();
      this._emitError(new Error(`ws_unexpected_status_${res.statusCode || 0}`));
      this._finishClose(1006, `http_${res.statusCode || 0}`);
    });

    req.on('timeout', () => {
      req.destroy(new Error('ws_connect_timeout'));
    });

    req.on('error', (err) => {
      this._req = null;
      if (!this._closed) {
        this._emitError(err);
        this._finishClose(1006, 'connect_error');
      }
    });

    req.end();
  }

  sendText(text) {
    if (!this._socket || this._closed || !this._connected) return false;
    try {
      this._socket.write(encodeClientFrame(0x1, Buffer.from(String(text), 'utf8')));
      return true;
    } catch {
      return false;
    }
  }

  close(code = 1000) {
    if (this._closed) return;
    this._closed = true;
    this._connected = false;

    if (this._req) {
      try {
        this._req.destroy();
      } catch {
        // Ignore.
      }
      this._req = null;
    }

    if (this._socket) {
      try {
        const body = Buffer.alloc(2);
        body.writeUInt16BE(code, 0);
        this._socket.end(encodeClientFrame(0x8, body));
      } catch {
        // Ignore.
      }
      try {
        this._socket.destroy();
      } catch {
        // Ignore.
      }
      this._socket = null;
    }

    this.onClose?.(code, 'closed');
  }

  _emitError(err) {
    this.onError?.(err instanceof Error ? err : new Error(String(err)));
  }

  _finishClose(code, reason) {
    if (this._closed) return;
    this._closed = true;
    this._connected = false;
    if (this._socket) {
      try {
        this._socket.destroy();
      } catch {
        // Ignore.
      }
      this._socket = null;
    }
    this.onClose?.(code, reason);
  }

  _onData(chunk) {
    if (this._closed) return;
    this._buffer = this._buffer.length === 0 ? chunk : Buffer.concat([this._buffer, chunk]);
    if (this._buffer.length > MAX_WS_PAYLOAD_BYTES * 2) {
      this._emitError(new Error('ws_buffer_overflow'));
      this.close(1009);
      return;
    }

    while (!this._closed && this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        const bigLen = this._buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
          this._emitError(new Error('ws_frame_too_large'));
          this.close(1009);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
        this._emitError(new Error('ws_frame_too_large'));
        this.close(1009);
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (this._buffer.length < offset + maskLen + payloadLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = this._buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const rawPayload = this._buffer.subarray(offset, offset + payloadLen);
      this._buffer = this._buffer.subarray(offset + payloadLen);

      let payload;
      if (masked && maskKey) {
        payload = Buffer.alloc(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = rawPayload[i] ^ maskKey[i & 3];
        }
      } else {
        payload = rawPayload;
      }

      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    if (opcode === 0x8) {
      // Close frame
      let code = 1000;
      if (payload.length >= 2) code = payload.readUInt16BE(0);
      this.close(code);
      return;
    }
    if (opcode === 0x9) {
      // Ping -> Pong
      if (this._socket && !this._closed) {
        try {
          this._socket.write(encodeClientFrame(0x0a, payload));
        } catch {
          // Ignore.
        }
      }
      return;
    }
    if (opcode === 0x0a) {
      // Pong
      return;
    }

    if (opcode === 0x0) {
      // Continuation frame
      if (this._fragOpcode === 0) return;
      this._fragSize += payload.length;
      if (this._fragSize > MAX_WS_PAYLOAD_BYTES) {
        this._emitError(new Error('ws_message_too_large'));
        this.close(1009);
        return;
      }
      this._fragChunks.push(payload);
      if (fin) {
        const full = Buffer.concat(this._fragChunks);
        const orig = this._fragOpcode;
        this._fragOpcode = 0;
        this._fragChunks = [];
        this._fragSize = 0;
        if (orig === 0x1) {
          this.onMessage?.(full.toString('utf8'));
        }
      }
      return;
    }

    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        if (opcode === 0x1) {
          this.onMessage?.(payload.toString('utf8'));
        }
      } else {
        this._fragOpcode = opcode;
        this._fragChunks = [payload];
        this._fragSize = payload.length;
      }
    }
  }
}

export class OneBotClient {
  constructor({ config = {}, onEvent, log = () => {} } = {}) {
    this.onEvent = onEvent;
    this.log = log;

    this.channelId = DEFAULT_CHANNEL_ID;
    this.httpBaseUrl = '';
    this.wsUrl = '';
    this.pollUrl = '';
    this.pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
    this.tokenSecretName = DEFAULT_TOKEN_SECRET_NAME;
    this.timeoutMs = DEFAULT_TIMEOUT_MS;
    this.selfId = null;

    this._token = null;
    this._started = false;
    this._ws = null;
    this._wsConnected = false;
    this._reconnectTimer = null;
    this._pollTimer = null;
    this._lastError = null;
    this._lastPollOk = false;

    this._applyConfig(config);
  }

  _applyConfig(config = {}) {
    const cfg = config && typeof config === 'object' ? config : {};
    this.httpBaseUrl = typeof cfg.httpBaseUrl === 'string' ? cfg.httpBaseUrl.trim().replace(/\/+$/, '') : '';
    this.wsUrl = typeof cfg.wsUrl === 'string' ? cfg.wsUrl.trim() : '';
    this.pollUrl = typeof cfg.pollUrl === 'string' ? cfg.pollUrl.trim() : '';
    this.pollIntervalMs =
      typeof cfg.pollIntervalMs === 'number' && Number.isFinite(cfg.pollIntervalMs) && cfg.pollIntervalMs >= 100
        ? Math.floor(cfg.pollIntervalMs)
        : DEFAULT_POLL_INTERVAL_MS;
    this.tokenSecretName =
      typeof cfg.tokenSecretName === 'string' && cfg.tokenSecretName.trim()
        ? cfg.tokenSecretName.trim()
        : DEFAULT_TOKEN_SECRET_NAME;
    this.timeoutMs =
      typeof cfg.timeoutMs === 'number' && Number.isFinite(cfg.timeoutMs) && cfg.timeoutMs >= 50
        ? Math.floor(cfg.timeoutMs)
        : DEFAULT_TIMEOUT_MS;
    if (cfg.selfId !== undefined && cfg.selfId !== null && String(cfg.selfId).trim() !== '') {
      this.selfId = String(cfg.selfId).trim();
    } else {
      this.selfId = null;
    }
    if (typeof cfg.channelId === 'string' && cfg.channelId.trim()) {
      this.channelId = cfg.channelId.trim();
    }
  }

  setToken(token) {
    this._token = typeof token === 'string' && token.length > 0 ? token : null;
  }

  isConfigured() {
    return Boolean(this.httpBaseUrl || this.wsUrl || this.pollUrl);
  }

  _safeLog(msg) {
    this.log(redactToken(msg, this._token));
  }

  _authHeaders() {
    const headers = {};
    if (this._token) {
      headers.Authorization = `Bearer ${this._token}`;
    }
    return headers;
  }

  async updateConfig(config = {}) {
    const prevWs = this.wsUrl;
    const prevPoll = this.pollUrl;
    const prevPollInterval = this.pollIntervalMs;
    this._applyConfig(config);
    this._lastError = null;

    if (this._started) {
      if (prevWs !== this.wsUrl) {
        this._disconnectWs();
        if (this.wsUrl) this._connectWs();
      }
      if (prevPoll !== this.pollUrl || prevPollInterval !== this.pollIntervalMs) {
        this._stopPolling();
        if (this.pollUrl) this._startPolling();
      }
    }
  }

  async start() {
    this._started = true;
    this._lastError = null;
    if (this.wsUrl) {
      this._connectWs();
    }
    if (this.pollUrl) {
      this._startPolling();
    }
  }

  async stop() {
    this._started = false;
    this._disconnectWs();
    this._stopPolling();
  }

  _connectWs() {
    if (!this._started || !this.wsUrl) return;
    this._disconnectWs();

    const ws = new MinimalWsClient({
      url: this.wsUrl,
      headers: this._authHeaders(),
      timeoutMs: this.timeoutMs,
      onOpen: () => {
        if (this._ws !== ws) return;
        this._wsConnected = true;
        this._lastError = null;
        this._safeLog('onebot websocket connected');
      },
      onMessage: (text) => {
        if (this._ws !== ws) return;
        this._handleIncomingJson(text);
      },
      onError: (err) => {
        if (this._ws !== ws) return;
        this._lastError = redactToken(err.message || 'ws_error', this._token);
        this._safeLog(`onebot websocket error: ${this._lastError}`);
      },
      onClose: () => {
        if (this._ws !== ws) return;
        this._wsConnected = false;
        this._ws = null;
        if (this._started && this.wsUrl && !this._reconnectTimer) {
          this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null;
            if (this._started && this.wsUrl) this._connectWs();
          }, 1500);
          this._reconnectTimer.unref?.();
        }
      },
    });
    this._ws = ws;
    ws.connect();
  }

  _disconnectWs() {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._wsConnected = false;
    if (this._ws) {
      const ws = this._ws;
      this._ws = null;
      ws.close(1000);
    }
  }

  _startPolling() {
    this._stopPolling();
    if (!this._started || !this.pollUrl) return;

    const tick = async () => {
      if (!this._started || !this.pollUrl) return;
      try {
        const res = await this._httpRequest(this.pollUrl, { method: 'GET' });
        if (res.statusCode >= 200 && res.statusCode < 300) {
          this._lastPollOk = true;
          this._lastError = null;
          const items = Array.isArray(res.json)
            ? res.json
            : Array.isArray(res.json?.events)
              ? res.json.events
              : Array.isArray(res.json?.data)
                ? res.json.data
                : res.json && typeof res.json === 'object' && res.json.post_type
                  ? [res.json]
                  : [];
          for (const item of items) {
            this._emitRawEvent(item);
          }
        } else {
          this._lastPollOk = false;
          this._lastError = `poll_http_${res.statusCode}`;
        }
      } catch (err) {
        this._lastPollOk = false;
        this._lastError = redactToken(err?.message || 'poll_error', this._token);
      }
    };

    void tick();
    this._pollTimer = setInterval(() => {
      void tick();
    }, this.pollIntervalMs);
    this._pollTimer.unref?.();
  }

  _stopPolling() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
  }

  _handleIncomingJson(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      this._safeLog('ignoring non-JSON message from OneBot endpoint');
      return;
    }
    this._emitRawEvent(parsed);
  }

  _emitRawEvent(raw) {
    const envelope = normalizeOneBotEvent(raw, {
      channelId: this.channelId,
      selfId: this.selfId,
    });
    if (!envelope) return;
    try {
      this.onEvent?.(envelope);
    } catch (err) {
      this._safeLog(`onEvent error: ${err?.message || err}`);
    }
  }

  _httpRequest(urlStr, { method = 'GET', body = null } = {}) {
    return new Promise((resolve, reject) => {
      let parsed;
      try {
        parsed = new URL(urlStr);
      } catch (err) {
        reject(new Error(`invalid_http_url: ${err?.message || err}`));
        return;
      }

      const isSecure = parsed.protocol === 'https:';
      if (!isSecure && parsed.protocol !== 'http:') {
        reject(new Error(`unsupported_http_protocol: ${parsed.protocol}`));
        return;
      }

      const payload = body !== null && body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const headers = {
        ...this._authHeaders(),
      };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = String(payload.length);
      }

      const mod = isSecure ? https : http;
      const req = mod.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || (isSecure ? 443 : 80),
          path: `${parsed.pathname || '/'}${parsed.search || ''}`,
          method,
          headers,
          timeout: this.timeoutMs,
        },
        (res) => {
          const chunks = [];
          let total = 0;
          res.on('data', (chunk) => {
            total += chunk.length;
            if (total <= MAX_WS_PAYLOAD_BYTES) {
              chunks.push(chunk);
            }
          });
          res.on('end', () => {
            const rawText = Buffer.concat(chunks).toString('utf8');
            let json = null;
            if (rawText.trim()) {
              try {
                json = JSON.parse(rawText);
              } catch {
                json = null;
              }
            }
            resolve({
              statusCode: res.statusCode || 0,
              rawText,
              json,
            });
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error('request_timeout'));
      });
      req.on('error', (err) => {
        reject(new Error(redactToken(err?.message || 'network_error', this._token)));
      });

      if (payload) {
        req.write(payload);
      }
      req.end();
    });
  }

  async sendMessage({ target, parts, replyTo = null } = {}) {
    if (!this.httpBaseUrl) {
      return {
        status: 'failed',
        errorCode: 'network_error',
        error: 'onebot_not_configured',
      };
    }

    const conv = parseConversationId(target?.conversationId);
    if (!conv) {
      return {
        status: 'failed',
        errorCode: 'platform_rejected',
        error: 'invalid_conversation_id',
      };
    }

    const built = buildOneBotSegments({ parts, replyTo });
    if (!built.ok) {
      return {
        status: 'failed',
        errorCode: built.errorCode,
        error: built.error,
      };
    }

    const endpoint = conv.type === 'private' ? '/send_private_msg' : '/send_group_msg';
    const body =
      conv.type === 'private'
        ? { user_id: toOneBotId(conv.id), message: built.segments }
        : { group_id: toOneBotId(conv.id), message: built.segments };

    let res;
    try {
      res = await this._httpRequest(`${this.httpBaseUrl}${endpoint}`, { method: 'POST', body });
    } catch (err) {
      return {
        status: 'failed',
        errorCode: 'network_error',
        error: redactToken(err?.message || 'network_error', this._token),
      };
    }

    if (res.statusCode === 401 || res.statusCode === 403) {
      return {
        status: 'failed',
        errorCode: 'unauthorized',
        error: `onebot_http_${res.statusCode}`,
      };
    }

    if (res.statusCode === 429) {
      return {
        status: 'failed',
        errorCode: 'rate_limited',
        error: 'onebot_http_429',
      };
    }

    if (res.statusCode < 200 || res.statusCode >= 300) {
      return {
        status: 'failed',
        errorCode: 'platform_rejected',
        error: `onebot_http_${res.statusCode}`,
      };
    }

    if (
      res.json &&
      typeof res.json === 'object' &&
      (res.json.status === 'failed' || (typeof res.json.retcode === 'number' && res.json.retcode !== 0))
    ) {
      const msg = redactToken(
        res.json.message || res.json.wording || `retcode_${res.json.retcode ?? 'failed'}`,
        this._token,
      );
      return {
        status: 'failed',
        errorCode: 'platform_rejected',
        error: msg,
      };
    }

    const messageId =
      res.json?.data?.message_id !== undefined && res.json?.data?.message_id !== null
        ? String(res.json.data.message_id)
        : undefined;

    return messageId !== undefined
      ? { status: 'succeeded', messageId }
      : { status: 'succeeded' };
  }

  async checkHealth() {
    if (!this.isConfigured()) {
      return {
        status: 'degraded',
        detail: 'unconfigured: no OneBot endpoint configured',
      };
    }

    if (this.httpBaseUrl) {
      try {
        const res = await this._httpRequest(`${this.httpBaseUrl}/get_status`, { method: 'GET' });
        if (res.statusCode === 401 || res.statusCode === 403) {
          return {
            status: 'degraded',
            detail: `unauthorized: HTTP ${res.statusCode}`,
          };
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return {
            status: 'degraded',
            detail: `unreachable: HTTP ${res.statusCode}`,
          };
        }
        if (
          res.json &&
          typeof res.json === 'object' &&
          (res.json.status === 'failed' || (typeof res.json.retcode === 'number' && res.json.retcode !== 0))
        ) {
          return {
            status: 'degraded',
            detail: redactToken(
              `onebot_error: retcode=${res.json.retcode ?? 'failed'}`,
              this._token,
            ),
          };
        }
        return {
          status: 'ok',
          detail: this.wsUrl
            ? `http_ok (ws=${this._wsConnected ? 'connected' : 'disconnected'})`
            : 'http_ok',
        };
      } catch (err) {
        return {
          status: 'degraded',
          detail: redactToken(`unreachable: ${err?.message || 'network_error'}`, this._token),
        };
      }
    }

    if (this.wsUrl) {
      return this._wsConnected
        ? { status: 'ok', detail: 'ws_connected' }
        : {
            status: 'degraded',
            detail: redactToken(this._lastError || 'ws_disconnected', this._token),
          };
    }

    return this._lastPollOk
      ? { status: 'ok', detail: 'poll_ok' }
      : {
          status: 'degraded',
          detail: redactToken(this._lastError || 'poll_not_ready', this._token),
        };
  }
}
