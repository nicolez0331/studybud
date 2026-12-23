// Shared state helpers used by the proactive engine and by user actions.

import type { AppState, Prompt, Toast } from '../types';
import { uid } from './ids';
import { durMin, partOfDay } from './time';

export type BlockResult = 'done' | 'partial' | 'skipped';

export function replacePrompt(s: AppState, p: Prompt): AppState {
  return { ...s, prompts: s.prompts.map((x) => (x.id === p.id ? p : x)) };
}

export function markHandled(s: AppState, keys: string[], at: number, value?: number): AppState {
  if (!keys.length) return s;
  const handled = { ...s.handled };
  for (const k of keys) handled[k] = value === undefined ? { at } : { at, value };
  return { ...s, handled };
}

export function addToast(s: AppState, text: string, action?: Toast['action'], payload?: string): AppState {
  const actionLabel = action === 'undo' ? 'Undo' : action === 'focus' ? 'Start focus' : action === 'open-task' ? 'Open' : undefined;
  return { ...s, toasts: [...s.toasts, { id: uid('tst'), text, action, actionLabel, payload, at: s.now }].slice(-3) };
}

export function isActive(p: Prompt): boolean {
  return p.status === 'pending' || p.status === 'shown' || p.status === 'snoozed';
}

/** Weekday + part of day, e.g. "5:evening" for Friday evening. Used to spot patterns. */
export function bucketOf(t: number): string {
  return `${new Date(t).getDay()}:${partOfDay(t)}`;
}

/** Record what happened in a study block (from a check-in or a focus session). */
export function recordBlockResult(s: AppState, blockId: string, result: BlockResult, fraction: number, now: number): AppState {
  const block = s.events.find((e) => e.id === blockId);
  if (!block) return s;
  const len = durMin(block.start, block.end);
  const doneMin = result === 'done' ? len : result === 'partial' ? Math.round(len * fraction) : 0;
  const events = s.events.map((e) => (e.id === blockId ? { ...e, status: result, doneFraction: result === 'partial' ? fraction : undefined } : e));
  let next: AppState = { ...s, events };

  // Learn when sessions tend to happen (only the first answer per block counts).
  if (block.status === 'planned' || block.status === undefined) {
    const key = bucketOf(block.start);
    const prev = next.learning.outcomes[key] ?? { done: 0, partial: 0, skipped: 0 };
    next = {
      ...next,
      learning: { ...next.learning, outcomes: { ...next.learning.outcomes, [key]: { ...prev, [result]: prev[result] + 1 } } },
    };
  }

  if (block.taskId && doneMin > 0) {
    let finished: string | undefined;
    next = {
      ...next,
      tasks: next.tasks.map((t) => {
        if (t.id !== block.taskId) return t;
        const done = Math.min(t.effortMin, t.doneMin + doneMin);
        if (done >= t.effortMin && !t.completedAt) finished = t.title;
        return { ...t, doneMin: done, completedAt: done >= t.effortMin ? (t.completedAt ?? now) : t.completedAt };
      }),
    };
    if (finished) next = addToast(next, `${finished} is done. Nice work!`);
  }
  // Remove the block from the open check-in card.
  next = {
    ...next,
    prompts: next.prompts.map((p) => {
      if (p.kind !== 'checkin' || !isActive(p) || !p.blockIds.includes(blockId)) return p;
      const blockIds = p.blockIds.filter((id) => id !== blockId);
      return blockIds.length ? { ...p, blockIds } : { ...p, blockIds, status: 'answered' as const, respondedAt: now };
    }),
  };
  return markHandled(next, [`checkin:${block.id}:${block.end}`], now);
}
