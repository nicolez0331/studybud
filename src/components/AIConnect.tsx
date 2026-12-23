// Connect an AI model: pick a provider, paste a key, test it. The key stays in this browser.

import { useState } from 'react';
import { loadAIConfig, PROVIDERS, providerOf, saveAIConfig, testConnection, type AIConfig, type ProviderId } from '../ai/client';
import { useAIConnection } from '../store/context';
import { IconAlert, IconCheck, IconEye, IconKey, IconSparkle } from './Icons';
import { Field, Segmented } from './ui';

type Status = { kind: 'idle' } | { kind: 'testing' } | { kind: 'ok'; text: string } | { kind: 'error'; text: string };

export function AIConnect() {
  const [cfg, setCfg] = useState<AIConfig>(loadAIConfig);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [showKey, setShowKey] = useState(false);
  const { conn } = useAIConnection();
  const preset = providerOf(cfg.provider);
  const custom = cfg.provider === 'custom';
  const ready = Boolean(cfg.apiKey.trim() && cfg.baseUrl.trim() && cfg.model.trim());

  const choose = (id: ProviderId) => {
    const p = providerOf(id);
    setCfg({ ...cfg, provider: id, baseUrl: p.baseUrl || (custom ? cfg.baseUrl : ''), model: p.model || (custom ? cfg.model : '') });
    setStatus({ kind: 'idle' });
  };
  const test = async () => {
    saveAIConfig(cfg);
    setStatus({ kind: 'testing' });
    const r = await testConnection();
    setStatus(r.ok ? { kind: 'ok', text: `Connected in ${(r.ms / 1000).toFixed(1)} s. The model says: “${r.reply.slice(0, 140)}”` } : { kind: 'error', text: r.error });
  };
  const disconnect = () => {
    const next = { ...cfg, apiKey: '' };
    saveAIConfig(next);
    setCfg(next);
    setStatus({ kind: 'idle' });
  };

  return (
    <div className="ai-connect">
      <p className={`ai-state ${conn ? 'on' : ''}`}>
        {conn ? (
          <>
            <IconSparkle size={13} /> AI connected: <strong>{conn.model}</strong>
            {conn.via === 'env' ? ' (set up in the project’s .env file)' : ' (key saved in this browser)'}
          </>
        ) : (
          'Not connected. Without a model, the built-in planner answers: it works offline but only understands common phrasings, one request at a time.'
        )}
      </p>

      <Field label="Provider">
        <Segmented<ProviderId> label="AI provider" value={cfg.provider} options={PROVIDERS.map((p) => ({ value: p.id, label: p.label, hint: p.note }))} onChange={choose} />
      </Field>
      <p className="field-hint explain">
        {preset.note}{' '}
        {preset.keyUrl ? (
          <a href={preset.keyUrl} target="_blank" rel="noreferrer">
            Open {new URL(preset.keyUrl).hostname.replace(/^www\./, '')}
          </a>
        ) : null}
      </p>

      <Field label="API key">
        <div className="key-row">
          <IconKey size={15} />
          <input
            type={showKey ? 'text' : 'password'}
            value={cfg.apiKey}
            onChange={(e) => setCfg({ ...cfg, apiKey: e.target.value })}
            placeholder="Paste your key here"
            autoComplete="off"
            spellCheck={false}
            aria-label="API key"
          />
          <button type="button" className="icon-btn" onClick={() => setShowKey(!showKey)} aria-label={showKey ? 'Hide key' : 'Show key'} title={showKey ? 'Hide key' : 'Show key'}>
            <IconEye size={15} />
          </button>
        </div>
      </Field>

      <details className="ai-advanced" open={custom}>
        <summary>Model and address</summary>
        <div className="row2">
          <Field label="Model">
            <input value={cfg.model} onChange={(e) => setCfg({ ...cfg, model: e.target.value })} placeholder="e.g. glm-4.7-flash" spellCheck={false} />
          </Field>
          <Field label="Base URL">
            <input value={cfg.baseUrl} onChange={(e) => setCfg({ ...cfg, baseUrl: e.target.value })} placeholder="https://…/v1" spellCheck={false} />
          </Field>
        </div>
        <p className="field-hint">Providers rename models from time to time. If the test says the model is unknown, copy the current name from the provider’s docs.</p>
      </details>

      <div className="btn-row">
        <button type="button" className="btn primary" disabled={!ready || status.kind === 'testing'} onClick={() => void test()}>
          {status.kind === 'testing' ? 'Testing…' : 'Save and test'}
        </button>
        {cfg.apiKey ? (
          <button type="button" className="btn ghost" onClick={disconnect}>
            Remove key
          </button>
        ) : null}
      </div>
      {status.kind === 'ok' ? (
        <p className="ai-msg ok" role="status">
          <IconCheck size={14} /> {status.text}
        </p>
      ) : status.kind === 'error' ? (
        <p className="ai-msg err" role="alert">
          <IconAlert size={14} /> {status.text}
        </p>
      ) : null}
      <p className="field-hint">
        The key is stored only in this browser, never in backups or the activity log. When you chat, the model gets your message, your tasks and this week’s schedule, and nothing else.
      </p>
    </div>
  );
}
