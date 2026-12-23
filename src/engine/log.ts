// Activity log (exportable as CSV for the study) and the assistant's decision log
// ("why did StudyBud stay quiet?"), both kept in the browser.

import type { AppState, Decision, LogEntry } from '../types';

const MAX_LOG = 5000;
const MAX_DECISIONS = 150;

export function addLog(s: AppState, type: string, data: Record<string, unknown> = {}): AppState {
  const entry: LogEntry = { t: s.now, type, data: { condition: s.settings.study?.condition ?? 'A', ...data } };
  return { ...s, log: [...s.log, entry].slice(-MAX_LOG) };
}

export function addDecision(s: AppState, text: string, tone: Decision['tone']): AppState {
  if (s.decisions[0]?.text === text) return s;
  return { ...s, decisions: [{ t: s.now, text, tone }, ...s.decisions].slice(0, MAX_DECISIONS) };
}

function csvCell(v: unknown): string {
  const text = v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function localIso(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** One row per logged event. The participant code and the study version (A/B) are on every row. */
export function logToCsv(log: LogEntry[], participant = ''): string {
  const header = ['participant', 'condition', 'timestamp', 'event', 'prompt_id', 'kind', 'trigger', 'urgency', 'channel', 'response_sec', 'details'];
  const rows = log.map((e) => {
    // `style` was written by the earlier version of the app; it is dropped from the details.
    const { condition, style: _style, id, kind, trigger, urgency, channel, responseSec, ...rest } = e.data as Record<string, unknown>;
    return [participant, condition ?? 'A', localIso(e.t), e.type, id, kind, trigger, urgency, channel, responseSec, Object.keys(rest).length ? rest : '']
      .map(csvCell)
      .join(',');
  });
  return [header.join(','), ...rows].join('\n');
}
