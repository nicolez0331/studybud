// Week forecast: will everything fit? Compares the work left with the real free time before each
// deadline, earliest deadline first (EDF), so the student hears about a crunch days before it hits.

import type { AppState, Task } from '../types';
import { coveredMin, plannedMin } from './planner';
import { capacityByDay, isBusy } from './scheduler';
import { addDays, atMinutes, DAY, dayKey, durMin, fmtDuration, MIN, startOfDay } from './time';

export type Health = 'done' | 'on_track' | 'unplanned' | 'tight' | 'overloaded' | 'overdue';

export interface TaskForecast {
  taskId: string;
  health: Health;
  remainingMin: number;
  plannedMin: number;
  unplannedMin: number;
  /** Free study time left before the deadline (shared with earlier deadlines). */
  freeMin: number;
  shortMin: number;
  label: string;
  detail: string;
}

export const HEALTH_LABEL: Record<Health, string> = {
  done: 'Done',
  on_track: 'On track',
  unplanned: 'Not planned yet',
  tight: 'Tight',
  overloaded: 'Won’t fit',
  overdue: 'Past due',
};

const HORIZON_DAYS = 21;

export function forecastTasks(state: AppState, now: number): Map<string, TaskForecast> {
  const out = new Map<string, TaskForecast>();
  const open = state.tasks.filter((t) => !t.completedAt).sort((a, b) => a.due - b.due);
  const horizon = Math.min(Math.max(now, ...open.map((t) => t.due)), now + HORIZON_DAYS * DAY);
  const capacity = capacityByDay(state.events, now, horizon, state.settings);

  const capacityBefore = (t: number): number => {
    let total = 0;
    for (let day = startOfDay(now); day < t && day < horizon + DAY; day = addDays(day, 1)) {
      const full = capacity.get(dayKey(day)) ?? 0;
      if (startOfDay(t) === day) {
        // Only the part of the deadline day before the deadline counts.
        const windowEnd = atMinutes(day, state.settings.dayEndMin);
        const windowStart = atMinutes(day, state.settings.dayStartMin);
        const share = windowEnd > windowStart ? Math.max(0, Math.min(1, (t - Math.max(now, windowStart)) / (windowEnd - Math.max(now, windowStart)))) : 0;
        total += Math.round(full * share);
      } else total += full;
    }
    return total;
  };

  let demand = 0;
  for (const task of state.tasks) {
    if (task.completedAt) out.set(task.id, entry(task, 'done', 0, 0, 0, 0, 0));
  }
  for (const task of open) {
    const remaining = Math.max(0, task.effortMin - task.doneMin);
    if (task.due <= now) {
      out.set(task.id, entry(task, 'overdue', remaining, 0, remaining, 0, remaining));
      continue;
    }
    const planned = plannedMin(state.events, task, -Infinity);
    const unplanned = Math.max(0, task.effortMin - coveredMin(state.events, task));
    demand += unplanned;
    const free = capacityBefore(task.due - 30 * MIN);
    const slack = free - demand;
    let health: Health;
    if (unplanned < 15) health = 'on_track';
    else if (slack < 0) health = 'overloaded';
    else if (slack < Math.max(60, demand * 0.25)) health = 'tight';
    else health = 'unplanned';
    out.set(task.id, entry(task, health, remaining, planned, unplanned, free, slack < 0 ? Math.min(unplanned, -slack) : 0));
  }
  return out;
}

function entry(task: Task, health: Health, remaining: number, planned: number, unplanned: number, free: number, shortMin: number): TaskForecast {
  let detail: string;
  switch (health) {
    case 'done':
      detail = 'Finished';
      break;
    case 'overdue':
      detail = remaining > 0 ? `${fmtDuration(remaining)} of work was left at the deadline` : 'Deadline passed';
      break;
    case 'on_track':
      detail = remaining > 0 ? `${fmtDuration(remaining)} left, all of it planned` : 'All work done';
      break;
    case 'unplanned':
      detail = `${fmtDuration(unplanned)} still needs a time; there is room for it`;
      break;
    case 'tight':
      detail = `${fmtDuration(unplanned)} still needs a time and free time before the deadline is running low`;
      break;
    case 'overloaded':
      detail = `${fmtDuration(shortMin)} more work than free time before the deadline`;
      break;
  }
  return { taskId: task.id, health, remainingMin: remaining, plannedMin: planned, unplannedMin: unplanned, freeMin: free, shortMin, label: HEALTH_LABEL[health], detail };
}

export interface DayLoad {
  day: number;
  studyMin: number;
  doneMin: number;
  fixedMin: number;
  freeMin: number;
  dueCount: number;
}

/** Study planned, done and free per day (for the week view). */
export function dayLoads(state: AppState, weekStart: number, now: number): DayLoad[] {
  const days: DayLoad[] = [];
  const capacity = capacityByDay(state.events, Math.max(now, weekStart), addDays(weekStart, 7), state.settings);
  for (let i = 0; i < 7; i++) {
    const day = addDays(weekStart, i);
    const next = addDays(day, 1);
    let studyMin = 0;
    let doneMin = 0;
    let fixedMin = 0;
    for (const e of state.events) {
      if (e.start < day || e.start >= next) continue;
      const len = durMin(e.start, e.end);
      if (e.kind === 'study') {
        if (isBusy(e)) studyMin += len;
        if (e.status === 'done') doneMin += len;
        else if (e.status === 'partial') doneMin += Math.round(len * (e.doneFraction ?? 0));
      } else fixedMin += len;
    }
    const dueCount = state.tasks.filter((t) => !t.completedAt && t.due >= day && t.due < next).length;
    days.push({ day, studyMin, doneMin, fixedMin, freeMin: next <= now ? 0 : (capacity.get(dayKey(day)) ?? 0), dueCount });
  }
  return days;
}

export interface WeekSummary {
  onTrack: number;
  atRisk: number;
  overloaded: number;
  unplannedMin: number;
}

export function summarize(f: Map<string, TaskForecast>): WeekSummary {
  let onTrack = 0;
  let atRisk = 0;
  let overloaded = 0;
  let unplannedMin = 0;
  for (const x of f.values()) {
    if (x.health === 'on_track') onTrack++;
    if (x.health === 'tight' || x.health === 'unplanned') atRisk++;
    if (x.health === 'overloaded') overloaded++;
    if (x.health !== 'done' && x.health !== 'overdue') unplannedMin += x.unplannedMin;
  }
  return { onTrack, atRisk, overloaded, unplannedMin };
}
