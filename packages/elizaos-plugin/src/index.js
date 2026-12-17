// Velta plugin for ElizaOS — dependency-free, distributed as a tarball from
// Velta's own site (not on npm). The SDK is vendored in ./sdk.js so the
// tarball installs standalone. Shape checked against the installed
// @elizaos/core 2.0.5 types (Plugin {name, description, init, actions,
// providers}; Action {name, description, handler, validate, similes,
// examples, parameters}; handlers read options.parameters and return an
// ActionResult {success, text}) and registered into a real AgentRuntime in
// tests done at packaging time; it still imports nothing from @elizaos/core.
//
// Read-only actions need no account. VELTA_CHAT is BYOK: the agent operator's
// own OpenRouter key (OPENROUTER_API_KEY), paid to OpenRouter directly.
// Velta accounts/balance/payments are not live. Nothing signs or moves funds.
import { VeltaClient } from './sdk.js';

export { VeltaClient };

const setting = (runtime, key) =>
  runtime?.getSetting?.(key) ?? runtime?.character?.settings?.secrets?.[key] ?? process.env[key];

export function clientFromRuntime(runtime, overrides = {}) {
  if (overrides.client) return overrides.client;
  return new VeltaClient({
    openRouterKey: overrides.openRouterKey ?? setting(runtime, 'OPENROUTER_API_KEY'),
    apiKey: overrides.apiKey,
    baseUrl: overrides.baseUrl ?? setting(runtime, 'VELTA_BASE_URL'),
    fetch: overrides.fetch, endpoints: overrides.endpoints,
  });
}

// ElizaOS 2.x passes extracted values as options.parameters; direct callers
// (and older shapes) may put them on options itself. Accept both.
const params = (options) => ({ ...(options || {}), ...(options?.parameters || {}) });

async function reply(callback, text, action) {
  if (callback) await callback({ text, actions: [action] }, action);
  return { success: true, text };
}
async function failReply(callback, e, action) {
  const text = `Velta request failed (${e.code || e.status || 'error'}): ${e.message}`;
  if (callback) await callback({ text, actions: [action] }, action);
  return { success: false, text, error: e.message };
}

const strParam = (name, description, required = false) =>
  ({ name, description, required, schema: { type: 'string', description } });

export function createVeltaPlugin(overrides = {}) {
  const client = (runtime) => clientFromRuntime(runtime, overrides);
  const actions = [
    {
      name: 'VELTA_STATUS', similes: ['VELTA_HEALTH'],
      description: 'Check Velta status (public, read-only, no account).',
      validate: async () => true,
      handler: async (runtime, _m, _s, _o, callback) => {
        try { return reply(callback, JSON.stringify(await client(runtime).status()), 'VELTA_STATUS'); }
        catch (e) { return failReply(callback, e, 'VELTA_STATUS'); }
      },
      examples: [[{ name: '{{user}}', content: { text: 'Is Velta up?' } },
                  { name: '{{agent}}', content: { text: 'Checking Velta status.', actions: ['VELTA_STATUS'] } }]],
    },
    {
      name: 'VELTA_MODELS', similes: ['LIST_VELTA_MODELS'],
      description: 'List the velta/auto aliases and allowlisted models (public, read-only). BYOK chat can name any model in the broad catalog at /api/byok/v1/models.',
      validate: async () => true,
      handler: async (runtime, _m, _s, _o, callback) => {
        try {
          const data = await client(runtime).models();
          const ids = (data?.data || []).map((m) => m.id).filter(Boolean);
          return reply(callback, ids.length ? `Velta models: ${ids.join(', ')}` : 'Velta catalog is empty.', 'VELTA_MODELS');
        } catch (e) { return failReply(callback, e, 'VELTA_MODELS'); }
      },
      examples: [[{ name: '{{user}}', content: { text: 'What models does Velta have?' } },
                  { name: '{{agent}}', content: { text: 'Listing Velta models.', actions: ['VELTA_MODELS'] } }]],
    },
    {
      name: 'VELTA_CHAT', similes: ['ASK_VELTA'],
      description: 'Ask a model through Velta BYOK. Needs the operator\'s own OPENROUTER_API_KEY; OpenRouter bills that key directly, Velta adds no fee and stores nothing. Model defaults to velta/auto.',
      parameters: [
        strParam('prompt', 'The prompt to send. Defaults to the message text.'),
        strParam('model', 'Optional model id, e.g. velta/auto, velta/auto:cheap, or a catalog model id.'),
      ],
      validate: async (runtime) => Boolean(overrides.openRouterKey ?? overrides.client?.openRouterKey ?? setting(runtime, 'OPENROUTER_API_KEY')),
      handler: async (runtime, message, _s, options, callback) => {
        try {
          const p = params(options);
          const prompt = p.prompt ?? message?.content?.text ?? '';
          if (!prompt) return failReply(callback, new Error('no prompt text'), 'VELTA_CHAT');
          const model = p.model ?? setting(runtime, 'VELTA_MODEL') ?? undefined;
          const text = await client(runtime).byokChatText(prompt, { model, system: p.system });
          return reply(callback, text || '(empty Velta response)', 'VELTA_CHAT');
        } catch (e) { return failReply(callback, e, 'VELTA_CHAT'); }
      },
      examples: [[{ name: '{{user}}', content: { text: 'Ask Velta to summarise this.' } },
                  { name: '{{agent}}', content: { text: 'Asking Velta.', actions: ['VELTA_CHAT'] } }]],
    },
    {
      name: 'VELTA_TOOL_CALL', similes: ['VELTA_MCP_TOOL'],
      description: 'Call one read-only Velta MCP tool by name (model catalog, route preview, public web fetch, chain reads). No account, no writes.',
      parameters: [
        strParam('tool', 'Tool name, e.g. velta_route_preview or velta_chain_status.', true),
        strParam('arguments_json', 'Optional JSON object string of tool arguments.'),
      ],
      validate: async () => true,
      handler: async (runtime, _m, _s, options, callback) => {
        try {
          const p = params(options);
          if (!p.tool) return failReply(callback, new Error('tool is required'), 'VELTA_TOOL_CALL');
          const args = p.arguments ?? (p.arguments_json ? JSON.parse(p.arguments_json) : {});
          const out = await client(runtime).tools.call(p.tool, args);
          return reply(callback, JSON.stringify(out), 'VELTA_TOOL_CALL');
        } catch (e) { return failReply(callback, e, 'VELTA_TOOL_CALL'); }
      },
      examples: [],
    },
  ];

  const providers = [{
    name: 'VELTA_STATUS_PROVIDER',
    description: 'Velta status, for context. Empty when unreachable.',
    get: async (runtime) => {
      try {
        const s = await client(runtime).status();
        return { text: `Velta status: ${JSON.stringify(s)}`, values: { veltaStatus: JSON.stringify(s) }, data: s };
      } catch { return { text: '', values: {}, data: {} }; }
    },
  }];

  return {
    name: 'velta',
    description: 'Velta: read-only model catalog, route preview, web and chain tools, plus BYOK chat on your own OpenRouter key. No Velta account, balance or payments.',
    init: async () => {},
    actions, providers,
  };
}

export const veltaPlugin = createVeltaPlugin();
export default veltaPlugin;
