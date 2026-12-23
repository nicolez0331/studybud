// Focus timer and toasts.

import { useEffect, useRef, useState } from 'react';
import { durMin, fmtTime } from '../engine/time';
import { useNow, useStore } from '../store/context';
import type { Toast } from '../types';
import { IconCheck, IconExpand, IconMinimize, IconPause, IconPlay, IconUndo, IconX } from './Icons';

const MIN_KEY = 'studybud:focus-minimized';
const OPEN_EVENT = 'studybud:open-timer';

/** Bring a minimized timer back to full screen (e.g. from a task card). */
export function openFocusTimer(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/** Two soft notes when the timer runs out. Silent if the browser doesn't allow sound yet. */
function chime(): void {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [880, 1175].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = ctx.currentTime + i * 0.28;
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.95);
    });
    setTimeout(() => void ctx.close(), 1600);
  } catch {
    // Sound is a nice-to-have.
  }
}

export function FocusOverlay() {
  const { state, dispatch } = useStore();
  const now = useNow(1000);
  const f = state.focus;
  const [minimized, setMinimized] = useState(() => {
    try {
      return sessionStorage.getItem(MIN_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [partly, setPartly] = useState(false);
  const rang = useRef<number | null>(null);
  const paused = Boolean(f?.pausedAt);
  // The clock refreshes once a second, so it can lag the start by a moment: never show more than the session.
  const left = f ? Math.min(f.end - f.start, f.pausedAt ? f.end - f.pausedAt : f.end - now) : 0;
  const timeUp = Boolean(f) && !paused && left <= 0;

  const minimize = (on: boolean) => {
    setMinimized(on);
    try {
      sessionStorage.setItem(MIN_KEY, on ? '1' : '0');
    } catch {
      // fine
    }
  };

  // When the time is up: sound once, open the timer, and let the engine log it right away.
  useEffect(() => {
    if (!timeUp || !f || rang.current === f.start) return;
    rang.current = f.start;
    chime();
    setMinimized(false);
    dispatch({ type: 'tick', now: Date.now() });
  }, [timeUp, f, dispatch]);
  useEffect(() => {
    if (!f) setPartly(false);
  }, [f]);
  useEffect(() => {
    const open = () => minimize(false);
    window.addEventListener(OPEN_EVENT, open);
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, []);

  if (!f) return null;
  const total = Math.max(1, f.end - f.start);
  const progress = Math.min(1, Math.max(0, 1 - left / total));
  const r = 108;
  const c = 2 * Math.PI * r;

  if (minimized && !timeUp) {
    return (
      <div className="focus-mini" role="region" aria-label={`Focus timer: ${f.title}`}>
        <button className="focus-mini-main" onClick={() => minimize(false)} title="Open the timer">
          <svg viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="15" className="ring-bg" />
            <circle cx="18" cy="18" r="15" className="ring-fg" strokeDasharray={2 * Math.PI * 15} strokeDashoffset={2 * Math.PI * 15 * (1 - progress)} />
          </svg>
          <span className="focus-mini-time">{paused ? 'Paused' : clock(left)}</span>
          <span className="focus-mini-title">{f.title}</span>
        </button>
        <button className="icon-btn on-dark" onClick={() => dispatch({ type: paused ? 'focus/resume' : 'focus/pause' })} aria-label={paused ? 'Resume timer' : 'Pause timer'}>
          {paused ? <IconPlay size={15} /> : <IconPause size={15} />}
        </button>
        <button className="icon-btn on-dark" onClick={() => minimize(false)} aria-label="Open the timer">
          <IconExpand size={15} />
        </button>
      </div>
    );
  }

  return (
    <div className="focus" role="dialog" aria-modal="true" aria-label={`Focus timer: ${f.title}`}>
      <div className="focus-inner">
        <p className="focus-label">{timeUp ? 'Time’s up' : paused ? 'Paused' : 'Focus timer'}</p>
        <h2 className="focus-title">{f.title}</h2>
        <div className={`focus-ring ${paused ? 'paused' : ''} ${timeUp ? 'done' : ''}`}>
          <svg viewBox="0 0 240 240" aria-hidden="true">
            <circle cx="120" cy="120" r={r} className="ring-bg" />
            <circle cx="120" cy="120" r={r} className="ring-fg" strokeDasharray={c} strokeDashoffset={c * (1 - progress)} />
          </svg>
          <div className="focus-time" aria-live="off">
            {timeUp ? <IconCheck size={56} /> : clock(left)}
          </div>
        </div>
        {timeUp ? (
          <>
            <p className="focus-note">How did it go? Your answer counts toward the task and teaches StudyBud your pace.</p>
            {partly ? (
              <div className="focus-actions" role="group" aria-label="How much got done?">
                {[25, 50, 75].map((pct) => (
                  <button key={pct} className="btn on-dark" onClick={() => dispatch({ type: 'focus/finish', answer: 'partial', fraction: pct / 100 })}>
                    {pct} %
                  </button>
                ))}
                <button className="btn ghost on-dark" onClick={() => setPartly(false)}>
                  Back
                </button>
              </div>
            ) : (
              <div className="focus-actions">
                <button className="btn primary" onClick={() => dispatch({ type: 'focus/finish', answer: 'done' })}>
                  <IconCheck size={15} /> Done
                </button>
                <button className="btn on-dark" onClick={() => setPartly(true)}>
                  Partly done
                </button>
                <button className="btn on-dark" onClick={() => dispatch({ type: 'focus/extend', minutes: 10 })}>
                  10 more minutes
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <p className="focus-note">
              {paused
                ? 'The pause doesn’t count: the session ends that much later.'
                : `Until ${fmtTime(f.end)} (${durMin(f.start, f.end)} min). Suggestions and reminders wait until you’re done.`}
            </p>
            <div className="focus-actions">
              <button className="btn primary" onClick={() => dispatch({ type: 'focus/finish', answer: 'done' })}>
                <IconCheck size={15} /> I’m done
              </button>
              {paused ? (
                <button className="btn on-dark" onClick={() => dispatch({ type: 'focus/resume' })}>
                  <IconPlay size={14} /> Resume
                </button>
              ) : (
                <button className="btn on-dark" onClick={() => dispatch({ type: 'focus/pause' })}>
                  <IconPause size={14} /> Pause
                </button>
              )}
              {!paused ? (
                <button className="btn on-dark" onClick={() => dispatch({ type: 'focus/extend', minutes: 10 })}>
                  +10 min
                </button>
              ) : null}
              <button className="btn on-dark" onClick={() => minimize(true)}>
                <IconMinimize size={14} /> Minimize
              </button>
              <button className="btn ghost on-dark" onClick={() => dispatch({ type: 'focus/stop' })}>
                End now
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ToastItem({ t, canUndo }: { t: Toast; canUndo: boolean }) {
  const { state, dispatch } = useStore();
  // Each message has its own timer, so an older one doesn't linger while newer ones arrive.
  useEffect(() => {
    const id = window.setTimeout(() => dispatch({ type: 'toast/dismiss', id: t.id }), t.action === 'undo' ? 8000 : 5000);
    return () => window.clearTimeout(id);
  }, [t.id, t.action, dispatch]);
  return (
    <div className="toast">
      <span>{t.text}</span>
      {t.action === 'undo' && canUndo ? (
        <button
          className="toast-act"
          onClick={() => {
            dispatch({ type: 'undo' });
            dispatch({ type: 'toast/dismiss', id: t.id });
          }}
        >
          <IconUndo size={14} /> Undo
        </button>
      ) : null}
      {t.action === 'focus' && t.payload ? (
        <button
          className="toast-act"
          onClick={() => {
            const e = state.events.find((x) => x.id === t.payload);
            if (e) dispatch({ type: 'focus/start', title: e.title, minutes: Math.max(5, durMin(Math.max(Date.now(), e.start), e.end)), blockId: e.id, taskId: e.taskId });
            dispatch({ type: 'toast/dismiss', id: t.id });
          }}
        >
          Start focus
        </button>
      ) : null}
      <button className="icon-btn" onClick={() => dispatch({ type: 'toast/dismiss', id: t.id })} aria-label="Close message">
        <IconX size={14} />
      </button>
    </div>
  );
}

export function Toasts() {
  const { state } = useStore();
  if (!state.toasts.length) return null;
  // Undo always reverts the most recent change, so only the newest undo message offers it.
  const lastUndo = [...state.toasts].reverse().find((t) => t.action === 'undo')?.id;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {state.toasts.slice(-2).map((t) => (
        <ToastItem key={t.id} t={t} canUndo={t.id === lastUndo && state.undo.length > 0} />
      ))}
    </div>
  );
}
