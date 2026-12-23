import { createContext, useCallback, useContext, useEffect, useReducer, useRef, useState, type Dispatch, type ReactNode } from 'react';
import { connection, onAIConfigChange, type Connection } from '../ai/client';
import { AI_TIMEOUT_NOTE } from '../engine/agent';
import { askAgent, llmExplain } from '../engine/llm';
import type { AppState } from '../types';
import { loadState, saveState } from './persist';
import { reducer, type Action } from './reducer';

interface Store {
  state: AppState;
  dispatch: Dispatch<Action>;
  /** Send a chat message: to the AI model when one is connected, otherwise to the built-in planner. */
  send: (text: string) => Promise<void>;
  thinking: boolean;
}

const StoreContext = createContext<Store | null>(null);

const TICK_MS = 15_000;

async function notify(title: string, body: string, tag: string): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (reg) await reg.showNotification(title, { body, tag, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: location.pathname } });
    else new Notification(title, { body, tag, icon: '/icon-192.png' });
  } catch {
    // Notifications are a nice-to-have.
  }
}

/** Which AI model the chat uses right now (null = the built-in planner). Updates when Settings change. */
export function useAIConnection(): { conn: Connection; checked: boolean } {
  const [conn, setConn] = useState<Connection>(null);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = () =>
      void connection().then((c) => {
        if (!alive) return;
        setConn(c);
        setChecked(true);
      });
    check();
    const off = onAIConfigChange(check);
    return () => {
      alive = false;
      off();
    };
  }, []);
  return { conn, checked };
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, () => loadState(Date.now()));
  const [thinking, setThinking] = useState(false);

  // The assistant's heartbeat: it checks the schedule every few seconds and when you come back.
  useEffect(() => {
    const tick = () => dispatch({ type: 'tick', now: Date.now() });
    tick();
    const id = window.setInterval(tick, TICK_MS);
    const onVisible = () => document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Save soon after changes, and when the page is hidden.
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    const id = window.setTimeout(() => saveState(latest.current), 400);
    return () => window.clearTimeout(id);
  }, [state]);
  useEffect(() => {
    const flush = () => saveState(latest.current);
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
    };
  }, []);

  // System notifications for urgent suggestions and reminders (only if the student allowed them).
  useEffect(() => {
    if (!state.outbox.length) return;
    for (const n of state.outbox) void notify(n.title, n.body, n.id);
    dispatch({ type: 'outbox/clear' });
  }, [state.outbox]);

  // With an AI model: reword the reason of each suggestion the assistant brings up on its own.
  const explained = useRef(new Set<string>());
  useEffect(() => {
    if (!state.settings.useLLM) return;
    const fresh = state.prompts.filter((p) => p.kind === 'proposal' && p.status === 'shown' && !p.userInitiated && !p.whyByLLM && !explained.current.has(p.id));
    if (!fresh.length) return;
    void connection().then((conn) => {
      if (!conn) return;
      for (const p of fresh) {
        if (p.kind !== 'proposal' || explained.current.has(p.id)) continue;
        explained.current.add(p.id);
        void llmExplain(p).then((why) => {
          if (why) dispatch({ type: 'why/set', id: p.id, why, replaces: p.why });
        });
      }
    });
  }, [state.prompts, state.settings.useLLM]);

  const busy = useRef(false);
  const send = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy.current) return;
    busy.current = true;
    dispatch({ type: 'chat/user', text: trimmed });
    try {
      const conn = latest.current.settings.useLLM ? await connection() : null;
      if (!conn) {
        dispatch({ type: 'chat/rules', text: trimmed });
        return;
      }
      setThinking(true);
      try {
        const reply = await askAgent(latest.current, trimmed, Date.now());
        dispatch({ type: 'chat/ai', reply });
      } catch (e) {
        dispatch({ type: 'chat/rules', text: trimmed, note: AI_TIMEOUT_NOTE((e as Error).message) });
      }
    } finally {
      setThinking(false);
      busy.current = false;
    }
  }, []);

  return <StoreContext.Provider value={{ state, dispatch, send, thinking }}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside <StoreProvider>');
  return ctx;
}

/** Re-render on a media query (e.g. to show suggestions inline on small screens). */
export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const on = () => setMatch(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

/** The current time, refreshed every few seconds (for clocks and the "now" line). */
export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
