import { describe, expect, it } from 'vitest';
import { acceptProposal, newTask, undoLast } from '../actions';
import { forecastTasks } from '../forecast';
import { exportIcs, parseIcs } from '../ics';
import { nowInfo } from '../nextAction';
import { applyPace, learnPace, paceFor } from '../pace';
import { planTask } from '../planner';
import { assistantStatus, engineTick, releaseHeld } from '../proactive';
import { createSampleState } from '../sample';
import { createInitialState, DEFAULT_LEARNING, DEFAULT_SETTINGS } from '../state';
import type { AppState, ProposalPrompt } from '../../types';

const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).getTime();
const shown = (s: AppState) => s.prompts.filter((p) => p.status === 'shown');
const held = (s: AppState) => s.prompts.filter((p) => p.status === 'pending' && p.heldReason);

describe('when the assistant speaks up', () => {
  // Monday 9 Nov, during the Ergonomics class (09:50–11:25). Sunday evening's session was skipped.
  const inClass = engineTick(createSampleState(at(9, 10, 20), DEFAULT_SETTINGS), at(9, 10, 20));

  it('holds everything during a class and says why', () => {
    expect(shown(inClass).length).toBe(0);
    expect(held(inClass).length).toBeGreaterThan(0);
    expect(assistantStatus(inClass)).toContain('Ergonomics');
  });

  it('delivers right after class, at most two things at once', () => {
    const after = engineTick(inClass, at(9, 11, 32));
    const spaced = shown(after).filter((p) => p.kind !== 'checkin');
    expect(spaced.length).toBe(2);
    expect(spaced.some((p) => p.kind === 'proposal')).toBe(true);
    expect(after.decisions.some((d) => d.text.includes('right after Ergonomics'))).toBe(true);
    // The rest follows half an hour later.
    const later = engineTick(after, at(9, 12, 5));
    expect(held(later).length).toBe(0);
  });

  it('shows held updates at once when the student asks', () => {
    const released = releaseHeld(inClass, at(9, 10, 25));
    expect(held(released).length).toBe(0);
    expect(shown(released).length).toBeGreaterThan(0);
  });

  it('updates a waiting suggestion when the calendar changes, so nothing is double-booked', () => {
    let s = engineTick(inClass, at(9, 11, 32));
    const recovery = shown(s).find((x): x is ProposalPrompt => x.kind === 'proposal')!;
    // The student books something exactly where the suggestion wanted to put the session.
    const slot = recovery.changes.find((c) => c.after && c.taskId)!.after!;
    s = { ...s, events: [...s.events, { id: 'dentist', title: 'Dentist', kind: 'personal', start: slot.start, end: slot.end, source: 'user' }] };
    s = engineTick(s, at(9, 11, 40));
    const updated = s.prompts.find((x): x is ProposalPrompt => x.id === recovery.id)!;
    expect(updated.status).toBe('shown');
    for (const c of updated.changes.filter((x) => x.after && x.taskId)) {
      expect(c.after!.start < slot.end && slot.start < c.after!.end).toBe(false);
    }
  });

  it('undo brings an accepted suggestion back', () => {
    const after = engineTick(inClass, at(9, 11, 32));
    const p = shown(after).find((x): x is ProposalPrompt => x.kind === 'proposal')!;
    const accepted = acceptProposal(after, p.id, at(9, 11, 33));
    expect(accepted.prompts.find((x) => x.id === p.id)!.status).toBe('accepted');
    const undone = undoLast(accepted, at(9, 11, 34));
    expect(undone.prompts.find((x) => x.id === p.id)!.status).toBe('shown');
    expect(undone.events).toEqual(after.events);
  });
});

describe('learning the student’s pace', () => {
  it('needs two answers before it changes plans, then smooths', () => {
    let l = learnPace(DEFAULT_LEARNING, 'essay', 120, 180);
    expect(paceFor(l, 'essay').source).toBe('none');
    l = learnPace(l, 'essay', 120, 180);
    const p = paceFor(l, 'essay');
    expect(p.source).toBe('kind');
    expect(p.ratio).toBe(1.5);
    expect(applyPace(240, p.ratio)).toBe(360);
  });

  it('ignores tiny differences and clamps silly answers', () => {
    expect(applyPace(120, 1.05)).toBe(120);
    const l = learnPace(learnPace(DEFAULT_LEARNING, 'reading', 60, 600), 'reading', 60, 600);
    expect(paceFor(l, 'reading').ratio).toBe(2.5);
  });
});

describe('planning', () => {
  const now = at(9, 9, 0);

  it('spreads exam prep over several days', () => {
    let s = createInitialState(now, { ...DEFAULT_SETTINGS, onboarded: true });
    const exam = newTask(s, { title: 'Statistics exam prep', kind: 'exam', due: at(16, 9, 0), estimateMin: 360, weight: 5, spaced: true }, now);
    s = { ...s, tasks: [exam] };
    const plan = planTask(s, exam, now)!;
    const days = new Set(plan.changes.filter((c) => c.after).map((c) => new Date(c.after!.start).getDate()));
    expect(days.size).toBeGreaterThanOrEqual(4);
  });

  it('warns early, with options, when a deadline cannot fit', () => {
    let s = createInitialState(now, { ...DEFAULT_SETTINGS, onboarded: true });
    const big = newTask(s, { title: 'Thesis chapter', kind: 'essay', due: at(10, 12, 0), estimateMin: 900, weight: 5 }, now);
    s = { ...s, tasks: [big] };
    expect(forecastTasks(s, now).get(big.id)!.health).toBe('overloaded');
    // First a plan for what fits; once that's settled, the warning with options.
    let ticked = engineTick(s, now);
    const plan = ticked.prompts.find((p): p is ProposalPrompt => p.kind === 'proposal' && p.status === 'shown');
    expect(plan).toBeDefined();
    expect(plan!.outcomes[0].ok).toBe(false);
    ticked = engineTick(acceptProposal(ticked, plan!.id, now), now + 60_000);
    const warning = ticked.prompts.find((p) => p.kind === 'overload');
    expect(warning).toBeDefined();
    expect(warning!.urgency).toBe('high');
    if (warning?.kind === 'overload') expect(warning.options).toContain('email');
  });

  it('respects lunch when suggesting work for free time', () => {
    const s = createSampleState(at(9, 11, 32), DEFAULT_SETTINGS);
    const n = nowInfo(s, at(9, 11, 32));
    expect(n.mode).toBe('free');
    expect(n.title).toContain('until lunch');
    expect(n.minutes ?? 0).toBeLessThan(30);
    expect(nowInfo(s, at(9, 12, 10)).mode).toBe('break');
  });
});

describe('calendar files', () => {
  it('expands weekly classes and skips cancelled dates', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'SUMMARY:Statistics lecture',
      'DTSTART:20261109T133000',
      'DTEND:20261109T150500',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6',
      'EXDATE:20261111T133000',
      'LOCATION:Room 3-104',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const { events } = parseIcs(ics, at(9, 0), at(30, 0));
    expect(events.length).toBe(5);
    expect(events[0].kind).toBe('class');
    expect(events.some((e) => new Date(e.start).getDate() === 11)).toBe(false);
  });

  it('exports planned sessions that read back the same', () => {
    const s = createSampleState(at(9, 11, 32), DEFAULT_SETTINGS);
    const text = exportIcs(s.events, at(9, 11, 32), false);
    const back = parseIcs(text, at(1, 0), at(30, 0)).events;
    const planned = s.events.filter((e) => e.kind === 'study' && (e.status === 'planned' || e.status === 'done') && e.end >= at(2, 11, 32));
    expect(back.length).toBe(planned.length);
    expect(back.map((e) => e.start).sort()).toEqual(planned.map((e) => e.start).sort());
  });
});
