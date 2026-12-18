// Minimal hand-written types for velta-virtuals-game. GAME classes are
// injected by the caller, never imported, so they are typed as unknown.
export interface VeltaGameOptions {
  /** Pre-built VeltaClient (vendored SDK). */
  client?: unknown;
  /** Velta key (vk_live_), only for velta_chat on the free tier. Falls
   *  back to the VELTA_API_KEY environment variable. */
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  endpoints?: Record<string, string>;
  timeoutMs?: number;
  GameFunction?: unknown;
  GameWorker?: unknown;
  ExecutableGameFunctionResponse?: unknown;
  ExecutableGameFunctionStatus?: unknown;
}
export interface VeltaGameFunctionDescriptor {
  name: string;
  description: string;
  args: Array<{ name: string; description: string; type?: string; optional?: boolean }>;
  executable: (args?: Record<string, unknown>, logger?: unknown) =>
    Promise<{ status: string; feedback: string } | unknown>;
}
export declare function createVeltaGameFunctions(opts?: VeltaGameOptions): unknown[];
export declare function createVeltaGameWorker(opts?: VeltaGameOptions): unknown;
export declare const VeltaClient: unknown;
export default createVeltaGameWorker;
