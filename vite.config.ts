import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import type { IncomingMessage, ServerResponse } from 'node:http';

// A tiny proxy for the AI chat, used by `npm run dev` and `npm run preview`:
//   POST /api/llm         → <base URL>/chat/completions of the provider
//   GET  /api/llm/status  → whether a model is set in .env
// The browser sends the key from Settings in a header; without one, the key from .env is used
// (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL; see .env.example). The proxy runs on your own computer,
// so the key only travels from your browser to your computer to the provider.
function llmProxy(env: Record<string, string>): Plugin {
  const envBase = (env.LLM_BASE_URL || '').replace(/\/+$/, '');
  const envKey = env.LLM_API_KEY || '';
  const envModel = env.LLM_MODEL || '';
  const configured = Boolean(envBase && envKey && envModel);

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let data = '';
      req.on('data', (c: { toString(): string }) => {
        data += c.toString();
        if (data.length > 1_000_000) reject(new Error('Request too large'));
      });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });

  const handler = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = req.url ?? '';
    if (!url.startsWith('/api/llm')) return next();
    if (url.startsWith('/api/llm/status')) return send(res, 200, { proxy: true, configured, model: configured ? envModel : undefined });
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
    try {
      const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
      const key = String(req.headers['x-llm-key'] || '') || envKey;
      const base = (String(req.headers['x-llm-base'] || '') || envBase).replace(/\/+$/, '');
      const model = String(body.model || '') || envModel;
      if (!key || !base || !model) return send(res, 400, { error: 'No AI model is connected. Add one in Settings.' });
      if (!/^https?:\/\//i.test(base)) return send(res, 400, { error: 'The base URL must start with https://' });
      const upstream = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ ...body, model }),
        signal: AbortSignal.timeout(60_000),
      });
      res.statusCode = upstream.status;
      res.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'application/json');
      res.end(await upstream.text());
    } catch (e) {
      const err = e as Error & { cause?: { code?: string } };
      const why = err.name === 'TimeoutError' ? 'The provider took longer than 60 s.' : `Couldn’t reach the provider (${err.cause?.code ?? err.message}).`;
      send(res, 502, { error: why });
    }
  };

  return {
    name: 'studybud-llm-proxy',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [react(), llmProxy(env)],
    server: { port: 5173, open: true },
    preview: { port: 4173, open: true },
  };
});
