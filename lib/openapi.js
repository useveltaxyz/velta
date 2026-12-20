// OpenAPI 3.1 description of the public Velta API, built from apiDocs() so the
// spec, /docs and GET /api/docs share one source and cannot drift apart.
// Only public, documented endpoints are described. Account-internal, operator,
// billing and payment routes are deliberately left out: they are not part of
// the public API, and payments are hard-disabled.
import { apiDocs } from './tools-docs.js';

const ERROR = {
  type: 'object',
  properties: {
    error: {
      type: 'object',
      properties: {
        code: { type: 'string', examples: ['daily_free_quota_reached', 'unsupported_field', 'loop_detected'] },
        message: { type: 'string' },
      },
    },
  },
};

const errorResponses = {
  400: { description: 'Invalid request', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
  429: { description: 'Rate limited', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
};

const json = (schema, description = 'OK') => ({
  description,
  content: { 'application/json': { schema } },
});

const anyObject = { type: 'object', additionalProperties: true };

const CHAT_REQUEST = {
  type: 'object',
  additionalProperties: false,
  required: ['model', 'messages'],
  properties: {
    model: { type: 'string', description: 'velta/auto, velta/auto:cheap, velta/auto:top, or a model id from GET /api/v1/models.', examples: ['velta/auto'] },
    messages: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['role', 'content'],
        properties: {
          role: { type: 'string', enum: ['system', 'user', 'assistant'] },
          content: { type: 'string' },
        },
      },
    },
    max_tokens: { type: 'integer', minimum: 1 },
    temperature: { type: 'number' },
    top_p: { type: 'number' },
    stop: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
    seed: { type: 'integer' },
    stream: { type: 'boolean', description: 'Server-sent events. The exact cost settles when the stream ends.' },
  },
};

function describe(docs, path, method) {
  const e = docs.endpoints.find((x) => x.path === path && x.method === method);
  return e ? { description: e.description, 'x-velta-status': e.status } : {};
}

export function openApiSpec(env = process.env) {
  const docs = apiDocs(env);
  const tools = docs.tools || [];
  const toolNames = tools.map((t) => t.name);

  const paths = {
    '/api/v1/models': {
      get: {
        operationId: 'listModels',
        summary: 'List callable models',
        tags: ['Account'],
        ...describe(docs, '/api/v1/models', 'GET'),
        responses: { 200: json(anyObject), ...errorResponses },
      },
    },
    '/api/v1/chat/completions': {
      post: {
        operationId: 'createChatCompletion',
        summary: 'Chat completion with a Velta key (OpenAI-compatible)',
        tags: ['Account'],
        security: [{ veltaKey: [] }],
        ...describe(docs, '/api/v1/chat/completions', 'POST'),
        requestBody: { required: true, content: { 'application/json': { schema: CHAT_REQUEST } } },
        responses: {
          200: {
            description: 'OpenAI-shaped completion, or an SSE stream when stream is true',
            content: { 'application/json': { schema: anyObject }, 'text/event-stream': { schema: { type: 'string' } } },
          },
          401: { description: 'Missing or invalid Velta key', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          402: { description: 'Request exceeds a spending limit or budget', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          409: { description: 'Loop breaker tripped or Idempotency-Key conflict', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
          ...errorResponses,
          429: { description: 'Rate limit or daily free-tier quota reached', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
    },
    '/api/status': {
      get: { operationId: 'getStatus', summary: 'Service status', tags: ['Read-only'], ...describe(docs, '/api/status', 'GET'), responses: { 200: json(anyObject) } },
    },
    '/api/models/catalog': {
      get: {
        operationId: 'getModelCatalog',
        summary: 'Browse the model catalog',
        tags: ['Read-only'],
        ...describe(docs, '/api/models/catalog', 'GET'),
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string', maxLength: 100 } },
          { name: 'provider', in: 'query', schema: { type: 'string', maxLength: 60 } },
          { name: 'completion_allowlisted', in: 'query', schema: { type: 'boolean' } },
          { name: 'min_context', in: 'query', schema: { type: 'integer', minimum: 0 } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['id', 'prompt_price', 'completion_price', 'context'] } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
        ],
        responses: { 200: json(anyObject), ...errorResponses },
      },
    },
    '/api/route/preview': {
      post: {
        operationId: 'previewRoute',
        summary: 'Preview which model velta/auto would pick',
        tags: ['Read-only'],
        ...describe(docs, '/api/route/preview', 'POST'),
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['prompt'],
                properties: {
                  prompt: { type: 'string', maxLength: 8000 },
                  mode: { type: 'string', enum: ['auto', 'cheap', 'top'] },
                  max_tokens: { type: 'integer', minimum: 1 },
                },
              },
            },
          },
        },
        responses: { 200: json(anyObject), ...errorResponses },
      },
    },
    '/api/tools': {
      get: { operationId: 'listTools', summary: 'List read-only tools and their schemas', tags: ['Tools'], ...describe(docs, '/api/tools', 'GET'), responses: { 200: json(anyObject) } },
    },
    '/api/tools/{name}': {
      post: {
        operationId: 'callTool',
        summary: 'Call one read-only tool',
        tags: ['Tools'],
        ...describe(docs, '/api/tools/<name>', 'POST'),
        parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string', enum: toolNames } }],
        requestBody: {
          required: true,
          description: 'The tool arguments. Each tool input schema is under components.schemas, named after the tool.',
          content: { 'application/json': { schema: anyObject } },
        },
        responses: { 200: json(anyObject), ...errorResponses },
      },
    },
    '/api/mcp': {
      post: {
        operationId: 'mcp',
        summary: 'Remote MCP server (JSON-RPC 2.0)',
        tags: ['Tools'],
        ...describe(docs, '/api/mcp', 'POST'),
        security: [{}, { veltaKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['jsonrpc', 'method'],
                properties: {
                  jsonrpc: { const: '2.0' },
                  id: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
                  method: { type: 'string', enum: ['initialize', 'ping', 'tools/list', 'tools/call'] },
                  params: anyObject,
                },
              },
            },
          },
        },
        responses: { 200: json(anyObject) },
      },
    },
    '/api/seals': {
      get: {
        operationId: 'listSeals',
        summary: 'Hourly receipt seals on Robinhood Chain',
        tags: ['Read-only'],
        ...describe(docs, '/api/seals', 'GET'),
        parameters: [{ name: 'receipt', in: 'query', required: false, schema: { type: 'string' }, description: 'Receipt id; returns its Merkle proof (needs your session or Velta key).' }],
        responses: { 200: json(anyObject), ...errorResponses },
      },
    },
    '/api/statements': {
      get: {
        operationId: 'listStatements',
        summary: 'Daily ERC-8004 statements on Robinhood Chain',
        tags: ['Read-only'],
        ...describe(docs, '/api/statements', 'GET'),
        responses: { 200: json(anyObject), ...errorResponses },
      },
    },
    '/api/directory': {
      get: {
        operationId: 'listDirectoryTools',
        summary: 'Third-party tools in the Velta tool directory',
        tags: ['Read-only'],
        ...describe(docs, '/api/directory', 'GET'),
        parameters: [{ name: 'q', in: 'query', required: false, schema: { type: 'string', maxLength: 80 }, description: 'Match slug, name or description' }],
        responses: { 200: json(anyObject), ...errorResponses },
      },
    },
    '/api/directory/{slug}/call': {
      post: {
        operationId: 'callDirectoryTool',
        summary: 'Call a directory tool (free, receipted)',
        tags: ['Account'],
        security: [{ veltaKey: [] }],
        ...describe(docs, '/api/directory/{slug}/call', 'POST'),
        parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' } }],
        requestBody: { required: true, content: { 'application/json': { schema: anyObject } } },
        responses: { 200: json(anyObject), ...errorResponses },
      },
    },
    '/.well-known/agent-registration.json': {
      get: {
        operationId: 'getAgentRegistration',
        summary: 'Velta\'s ERC-8004 registration file',
        tags: ['Read-only'],
        ...describe(docs, '/.well-known/agent-registration.json', 'GET'),
        responses: { 200: json(anyObject) },
      },
    },
    '/api/docs': {
      get: { operationId: 'getDocs', summary: 'The API documentation as JSON', tags: ['Read-only'], ...describe(docs, '/api/docs', 'GET'), responses: { 200: json(anyObject) } },
    },
    '/openapi.json': {
      get: { operationId: 'getOpenApi', summary: 'This OpenAPI description', tags: ['Read-only'], responses: { 200: json(anyObject) } },
    },
  };

  const searchEndpoint = docs.endpoints.find((x) => x.path === '/api/search');
  if (searchEndpoint && searchEndpoint.status !== 'disabled') {
    paths['/api/search'] = {
      post: {
        operationId: 'webSearch',
        summary: 'Web search',
        tags: ['Read-only'],
        description: searchEndpoint.description,
        'x-velta-status': searchEndpoint.status,
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['query'], properties: { query: { type: 'string' }, max_results: { type: 'integer', minimum: 1, maximum: 10 } } } } },
        },
        responses: { 200: json(anyObject), ...errorResponses },
      },
    };
  }

  const toolSchemas = Object.fromEntries(tools.map((t) => [t.name, { title: t.title, description: t.description, ...t.inputSchema }]));

  return {
    openapi: '3.1.0',
    info: {
      title: docs.name,
      version: docs.version,
      summary: 'The money layer for AI agents: one Velta key, agent budgets and a receipt for every call.',
      description: docs.summary,
      contact: { name: 'Velta', url: 'https://www.usevelta.xyz/support' },
    },
    externalDocs: { description: 'Velta docs', url: 'https://www.usevelta.xyz/docs' },
    servers: [{ url: 'https://www.usevelta.xyz' }],
    tags: [
      { name: 'Account', description: 'The main product: Velta keys, models and completions. Public free tier.' },
      { name: 'Read-only', description: 'No key needed. Per-IP rate limits apply.' },
      { name: 'Tools', description: 'Read-only tools over REST and MCP.' },
    ],
    paths,
    components: {
      securitySchemes: {
        veltaKey: { type: 'http', scheme: 'bearer', description: 'Your Velta API key, created in the console at /app.' },
      },
      schemas: { Error: ERROR, ChatCompletionRequest: CHAT_REQUEST, ...toolSchemas },
    },
  };
}
