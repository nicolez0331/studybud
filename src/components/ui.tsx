// Small shared UI pieces and the app-wide UI context (which editor is open, which view is shown).

import { createContext, isValidElement, useContext, useEffect, useId, useRef, type ReactNode } from 'react';
import type { Health } from '../engine/forecast';
import type { CalEvent, Task } from '../types';
import { IconX } from './Icons';

export type View = 'today' | 'week' | 'tasks' | 'insights' | 'settings';

export type Editor =
  | { type: 'event'; event?: CalEvent; start?: number; repeat?: boolean }
  | { type: 'task'; task?: Task }
  | { type: 'complete'; task: Task };

export interface UI {
  view: View;
  setView: (v: View) => void;
  open: (e: Editor) => void;
  openAssistant: (prefill?: string) => void;
}

export const UIContext = createContext<UI | null>(null);

export function useUI(): UI {
  const ctx = useContext(UIContext);
  if (!ctx) throw new Error('useUI must be used inside the app shell');
  return ctx;
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the latest onClose without re-running the focus effect: parents re-render on every engine tick,
  // and re-running it would pull focus back to the first field while the student is typing.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.modal-x)');
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn modal-x" onClick={onClose} aria-label="Close">
            <IconX />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/** Options in a row. `hint` is shown as a tooltip on hover; pages also show the chosen option's hint below. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; hint?: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)} title={o.hint}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Monday-first weekday picker. */
export function DayPicker({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) {
  return (
    <div className="days" role="group" aria-label="Days of the week">
      {[1, 2, 3, 4, 5, 6, 0].map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={value.includes(d)}
          aria-label={DAY_NAMES[d]}
          className={value.includes(d) ? 'on' : ''}
          onClick={() => onChange(value.includes(d) ? value.filter((x) => x !== d) : [...value, d].sort())}
        >
          {DAY_LETTERS[d]}
        </button>
      ))}
    </div>
  );
}

export function HealthChip({ health, label }: { health: Health; label: string }) {
  return <span className={`chip h-${health}`}>{label}</span>;
}

const NATIVE = new Set(['input', 'select', 'textarea']);

/** A labelled form row. A single native control gets a real <label>; a group of buttons gets role="group",
 *  because a <label> forwards clicks on its text to the first button inside it. */
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  const id = useId();
  const single = isValidElement(children) && typeof children.type === 'string' && NATIVE.has(children.type);
  const hintEl = hint ? <span className="field-hint">{hint}</span> : null;
  if (single)
    return (
      <label className="field">
        <span className="field-label">{label}</span>
        {children}
        {hintEl}
      </label>
    );
  return (
    <div className="field" role="group" aria-labelledby={id}>
      <span className="field-label" id={id}>
        {label}
      </span>
      {children}
      {hintEl}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}
