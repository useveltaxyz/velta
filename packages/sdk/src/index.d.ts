export declare const DEFAULT_BASE_URL: string;
export type VeltaEndpoint = 'models'|'chat'|'status'|'catalog'|'routePreview'|'mcp'|'tools'|'byokModels'|'byokChat';
export declare const DEFAULT_ENDPOINTS: Readonly<Record<VeltaEndpoint, string>>;
export declare class VeltaError extends Error {
  status: number | null; code: string | number | null; data: unknown;
  constructor(message: string, opts?: { status?: number|null; code?: string|number|null; data?: unknown });
}
export interface VeltaOptions {
  baseUrl?: string;
  /** Velta key (vk_live_) for the public free tier: free models, no fee. */
  apiKey?: string;
  /** Your own OpenRouter key. Sent only to the BYOK chat endpoint. */
  openRouterKey?: string;
  fetch?: typeof fetch;
  endpoints?: Partial<Record<VeltaEndpoint, string>>;
  headers?: Record<string,string>; timeoutMs?: number;
}
export interface ChatMessage { role: string; content: string }
export declare class VeltaClient {
  constructor(opts?: VeltaOptions);
  baseUrl: string; endpoints: Record<string,string>;
  tools: { list(opts?: object): Promise<any>; call(name: string, args?: object, opts?: object): Promise<any> };
  request(path: string, opts?: object): Promise<any>;
  status(opts?: object): Promise<any>;
  models(opts?: object): Promise<any>;
  catalog(query?: object, opts?: object): Promise<any>;
  chat(body: { model?: string; messages: ChatMessage[]; [k: string]: unknown },
       opts?: { idempotencyKey?: string; [k: string]: unknown }): Promise<any>;
  chatText(prompt: string, opts?: { model?: string; system?: string; [k: string]: unknown }): Promise<string>;
  routePreview(input?: object, opts?: object): Promise<any>;
  mcpRequest(method: string, params?: object, opts?: object): Promise<any>;
  mcpToolsList(opts?: object): Promise<any>;
  mcpToolCall(name: string, args?: object, opts?: object): Promise<any>;
  mcpInitialize(clientInfo?: { name: string; version: string }, opts?: object): Promise<any>;
  restToolsList(opts?: object): Promise<any>;
  restToolCall(name: string, args?: object, opts?: object): Promise<any>;
  byokModels(opts?: object): Promise<any>;
  byokChat(body: { model?: string; messages: ChatMessage[]; [k: string]: unknown },
           opts?: { openRouterKey?: string; [k: string]: unknown }): Promise<any>;
  byokChatText(prompt: string, opts?: { model?: string; system?: string; openRouterKey?: string; [k: string]: unknown }): Promise<string>;
}
export declare const createVeltaClient: (opts?: VeltaOptions) => VeltaClient;
export default VeltaClient;
