// Minimal hand-written types for velta-elizaos-plugin. The plugin imports
// nothing from @elizaos/core; shapes mirror what createVeltaPlugin returns.
export interface VeltaPluginOverrides {
  /** Pre-built VeltaClient (vendored SDK) — overrides key/baseUrl settings. */
  client?: unknown;
  /** Velta key (vk_live_), only for VELTA_CHAT. Falls back to the
   *  VELTA_API_KEY runtime setting / environment variable. */
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  endpoints?: Record<string, string>;
  model?: string;
}
export interface VeltaAction {
  name: string;
  similes?: string[];
  description: string;
  validate: (runtime?: unknown) => Promise<boolean> | boolean;
  handler: (runtime: unknown, message?: unknown, state?: unknown,
            options?: unknown, callback?: unknown) => Promise<{ success: boolean; text: string; error?: string }>;
  examples?: unknown[];
  parameters?: unknown[];
}
export interface VeltaPlugin {
  name: string;
  description: string;
  actions: VeltaAction[];
  providers: Array<{ name: string; description?: string; get: (...args: unknown[]) => Promise<unknown> }>;
  [key: string]: unknown;
}
export declare function clientFromRuntime(runtime?: unknown, overrides?: VeltaPluginOverrides): unknown;
export declare function createVeltaPlugin(overrides?: VeltaPluginOverrides): VeltaPlugin;
export declare const veltaPlugin: VeltaPlugin;
export declare const VeltaClient: unknown;
export default veltaPlugin;
