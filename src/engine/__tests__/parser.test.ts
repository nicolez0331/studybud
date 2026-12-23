import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from '../parser';

// Monday 2 November 2026, 08:10
const NOW = new Date(2026, 10, 2, 8, 10).getTime();
const at = (t?: number) => {
  const d = new Date(t ?? 0);
  return { day: d.getDay(), date: d.getDate(), time: `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` };
};

describe('text-to-schedule parser', () => {
  it('reads a task with a weekday deadline and effort', () => {
    const r = parseQuickAdd('Essay draft due Fri, ~3 h', NOW);
    expect(r.kind).toBe('task');
    expect(r.title).toBe('Essay draft');
    expect(r.effortMin).toBe(180);
    expect(at(r.due)).toEqual({ day: 5, date: 6, time: '23:59' });
    expect(r.assumptions).toHaveLength(0);
  });

  it('reads a deadline a number of days or weeks away', () => {
    const r = parseQuickAdd('I have a report due in 3 days', NOW);
    expect(r.title).toBe('Report');
    expect(at(r.due)).toEqual({ day: 4, date: 5, time: '23:59' });
    expect(at(parseQuickAdd('Essay in two weeks, about 4 h', NOW).due).date).toBe(16);
  });

  it('reads a one-off event with a time range', () => {
    const r = parseQuickAdd('Team meeting Wed 15:30-16:30', NOW);
    expect(r.kind).toBe('event');
    expect(r.eventKind).toBe('meeting');
    expect(r.title).toBe('Team meeting');
    expect(at(r.start)).toEqual({ day: 3, date: 4, time: '15:30' });
    expect(at(r.end).time).toBe('16:30');
  });

  it('reads a weekly event', () => {
    const r = parseQuickAdd('Gym every Mon, Wed and Fri 17:30 1h', NOW);
    expect(r.kind).toBe('event');
    expect(r.eventKind).toBe('personal');
    expect(r.title).toBe('Gym');
    expect(r.repeatDays).toEqual([1, 3, 5]);
    expect(at(r.start).time).toBe('17:30');
    expect(at(r.end).time).toBe('18:30');
  });

  it('turns a grade share into a weight and notes what it assumed', () => {
    const r = parseQuickAdd('Lab report due tomorrow 17:00 worth 20%', NOW);
    expect(r.kind).toBe('task');
    expect(r.title).toBe('Lab report');
    expect(r.weight).toBe(4);
    expect(at(r.due)).toEqual({ day: 2, date: 3, time: '17:00' });
    // No effort given: left open, so the planner can use the usual estimate for this kind of work.
    expect(r.effortMin).toBeUndefined();
    expect(r.effortGuessed).toBe(true);
    expect(r.taskKind).toBe('essay');
    expect(r.assumptions.length).toBe(0);
  });

  it('reads month dates and minutes', () => {
    const r = parseQuickAdd('Read chapter 4 by Nov 10 ~90 min', NOW);
    expect(r.kind).toBe('task');
    expect(r.title).toBe('Read chapter 4');
    expect(r.effortMin).toBe(90);
    expect(at(r.due)).toEqual({ day: 2, date: 10, time: '23:59' });
  });

  it('uses next week for "next <weekday>"', () => {
    const r = parseQuickAdd('Slides due next Monday 2h', NOW);
    expect(at(r.due)).toEqual({ day: 1, date: 9, time: '23:59' });
    expect(r.effortMin).toBe(120);
  });
});
