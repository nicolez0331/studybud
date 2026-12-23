import { describe, expect, it } from 'vitest';
import { migrate } from '../../store/persist';
import type { AppState, CalEvent, ProposalPrompt } from '../../types';
import { finishFocusNow, moveEvent, newTask, pauseFocus, resumeFocus, startFocus, startNow, undoLast } from '../actions';
import { applyAgentReply, buildMessages, parseAgentReply } from '../agent';
import { breakdown } from '../breakdown';
import { logToCsv } from '../log';
import { planTask } from '../planner';
import { busyState, engineTick } from '../proactive';
import { createSampleState } from '../sample';
import { createInitialState, DEFAULT_SETTINGS } from '../state';
import { durMin, startOfDay } from '../time';

// Monday 9 November 2026
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).getTime();
const empty = (now: number, patch: Partial<AppState['settings']> = {}) => createInitialState(now, { ...DEFAULT_SETTINGS, onboarded: true, ...patch });

describe('task breakdown', () => {
  it('names steps after the kind of work and the title', () => {
    expect(breakdown('essay', 240, 'Lab report').map((x) => x.title)).toEqual(['Analyse the results', 'Write methods and results', 'Discussion and final check']);
    expect(breakdown('presentation', 180, 'Ergonomics proposal slides')[1].title).toBe('Build the slides');
    expect(breakdown('reading', 45, 'Read chapter 7')).toHaveLength(1);
    expect(breakdown('essay', 240, 'Lab report').reduce((m, x) => m + x.minutes, 0)).toBe(240);
  });

  it('spreads the steps over several days, in order, and finishes a day early', () => {
    const now = at(9, 9);
    const s0 = empty(now);
    const task = newTask(s0, { title: 'Lab report', due: at(13, 17), estimateMin: 240, weight: 3 }, now);
    const plan = planTask({ ...s0, tasks: [task] }, task, now)!;
    expect(plan.breakdown).toBeDefined();
    const sessions = plan.changes.filter((c) => c.after).sort((a, b) => a.after!.start - b.after!.start);
    const days = sessions.map((c) => startOfDay(c.after!.start));
    expect(new Set(days).size).toBeGreaterThanOrEqual(3);
    // One step a day: no day gets two sessions of this task.
    expect(new Set(days).size).toBe(days.length);
    // The steps keep their order.
    expect(sessions[0].title).toContain('Analyse');
    expect(sessions[sessions.length - 1].title).toContain('Discussion');
    // Done before Friday, the deadline day.
    expect(Math.max(...days)).toBeLessThan(startOfDay(at(13, 17)));
    expect(sessions.reduce((m, c) => m + durMin(c.after!.start, c.after!.end), 0)).toBe(240);
  });

  it('never plans a sliver: what is left of a half-done step joins the next session', () => {
    const s = createSampleState(at(9, 11, 40), DEFAULT_SETTINGS);
    for (const e of s.events.filter((x) => x.kind === 'study' && x.status === 'planned')) expect(durMin(e.start, e.end)).toBeGreaterThanOrEqual(DEFAULT_SETTINGS.sessionMinMin);
  });
});

describe('the AI assistant', () => {
  const now = at(9, 11, 40);

  it('reads the model’s JSON and drops anything it doesn’t know', () => {
    const r = parseAgentReply('```json\n{"reply":"Hi","actions":[{"type":"add_task","title":"Essay","due":"2026-11-13"},{"type":"hack","x":1},{"type":"prefer","peak":"midnight"}]}\n```');
    expect(r?.reply).toBe('Hi');
    expect(r?.actions.map((a) => a.type)).toEqual(['add_task']);
    expect(parseAgentReply('{ "reply": broken')).toBeNull();
    expect(parseAgentReply('Just some words')?.actions).toEqual([]);
  });

  it('does several things from one message, and plans them for approval', () => {
    let s = empty(now);
    s = { ...s, chat: [{ id: 'u1', role: 'user', text: 'My Econ class is every Tuesday 13:30-15:05. Lab report due Friday 17:00, 3h. Busy Thursday evening.', at: now }] };
    s = applyAgentReply(
      s,
      {
        reply: 'Got it, here’s a plan.',
        actions: [
          { type: 'add_event', title: 'Managerial Economics', kind: 'class', start: '2026-11-10T13:30', end: '2026-11-10T15:05', repeat_weekdays: [2] },
          { type: 'add_task', title: 'Lab report', due: '2026-11-13T17:00', hours: 3, kind: 'essay', steps: [{ title: 'Analyse the data', minutes: 60 }, { title: 'Write it up', minutes: 90 }, { title: 'Final check', minutes: 30 }] },
          { type: 'busy', start: '2026-11-12T18:00', end: '2026-11-12T23:00', label: 'Busy' },
        ],
      },
      now,
    );
    const classes = s.events.filter((e) => e.title === 'Managerial Economics');
    expect(classes.length).toBeGreaterThan(10);
    expect(new Set(classes.map((e) => e.seriesId)).size).toBe(1);
    const task = s.tasks.find((t) => t.title === 'Lab report')!;
    expect(task.stepsBy).toBe('ai');
    expect(task.steps.map((x) => x.title)).toEqual(['Analyse the data', 'Write it up', 'Final check']);
    const msg = s.chat[s.chat.length - 1];
    expect(msg.ai).toBe(true);
    expect(msg.notes).toHaveLength(3);
    expect(msg.cards).toHaveLength(2);
    // Nothing is in the calendar yet except the class the student stated: plans wait for approval.
    expect(s.events.some((e) => e.taskId === task.id)).toBe(false);
    const breakdownCard = s.prompts.find((p): p is ProposalPrompt => p.kind === 'proposal' && Boolean(p.breakdown));
    expect(breakdownCard?.breakdown?.aiSteps).toBe(true);
    // Sessions avoid the new class.
    for (const c of breakdownCard!.changes.filter((x) => x.after)) for (const e of classes) expect(c.after!.start < e.end && e.start < c.after!.end).toBe(false);
  });

  it('refuses dates in the past instead of guessing', () => {
    const s = applyAgentReply(empty(now), { reply: 'Added.', actions: [{ type: 'add_task', title: 'Old essay', due: '2026-11-01T12:00' }] }, now);
    expect(s.tasks).toHaveLength(0);
    expect(s.chat[s.chat.length - 1].notes?.[0]).toContain('already passed');
  });

  it('gives the model the week, with ids only for sessions it may move', () => {
    const s = createSampleState(now, DEFAULT_SETTINGS);
    const withUser = { ...s, chat: [...s.chat, { id: 'u', role: 'user' as const, text: 'How’s my week?', at: now }] };
    const msgs = buildMessages(withUser, 'How’s my week?', now);
    expect(msgs[0].content).toContain('Now: Monday 2026-11-09T11:40');
    expect(msgs[0].content).toMatch(/Stats PS3: Part \d of 3 \[study, id blk_/);
    expect(msgs[0].content).toContain('[class]');
    expect(msgs.filter((m) => m.content === 'How’s my week?')).toHaveLength(1);
  });
});

describe('study version B (no Plan Recovery)', () => {
  const after = at(9, 11, 32);
  it('plans and checks in, but doesn’t fix the week', () => {
    const a = engineTick(createSampleState(after, DEFAULT_SETTINGS), after);
    const b = engineTick(createSampleState(after, { ...DEFAULT_SETTINGS, study: { participant: 'P01', condition: 'B' } }), after);
    const fixes = (s: AppState) => s.prompts.filter((p) => (p.kind === 'proposal' && !p.userInitiated) || p.kind === 'overload' || p.kind === 'insight');
    expect(fixes(a).length).toBeGreaterThan(0);
    expect(fixes(b)).toHaveLength(0);
    expect(b.prompts.some((p) => p.kind === 'briefing')).toBe(true);
    // Switching an existing week to B takes back what Plan Recovery had prepared.
    const switched = engineTick({ ...a, settings: { ...a.settings, study: { participant: 'P01', condition: 'B' } } }, after + 60_000);
    expect(fixes(switched).filter((p) => p.status === 'shown' || p.status === 'pending')).toHaveLength(0);
  });

  it('marks every logged row with the version and the participant', () => {
    const b = engineTick(createSampleState(after, { ...DEFAULT_SETTINGS, study: { participant: 'P01', condition: 'B' } }), after);
    const csv = logToCsv(b.log, 'P01').split('\n');
    expect(csv[0].startsWith('participant,condition,timestamp')).toBe(true);
    expect(csv.slice(1).every((row) => row.startsWith('P01,B,'))).toBe(true);
  });
});

describe('reminders', () => {
  const block = (start: number): CalEvent => ({ id: 'b1', title: 'Stats PS3: Part 2 of 3', kind: 'study', start, end: start + 60 * 60_000, status: 'planned', source: 'ai' });
  it('come the chosen number of minutes before a session, or not at all', () => {
    const s = { ...empty(at(9, 13, 50)), events: [block(at(9, 14))] };
    expect(engineTick(s, at(9, 13, 50)).toasts.some((t) => t.text.startsWith('In 10 min'))).toBe(true);
    const off = { ...s, settings: { ...s.settings, sessionReminderMin: 0 } };
    expect(engineTick(off, at(9, 13, 50)).toasts).toHaveLength(0);
    expect(engineTick(off, at(9, 14, 0)).toasts).toHaveLength(0);
  });
});

describe('dragging in the week', () => {
  it('moves a missed session to a new time and keeps its history; undo puts it back', () => {
    const now = at(9, 11, 40);
    const s = createSampleState(now, DEFAULT_SETTINGS);
    const missed = s.events.find((e) => e.kind === 'study' && e.status === 'skipped')!;
    const moved = moveEvent(s, missed.id, at(10, 16), at(10, 17), now);
    const old = moved.events.find((e) => e.id === missed.id)!;
    expect(old.status).toBe('skipped');
    const fresh = moved.events.find((e) => e.id === old.rescheduledTo)!;
    expect([fresh.start, fresh.status]).toEqual([at(10, 16), 'planned']);
    expect(moved.toasts[moved.toasts.length - 1].text).toContain('Tue 16:00');
    expect(undoLast(moved, now).events).toEqual(s.events);
  });
});

describe('focus timer', () => {
  it('pauses, resumes without losing time, and records the session when finished', () => {
    const t0 = at(9, 16);
    let s = createSampleState(t0, DEFAULT_SETTINGS);
    const task = s.tasks.find((t) => t.title === 'Read chapter 4')!;
    s = startNow(s, task.id, 50, t0);
    const end = s.focus!.end;
    s = pauseFocus(s, t0 + 10 * 60_000);
    expect(busyState(s, t0 + 20 * 60_000).kind).toBe('focus');
    s = resumeFocus(s, t0 + 25 * 60_000);
    expect(s.focus!.end).toBe(end + 15 * 60_000);
    s = finishFocusNow(s, s.focus!.end, 'done');
    expect(s.focus).toBeUndefined();
    expect(s.tasks.find((t) => t.id === task.id)!.doneMin).toBeGreaterThanOrEqual(50);
  });

  it('a timer you started for a missed session makes that plan fix unnecessary', () => {
    const now = at(9, 11, 32);
    let s = engineTick(createSampleState(now, DEFAULT_SETTINGS), now);
    const reading = s.tasks.find((t) => t.title === 'Read chapter 4')!;
    const fixFor = (x: AppState) => x.prompts.find((p) => p.kind === 'proposal' && !p.userInitiated && p.taskIds?.includes(reading.id) && (p.status === 'shown' || p.status === 'pending'));
    expect(fixFor(s)).toBeDefined();
    s = engineTick(startNow(s, reading.id, 50, now + 60_000), now + 60_000);
    expect(fixFor(s)).toBeUndefined();
  });

  it('starts as a plain focus session too', () => {
    const s = startFocus(empty(at(9, 9)), at(9, 9), 'Reading', 25);
    expect(busyState(s, at(9, 9, 10)).kind).toBe('focus');
  });
});

describe('saved data from the StudyRoute version', () => {
  it('is carried over with the new settings', () => {
    const old = { ...empty(at(9, 9)), version: 5, settings: { ...DEFAULT_SETTINGS, onboarded: true, reminderStyle: 'digest' } } as unknown;
    const s = migrate(old)!;
    expect(s.version).toBe(6);
    expect(s.settings.delivery).toBe('digest');
    expect(s.settings.study.condition).toBe('A');
    expect('reminderStyle' in s.settings).toBe(false);
  });
});
