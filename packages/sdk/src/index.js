// Velta SDK — dependency-free, distributed as a tarball from Velta's own
// site (not on npm yet). Read-only tools/MCP/catalog need no account.
// chat() uses a Velta key (vk_live_) on the public free tier: free models
// only, no fee and no markup, ever. byokChat() uses your own OpenRouter
// key instead: you pay OpenRouter directly and Velta stores nothing.
// Top-ups, money balance and payments are not live; no money is accepted.

export const DEFAULT_BASE_URL = 'https://www.usevelta.xyz';

// Actual server paths. Every path can still be overridden via `endpoints`.
// catalog / routePreview / mcp are read-only and need no account; chat
// needs a Velta key and is limited to free models.
export const DEFAULT_ENDPOINTS = Object.freeze({
  models: '/api/v1/models',
  chat: '/api/v1/chat/completions',
  status: '/api/status',
  catalog: '/api/models/catalog',
  routePreview: '/api/route/preview',
  mcp: '/api/mcp', // JSON-RPC 2.0 POST, stateless, no SSE
  tools: '/api/tools', // GET list, POST /api/tools/<name>
  byokModels: '/api/byok/v1/models',
  byokChat: '/api/byok/v1/chat/completions',
});

export class VeltaError extends Error {
  constructor(message, { status = null, code = null, data = null } = {}) {
    super(message);
    this.name = 'VeltaError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function parseBody(text, contentType = '') {
  if (!text) return null;
  if (contentType.includes('text/event-stream')) {
    // Streamable-HTTP MCP servers may answer with SSE; take the last data frame.
    const frames = text.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean);
    if (!frames.length) return null;
    try { return JSON.parse(frames[frames.length - 1]); } catch { return null; }
  }
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

export class VeltaClient {
  /**
   * @param {object} [opts]
   * @param {string} [opts.baseUrl]
   * @param {string} [opts.apiKey] Velta key (vk_live_) for the free tier
   * @param {string} [opts.openRouterKey] YOUR OpenRouter key; sent only to the BYOK chat endpoint, never to read-only calls
   * @param {typeof fetch} [opts.fetch] injectable for tests
   * @param {object} [opts.endpoints] partial overrides of DEFAULT_ENDPOINTS
   * @param {object} [opts.headers] extra headers on every request
   * @param {number} [opts.timeoutMs] 0 disables the timeout
   */
  constructor(opts = {}) {
    this.baseUrl = String(opts.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.apiKey = opts.apiKey || null;
    this.openRouterKey = opts.openRouterKey || null;
    this.fetch = opts.fetch || globalThis.fetch;
    if (typeof this.fetch !== 'function') throw new VeltaError('No fetch available; pass opts.fetch');
    this.endpoints = { ...DEFAULT_ENDPOINTS, ...(opts.endpoints || {}) };
    this.headers = opts.headers || {};
    this.timeoutMs = opts.timeoutMs ?? 60000;
    this._rpcId = 0;
    this.tools = {
      list: (o) => this.mcpToolsList(o),
      call: (name, args, o) => this.mcpToolCall(name, args, o),
    };
  }

  url(path) { return /^https?:\/\//.test(path) ? path : this.baseUrl + (path.startsWith('/') ? path : '/' + path); }

  async request(path, { method = 'GET', body, headers = {}, signal, auth = true } = {}) {
    const h = { Accept: 'application/json', ...this.headers, ...headers };
    if (body !== undefined) h['Content-Type'] = h['Content-Type'] || 'application/json';
    if (auth && this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;

    let ctrl, timer, sig = signal;
    if (this.timeoutMs > 0 && typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      timer = setTimeout(() => ctrl.abort(new Error('timeout')), this.timeoutMs);
      if (signal) signal.addEventListener?.('abort', () => ctrl.abort(signal.reason), { once: true });
      sig = ctrl.signal;
    }
    let res;
    try {
      res = await this.fetch(this.url(path), {
        method, headers: h, signal: sig,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new VeltaError(`Velta request failed: ${e.message}`, { code: 'network_error' });
    } finally { if (timer) clearTimeout(timer); }

    const text = await res.text();
    const data = parseBody(text, res.headers?.get?.('content-type') || '');
    if (!res.ok) {
      const err = data?.error || {};
      throw new VeltaError(err.message || `Velta returned HTTP ${res.status}`,
        { status: res.status, code: err.code || 'http_error', data });
    }
    return data;
  }

  /** GET /api/status — public. */
  status(opts) { return this.request(this.endpoints.status, { ...opts, auth: false }); }

  /** GET /api/v1/models — model list: {object:'list', data:[...]} */
  models(opts) { return this.request(this.endpoints.models, { ...opts, auth: false }); }

  /** GET /api/models/catalog — broad browsable catalog, read-only. Query: q, provider, completion_allowlisted, min_context, sort, limit, offset. Browsing does not make a model callable. */
  catalog(query = {}, opts = {}) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString();
    return this.request(this.endpoints.catalog + (qs ? `?${qs}` : ''), { ...opts, auth: false });
  }

  /**
   * POST /api/v1/chat/completions — Velta-key free tier (free models, no fee). Needs a Velta apiKey; use byokChat() for your own OpenRouter key.
   * OpenAI-shaped body: { model, messages, ... }. Extra fields pass through
   * untouched; the server decides what it accepts. May throw VeltaError
   * 503 completions_disabled while the kill switch is on.
   */
  chat(body, { idempotencyKey, ...opts } = {}) {
    if (!body || !Array.isArray(body.messages) || !body.messages.length)
      throw new VeltaError('chat() needs { messages: [...] }', { code: 'invalid_input' });
    if (!this.apiKey) throw new VeltaError('chat() needs a Velta apiKey (vk_live_)', { code: 'missing_api_key' });
    const headers = { ...(opts.headers || {}) };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    return this.request(this.endpoints.chat, { ...opts, method: 'POST', body, headers });
  }

  /** Convenience: one user prompt in, assistant text out ('' if none). */
  async chatText(prompt, { model, system, ...rest } = {}) {
    const messages = [...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: String(prompt) }];
    const data = await this.chat({ ...(model ? { model } : {}), messages, ...rest });
    return data?.choices?.[0]?.message?.content ?? '';
  }

  /**
   * Route preview: POST /api/route/preview, read-only, no account.
   * Body { prompt, mode?: 'auto'|'cheap'|'top', max_tokens? }. No model
   * call, nothing stored or charged.
   */
  routePreview(input = {}, opts = {}) {
    return this.request(this.endpoints.routePreview, { ...opts, method: 'POST', body: input, auth: false });
  }

  /**
   * Raw MCP JSON-RPC 2.0 call: POST /api/mcp, stateless JSON reply (no SSE
   * from this server). Read-only tools, no account needed. Returns
   * `result`; throws on JSON-RPC error.
   */
  async mcpRequest(method, params = {}, opts = {}) {
    const id = ++this._rpcId;
    const data = await this.request(this.endpoints.mcp, {
      ...opts, method: 'POST', auth: false,
      headers: { Accept: 'application/json, text/event-stream', ...(opts.headers || {}) },
      body: { jsonrpc: '2.0', id, method, params },
    });
    if (data?.error) throw new VeltaError(data.error.message || 'MCP error',
      { code: data.error.code ?? 'mcp_error', data });
    return data?.result ?? data;
  }

  /** MCP tools/list — the read-only tools. */
  mcpToolsList(opts) { return this.mcpRequest('tools/list', {}, opts); }

  /** MCP tools/call — generic on purpose; tool names/args are the server's. */
  mcpToolCall(name, args = {}, opts) {
    if (!name) throw new VeltaError('mcpToolCall() needs a tool name', { code: 'invalid_input' });
    return this.mcpRequest('tools/call', { name, arguments: args }, opts);
  }

  /** MCP initialize handshake (protocolVersion, capabilities, serverInfo). */
  mcpInitialize(clientInfo = { name: 'velta-sdk', version: '0.2.0' }, opts) {
    return this.mcpRequest('initialize',
      { protocolVersion: '2025-03-26', capabilities: {}, clientInfo }, opts);
  }

  /** GET /api/tools — same read-only tools over REST. */
  restToolsList(opts) { return this.request(this.endpoints.tools, { ...opts, auth: false }); }

  /** POST /api/tools/<name> with the tool arguments as the JSON body. */
  restToolCall(name, args = {}, opts = {}) {
    if (!name) throw new VeltaError('restToolCall() needs a tool name', { code: 'invalid_input' });
    return this.request(`${this.endpoints.tools}/${encodeURIComponent(name)}`,
      { ...opts, method: 'POST', body: args, auth: false });
  }

  /** GET /api/byok/v1/models — velta/auto aliases + broad catalog, keyless. */
  byokModels(opts) { return this.request(this.endpoints.byokModels, { ...opts, auth: false }); }

  /**
   * POST /api/byok/v1/chat/completions — BYOK, the live chat path.
   * Your own OpenRouter key (opts.openRouterKey or the constructor's) is
   * sent as the Bearer token to this endpoint only. You pay OpenRouter
   * directly; Velta adds no fee and stores nothing. Body:
   * { model? ('velta/auto' default), messages, temperature?, top_p?,
   *   max_tokens?, stop? }. No streaming.
   */
  byokChat(body, { openRouterKey, ...opts } = {}) {
    if (!body || !Array.isArray(body.messages) || !body.messages.length)
      throw new VeltaError('byokChat() needs { messages: [...] }', { code: 'invalid_input' });
    const key = openRouterKey || this.openRouterKey;
    if (!key) throw new VeltaError('byokChat() needs your own OpenRouter key (openRouterKey)', { code: 'missing_openrouter_key' });
    return this.request(this.endpoints.byokChat, { ...opts, method: 'POST', body, auth: false,
      headers: { ...(opts.headers || {}), Authorization: `Bearer ${key}` } });
  }

  /** BYOK convenience: one user prompt in, assistant text out ('' if none). */
  async byokChatText(prompt, { model, system, openRouterKey, ...rest } = {}) {
    const messages = [...(system ? [{ role: 'system', content: system }] : []),
      { role: 'user', content: String(prompt) }];
    const data = await this.byokChat({ ...(model ? { model } : {}), messages, ...rest }, { openRouterKey });
    return data?.choices?.[0]?.message?.content ?? '';
  }
}

export const createVeltaClient = (opts) => new VeltaClient(opts);
export default VeltaClient;
