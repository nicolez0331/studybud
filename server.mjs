// Serves the built app (dist/) on Render and passes AI chat requests on to the provider. No packages.
// A key the student entered in Settings comes in a header, is used for that one request and is never
// stored or logged. Without one, the model from the environment is used (LLM_BASE_URL, LLM_API_KEY,
// LLM_MODEL), if there is one. Otherwise the app uses its built-in planner.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = join(fileURLToPath(new URL('.', import.meta.url)), 'dist');
const BASE = (process.env.LLM_BASE_URL || '').trim().replace(/\/+$/, '');
const KEY = (process.env.LLM_API_KEY || '').trim();
const MODEL = (process.env.LLM_MODEL || '').trim();
const AI = Boolean(BASE && KEY && MODEL);
// Student keys are only sent to these providers (the ones in src/ai/client.ts).
const PROVIDERS = new Set(['https://open.bigmodel.cn/api/paas/v4', 'https://api.deepseek.com', 'https://llmapi.paratera.com', 'https://dashscope.aliyuncs.com/compatible-mode/v1']);
const PER_MINUTE = 40; // AI requests per visitor

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.webmanifest': 'application/manifest+json' };
// These providers are slow unless "thinking" is turned off.
const EXTRA = /bigmodel|deepseek|paratera/i.test(BASE) ? { thinking: { type: 'disabled' } } : /dashscope/i.test(BASE) ? { enable_thinking: false } : {};

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 200_000) throw new Error('Request too large');
  }
  return JSON.parse(data);
}

let counts = new Map();
setInterval(() => (counts = new Map()), 60_000).unref();

const ask = (body, base = BASE, key = KEY) =>
  fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(45_000),
  });

async function llm(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
  const ownKey = String(req.headers['x-llm-key'] || '').trim();
  const ownBase = String(req.headers['x-llm-base'] || '').trim().replace(/\/+$/, '');
  if (!ownKey && !AI) return json(res, 400, { error: 'No AI model is connected. Add one in Settings.' });
  if (ownKey && !PROVIDERS.has(ownBase)) return json(res, 400, { error: 'This site only supports Zhipu, DeepSeek and Qwen. Pick one of those in the list.' });
  const who = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0];
  counts.set(who, (counts.get(who) || 0) + 1);
  if (counts.get(who) > PER_MINUTE) return json(res, 429, { error: 'Too many requests' });
  let input;
  try {
    input = await readBody(req);
  } catch {
    return json(res, 400, { error: 'Bad request' });
  }
  const body = { model: ownKey ? String(input.model || '') : MODEL, messages: input.messages, temperature: input.temperature, max_tokens: Math.min(Number(input.max_tokens) || 800, 2000) };
  if (input.response_format) body.response_format = input.response_format;
  try {
    let r;
    if (ownKey) {
      if (input.thinking) body.thinking = input.thinking;
      if ('enable_thinking' in input) body.enable_thinking = input.enable_thinking;
      r = await ask(body, ownBase, ownKey);
    } else {
      r = await ask({ ...body, ...EXTRA });
      if (r.status === 400 && Object.keys(EXTRA).length) r = await ask(body);
    }
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(await r.text());
  } catch {
    json(res, 502, { error: 'Couldn’t reach the AI provider.' });
  }
}

const LANDING = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>StudyBud</title>
<body style="font:17px/1.5 system-ui;display:grid;place-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;color:#17203A;background:#F4F5F7"><h1 style="margin:0">StudyBud</h1><p>Please open the link the study team sent you.</p></body></html>`;

async function file(res, path, cache) {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return false;
  res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'Cache-Control': cache });
  createReadStream(path).pipe(res);
  return true;
}

const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/healthz') return json(res, 200, { ok: true });
    if (path === '/api/llm/status') return json(res, 200, { proxy: true, configured: AI, model: AI ? MODEL : undefined });
    if (path === '/api/llm') return await llm(req, res);
    if (/^\/[ab]\/?$/i.test(path)) return void (await file(res, join(DIST, 'index.html'), 'no-cache'));
    if (path === '/') {
      res.writeHead(200, { 'Content-Type': TYPES['.html'] });
      return res.end(LANDING);
    }
    const full = normalize(join(DIST, path));
    if (full.startsWith(DIST) && !path.endsWith('.html') && (await file(res, full, path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'))) return;
    json(res, 404, { error: 'Not found' });
  } catch {
    if (!res.headersSent) json(res, 400, { error: 'Bad request' });
  }
});

const port = Number(process.env.PORT) || 10000;
server.listen(port, '0.0.0.0', () => console.log(`StudyBud on port ${port}. AI model: ${AI ? MODEL : 'none (built-in planner)'}`));
