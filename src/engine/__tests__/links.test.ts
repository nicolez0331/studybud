// The two study links: /a has Plan Recovery, /b doesn't. Same steps in both.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState, ProposalPrompt } from '../../types';

const NOW = new Date(2026, 11, 24, 10, 0).getTime();
const MIN = 60_000;

async function open(pathname: string, saved: Record<string, string> = {}) {
  vi.resetModules();
  const store = new Map(Object.entries(saved));
  vi.stubGlobal('location', { pathname, search: '?p=P1' });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  const { reducer } = await import('../../store/reducer');
  const persist = await import('../../store/persist');
  const { DEFAULT_SETTINGS } = await import('../state');
  return { reducer, ...persist, DEFAULT_SETTINGS, store };
}

/** Tasks 1, 2 and 4 of the test: add a report, accept its plan, skip the next session. */
function skipOne(app: Awaited<ReturnType<typeof open>>): AppState {
  let s = app.reducer(app.loadState(NOW), { type: 'onboard', settings: { ...app.DEFAULT_SETTINGS }, classes: [], imported: [] });
  s = app.reducer(s, { type: 'chat/send', text: 'I have a report due in 3 days' });
  const plan = s.prompts.find((p) => p.kind === 'proposal' && p.status === 'shown')!;
  s = app.reducer(s, { type: 'proposal/accept', id: plan.id });
  const next = s.events.filter((e) => e.kind === 'study').sort((a, b) => a.start - b.start)[0];
  s = app.reducer(s, { type: 'block/answer', blockId: next.id, answer: 'skipped' });
  for (let i = 1; i <= 20; i++) {
    vi.setSystemTime(NOW + i * MIN);
    s = app.reducer(s, { type: 'tick', now: NOW + i * MIN });
  }
  return s;
}
const fixes = (s: AppState) => s.prompts.filter((p): p is ProposalPrompt => p.kind === 'proposal' && !p.userInitiated);

describe('study links', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('/a suggests a plan fix after a skipped session, and accepting it plans the work again', async () => {
    const app = await open('/a');
    let s = skipOne(app);
    expect(s.settings.study).toEqual({ participant: 'P1', condition: 'A' });
    const fix = fixes(s).find((p) => p.status === 'shown')!;
    expect(fix).toBeTruthy();
    const skipped = s.events.find((e) => e.status === 'skipped')!;
    // The new time is not the one that was just skipped.
    for (const c of fix.changes) if (c.after) expect(c.after.start >= skipped.end || c.after.end <= skipped.start).toBe(true);
    expect(s.tasks[0].title).toBe('Report');
    expect(new Date(s.tasks[0].due).getDate()).toBe(27);
    const planned = () => s.events.filter((e) => e.kind === 'study' && e.status === 'planned').length;
    const before = planned();
    s = app.reducer(s, { type: 'proposal/accept', id: fix.id });
    expect(planned()).toBeGreaterThan(before);
  });

  it('/b makes the same first plan but never suggests a fix', async () => {
    const s = skipOne(await open('/b'));
    expect(s.settings.study.condition).toBe('B');
    expect(s.events.some((e) => e.kind === 'study' && e.status === 'skipped')).toBe(true);
    expect(s.prompts.filter((p) => (p.kind === 'proposal' && !p.userInitiated) || p.kind === 'overload' || p.kind === 'insight')).toHaveLength(0);
  });

  it('the link wins over a restored backup, and the second link starts without tasks', async () => {
    const a = await open('/a');
    const s = skipOne(a);
    a.saveState(s);
    const b = await open('/b', Object.fromEntries(a.store));
    const fresh = b.loadState(NOW);
    expect(fresh.settings.onboarded).toBe(true);
    expect(fresh.settings.study.condition).toBe('B');
    expect(fresh.tasks).toHaveLength(0);
    expect(fresh.events.filter((e) => e.kind === 'study')).toHaveLength(0);
    expect(b.reducer(fresh, { type: 'restore', state: s }).settings.study.condition).toBe('B');
  });
});
