// Optional sample data ("Explore with sample data" on the welcome screen): a realistic student
// week around today, with some history so Insights and the learned pace have something to show.

import type { AppState, CalEvent, EventKind, Learning, Settings, Task } from '../types';
import { applyChanges, newTask } from './actions';
import { uid } from './ids';
import { learnPace } from './pace';
import { planTask, relabelBlocks } from './planner';
import { createInitialState, DEFAULT_LEARNING } from './state';
import { addDays, atMinutes, fromInputTime, startOfDay, startOfWeek } from './time';

function sampleLearning(): Learning {
  let l: Learning = { ...DEFAULT_LEARNING, pace: {}, outcomes: {}, insightsAnswered: [] };
  const history: [Task['kind'], number, number][] = [
    ['assignment', 180, 210],
    ['assignment', 120, 150],
    ['assignment', 150, 165],
    ['essay', 180, 260],
    ['essay', 240, 330],
    ['reading', 60, 50],
    ['reading', 60, 55],
  ];
  for (const [kind, est, actual] of history) l = learnPace(l, kind, est, actual);
  l.outcomes = {
    '1:morning': { done: 3, partial: 0, skipped: 0 },
    '2:morning': { done: 2, partial: 1, skipped: 0 },
    '3:morning': { done: 2, partial: 0, skipped: 1 },
    '4:morning': { done: 2, partial: 0, skipped: 0 },
    '1:afternoon': { done: 2, partial: 1, skipped: 0 },
    '3:afternoon': { done: 2, partial: 0, skipped: 1 },
    '4:afternoon': { done: 1, partial: 1, skipped: 1 },
    '1:evening': { done: 2, partial: 1, skipped: 0 },
    '2:evening': { done: 1, partial: 0, skipped: 1 },
    '5:evening': { done: 0, partial: 1, skipped: 3 },
    '0:afternoon': { done: 1, partial: 0, skipped: 1 },
    '2:late': { done: 0, partial: 1, skipped: 1 },
  };
  return l;
}

export function createSampleState(now: number, base: Settings): AppState {
  const settings: Settings = { ...base, onboarded: true, sample: true };
  let s = createInitialState(now, settings);
  s = { ...s, learning: sampleLearning() };
  const monday = startOfWeek(now);
  const today = startOfDay(now);
  const at = (day: number, hhmm: string) => atMinutes(day, fromInputTime(hhmm));
  const events: CalEvent[] = [];

  const weekly = (title: string, kind: EventKind, days: number[], from: string, to: string, location?: string) => {
    const seriesId = uid('ser');
    const repeatDays = days.map((d) => (d + 1) % 7);
    for (let week = -1; week < 15; week++) {
      for (const d of days) {
        const day = addDays(monday, week * 7 + d);
        events.push({ id: uid('ev'), seriesId, repeatDays, title, kind, start: at(day, from), end: at(day, to), location, source: 'user' });
      }
    }
  };
  weekly('Ergonomics', 'class', [0], '09:50', '11:25', 'Room 6B');
  weekly('Statistics', 'class', [0, 2], '13:30', '15:05', 'Room 3-104');
  weekly('Operations Research', 'class', [1, 3], '08:00', '09:35', 'Room 2-201');
  weekly('Academic Writing', 'class', [2], '09:50', '11:25', 'Room 1-110');
  weekly('Gym', 'personal', [0, 2, 4], '17:30', '18:30');
  events.push({ id: uid('ev'), title: 'Team project meeting', kind: 'meeting', start: at(addDays(monday, 3), '19:30'), end: at(addDays(monday, 3), '20:30'), location: 'Library 3F', source: 'user' });
  const examDay = addDays(monday, 10);
  events.push({ id: uid('ev'), title: 'Operations Research midterm', kind: 'exam', start: at(examDay, '13:00'), end: at(examDay, '15:00'), location: 'Hall A', source: 'user' });
  s = { ...s, events };

  const created = now - 2 * 86_400_000;
  const ps3 = { ...newTask(s, { title: 'Stats PS3', course: 'Statistics', kind: 'assignment', due: at(addDays(today, 3), '23:59'), estimateMin: 180, weight: 4 }, created), doneMin: 60 };
  const essay = newTask(s, { title: 'Ergonomics essay', course: 'Ergonomics', kind: 'essay', due: at(addDays(today, 6), '23:59'), estimateMin: 240, weight: 5 }, created);
  const reading = newTask(s, { title: 'Read chapter 4', course: 'Academic Writing', kind: 'reading', due: at(addDays(today, 2), '23:59'), estimateMin: 60, weight: 2 }, created);
  const exam = newTask(s, { title: 'Operations Research midterm prep', course: 'Operations Research', kind: 'exam', due: at(examDay, '13:00'), estimateMin: 300, weight: 5, spaced: true }, created);
  const memo = { ...newTask(s, { title: 'Policy memo', course: 'Academic Writing', kind: 'essay', due: at(addDays(today, -2), '23:59'), estimateMin: 180, weight: 3 }, now - 9 * 86_400_000), completedAt: now - 3 * 86_400_000, actualMin: 260 };
  memo.doneMin = memo.effortMin;
  s = { ...s, tasks: [ps3, essay, reading, exam, memo] };

  // Yesterday: one session done, one that didn't happen (the assistant will offer a fix).
  const y = addDays(today, -1);
  s = {
    ...s,
    events: [
      ...s.events,
      { id: uid('blk'), title: 'Stats PS3: Part 1 of 3', kind: 'study', start: at(y, '15:30'), end: at(y, '16:30'), taskId: ps3.id, status: 'done', source: 'ai' },
      { id: uid('blk'), title: 'Read chapter 4', kind: 'study', start: at(y, '20:00'), end: at(y, '21:00'), taskId: reading.id, status: 'skipped', source: 'ai' },
    ],
  };
  for (const t of [ps3, essay, exam]) {
    const plan = planTask(s, t, now);
    if (plan) s = applyChanges(s, plan.changes, now);
  }
  s = { ...s, events: relabelBlocks([...s.events].sort((a, b) => a.start - b.start), s.tasks, now) };
  return s;
}
