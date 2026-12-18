// Velta adapter for Virtuals GAME — dependency-free, distributed as a
// tarball from Velta's own site (not on npm). The SDK is vendored in
// ./sdk.js so the tarball installs standalone.
//
// The GAME classes are INJECTED, never imported here. Checked at packaging
// time against the real @virtuals-protocol/game 0.1.14: new GameFunction(
// {name, description, args: [{name, description, type?, optional?}],
// executable(args, logger)}) returning ExecutableGameFunctionResponse(
// ExecutableGameFunctionStatus.Done|Failed, feedback), and new GameWorker(
// {id, name, description, functions, getEnvironment}). A full GameAgent run
// needs your own GAME API key, so that part is yours to test. Without
// injection you get plain descriptors with the same fields.
//
// Read-only functions need no account. velta_chat uses a Velta key
// (apiKey option or VELTA_API_KEY env, vk_live_) on the public free tier:
// free models only, no fee. Money balance/payments are not live. Nothing
// signs or moves funds.
import { VeltaClient } from './sdk.js';

export { VeltaClient };

const makeClient = (opts) => opts.client
  || new VeltaClient({ ...opts, apiKey: opts.apiKey ?? process.env.VELTA_API_KEY });

export function createVeltaGameFunctions(opts = {}) {
  const client = makeClient(opts);
  const { GameFunction, ExecutableGameFunctionResponse, ExecutableGameFunctionStatus } = opts;
  const done = (feedback) => ExecutableGameFunctionResponse
    ? new ExecutableGameFunctionResponse(ExecutableGameFunctionStatus.Done, feedback)
    : { status: 'done', feedback };
  const failed = (feedback) => ExecutableGameFunctionResponse
    ? new ExecutableGameFunctionResponse(ExecutableGameFunctionStatus.Failed, feedback)
    : { status: 'failed', feedback };
  const wrap = (fn) => async (args = {}, logger) => {
    try { return done(await fn(args, logger)); }
    catch (e) { return failed(`Velta request failed (${e.code || e.status || 'error'}): ${e.message}`); }
  };

  const defs = [
    { name: 'velta_status', description: 'Check Velta status (public, read-only, no account).',
      args: [], executable: wrap(async () => JSON.stringify(await client.status())) },
    { name: 'velta_models', description: 'List the velta/auto aliases and allowlisted free models (public, read-only).',
      args: [], executable: wrap(async () => JSON.stringify((await client.models())?.data || [])) },
    { name: 'velta_chat',
      description: 'Ask a model through Velta on the public free tier with a Velta key (VELTA_API_KEY, vk_live_); free models only, Velta adds no fee. Model defaults to velta/auto.',
      args: [
        { name: 'prompt', description: 'The prompt to send', type: 'string' },
        { name: 'model', description: 'Optional model id, e.g. velta/auto:cheap (free models only)', type: 'string', optional: true },
      ],
      executable: wrap(async (a) => {
        if (!a.prompt) throw new Error('prompt is required');
        return (await client.chatText(a.prompt, { model: a.model || undefined })) || '(empty Velta response)';
      }) },
    { name: 'velta_tool_call',
      description: 'Call one read-only Velta MCP tool by name (model catalog, route preview, public web fetch, chain reads). No account, no writes.',
      args: [
        { name: 'tool', description: 'Tool name, e.g. velta_route_preview', type: 'string' },
        { name: 'arguments_json', description: 'Optional JSON object string of tool arguments', type: 'string', optional: true },
      ],
      executable: wrap(async (a) => {
        if (!a.tool) throw new Error('tool is required');
        const args = a.arguments_json ? JSON.parse(a.arguments_json) : {};
        return JSON.stringify(await client.tools.call(a.tool, args));
      }) },
  ];
  return GameFunction ? defs.map((d) => new GameFunction(d)) : defs;
}

export function createVeltaGameWorker(opts = {}) {
  const client = makeClient(opts);
  const def = {
    id: 'velta_worker',
    name: 'Velta worker',
    description: 'Velta: read-only model catalog, route preview, web and chain tools, plus Velta-key chat on the public free tier (free models).',
    functions: createVeltaGameFunctions({ ...opts, client }),
    getEnvironment: async () => {
      try { return { velta_status: await client.status() }; }
      catch (e) { return { velta_status: null, velta_error: e.message }; }
    },
  };
  return opts.GameWorker ? new opts.GameWorker(def) : def;
}
export default createVeltaGameWorker;
