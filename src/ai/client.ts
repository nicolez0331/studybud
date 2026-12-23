// Talking to an AI model (any OpenAI-compatible chat API: Zhipu GLM, DeepSeek, Qwen, …).
//
// The key is entered in Settings and kept in this browser only (never in backups or logs).
// Requests go through the small proxy in vite.config.ts (/api/llm), which avoids the browser's
// cross-origin limits and can also use a key from .env. If the app is served without that proxy,
// the browser calls the provider directly (works for providers that allow it).

export type ProviderId = 'zhipu' | 'deepseek' | 'qwen' | 'custom';

export interface Provider {
  id: ProviderId;
  label: string;
  /** One line under the picker: price and where the key comes from. */
  note: string;
  baseUrl: string;
  model: string;
  keyUrl?: string;
  /** Extra request fields this provider understands (here: turn off slow "thinking" mode). */
  extra?: Record<string, unknown>;
}

export const PROVIDERS: Provider[] = [
  {
    id: 'zhipu',
    label: 'Zhipu GLM (free)',
    note: 'GLM-4.7-Flash is free. Sign up at bigmodel.cn with a phone number, open API keys, create a key and paste it here.',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.7-flash',
    keyUrl: 'https://bigmodel.cn/',
    extra: { thinking: { type: 'disabled' } },
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    note: 'Pay as you go; a few yuan of credit lasts a long time for chat like this.',
    baseUrl: 'https://llmapi.paratera.com',
    model: 'DeepSeek-V4.1-Flash-1017',
    keyUrl: '',
    extra: { thinking: { type: 'disabled' } },
  },
  {
    id: 'qwen',
    label: 'Qwen (Alibaba Cloud)',
    note: 'Uses an Alibaba Cloud Model Studio (DashScope) API key.',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-flash',
    keyUrl: 'https://bailian.console.aliyun.com/',
    extra: { enable_thinking: false },
  },
  {
    id: 'custom',
    label: 'Other',
    note: 'Any provider with an OpenAI-compatible chat completions API: enter its base URL and model name.',
    baseUrl: '',
    model: '',
  },
];

export function providerOf(id: ProviderId): Provider {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[PROVIDERS.length - 1];
}

// ───────────────────────────── Settings (this browser only) ─────────────────────────────

export interface AIConfig {
  provider: ProviderId;
  baseUrl: string;
  model: string;
  apiKey: string;
}

const KEY = 'studybud:ai';
const DEFAULT_CONFIG: AIConfig = { provider: 'zhipu', baseUrl: PROVIDERS[0].baseUrl, model: PROVIDERS[0].model, apiKey: '' };
const listeners = new Set<() => void>();

export function loadAIConfig(): AIConfig {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULT_CONFIG, ...(JSON.parse(raw) as Partial<AIConfig>) };
  } catch {
    // Blocked storage: no model.
  }
  return { ...DEFAULT_CONFIG };
}

export function saveAIConfig(c: AIConfig): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...c, apiKey: c.apiKey.trim(), baseUrl: c.baseUrl.trim().replace(/\/+$/, ''), model: c.model.trim() }));
  } catch {
    // Not saved; it still works until reload.
  }
  for (const l of listeners) l();
}

export function onAIConfigChange(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

// ───────────────────────────── Is a model connected? ─────────────────────────────

export interface ServerStatus {
  /** The dev/preview server has the /api/llm proxy. */
  proxy: boolean;
  /** A model is configured in .env on that server. */
  configured: boolean;
  model?: string;
}

let statusCache: Promise<ServerStatus> | null = null;

export function serverStatus(): Promise<ServerStatus> {
  statusCache ??= fetch('/api/llm/status')
    .then(async (r) => (r.ok ? ((await r.json()) as ServerStatus) : { proxy: false, configured: false }))
    .catch(() => ({ proxy: false, configured: false }));
  return statusCache;
}

export type Connection = { via: 'settings' | 'env'; model: string } | null;

/** Which model the chat would use right now (Settings first, then .env on the server). */
export async function connection(): Promise<Connection> {
  const c = loadAIConfig();
  if (c.apiKey && c.baseUrl && c.model) return { via: 'settings', model: c.model };
  const st = await serverStatus();
  return st.configured ? { via: 'env', model: st.model ?? 'model from .env' } : null;
}

// ───────────────────────────── Requests ─────────────────────────────

export interface ChatMessageIn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export class AIError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

function explain(status: number, body: string): string {
  const detail = (() => {
    try {
      const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string; msg?: string };
      return (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? j.msg ?? '';
    } catch {
      return body.slice(0, 200);
    }
  })();
  if (status === 401 || status === 403) return `The provider rejected the API key (${status}). Check that you copied the whole key.`;
  if (status === 402) return 'The account has no credit left (402). Top it up or switch to the free Zhipu model.';
  if (status === 404) return `The provider doesn’t know this model or address (404). Check the model name and base URL.${detail ? ` (${detail})` : ''}`;
  if (status === 429) return 'Too many requests or no credit left (429). Wait a moment and try again.';
  if (status === 502 || status === 504) return `Couldn’t reach the provider. ${detail || 'Check your internet connection.'}`;
  return `The model returned an error (${status})${detail ? `: ${detail}` : '.'}`;
}

interface Options {
  json?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
  temperature?: number;
}

async function post(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw new AIError(`No answer within ${Math.round(timeoutMs / 1000)} s. The model may be busy; try again.`);
    throw new AIError('Couldn’t reach the model. Check your internet connection.');
  } finally {
    clearTimeout(timer);
  }
}

function contentOf(data: unknown): string {
  const d = data as { choices?: { message?: { content?: unknown } }[] };
  const c = d.choices?.[0]?.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (typeof x === 'string' ? x : ((x as { text?: string }).text ?? ''))).join('');
  return '';
}

/** One chat completion. Retries once without provider extras if the provider refuses them. */
export async function complete(messages: ChatMessageIn[], o: Options = {}): Promise<string> {
  const cfg = loadAIConfig();
  const preset = providerOf(cfg.provider);
  const st = await serverStatus();
  const useSettings = Boolean(cfg.apiKey && cfg.baseUrl && cfg.model);
  if (!useSettings && !st.configured) throw new AIError('No AI model is connected. Add one in Settings.');
  const timeoutMs = o.timeoutMs ?? 45_000;

  const attempt = async (withExtras: boolean, withJson: boolean): Promise<Response> => {
    const body: Record<string, unknown> = {
      messages,
      temperature: o.temperature ?? 0.3,
      max_tokens: o.maxTokens ?? 800,
      ...(withJson ? { response_format: { type: 'json_object' } } : {}),
      ...(withExtras && useSettings ? (preset.extra ?? {}) : {}),
    };
    if (useSettings) body.model = cfg.model;
    if (st.proxy) return post('/api/llm', useSettings ? { 'x-llm-key': cfg.apiKey, 'x-llm-base': cfg.baseUrl } : {}, body, timeoutMs);
    // Served without the proxy (e.g. a static build): ask the provider directly.
    return post(`${cfg.baseUrl}/chat/completions`, { Authorization: `Bearer ${cfg.apiKey}` }, body, timeoutMs);
  };

  let res = await attempt(true, Boolean(o.json));
  if (res.status === 400 && useSettings && preset.extra) res = await attempt(false, Boolean(o.json));
  if (res.status === 400 && o.json) res = await attempt(false, false);
  const text = await res.text();
  if (!res.ok) throw new AIError(explain(res.status, text), res.status);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new AIError('The model sent an answer the app couldn’t read.');
  }
  const out = contentOf(data).trim();
  if (!out) throw new AIError('The model sent an empty answer. Try again.');
  return out;
}

/** "Test connection" in Settings. */
export async function testConnection(): Promise<{ ok: true; ms: number; reply: string } | { ok: false; error: string }> {
  const t0 = performance.now();
  try {
    const reply = await complete([{ role: 'user', content: 'Reply with one short friendly sentence that says the connection works.' }], { maxTokens: 60, timeoutMs: 30_000 });
    return { ok: true, ms: Math.round(performance.now() - t0), reply };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
