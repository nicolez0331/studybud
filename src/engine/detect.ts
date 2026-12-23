// Detectors: what changed in the student's week that the assistant should react to?
//   missed        a study session didn't happen (from a check-in)
//   overrun       a session was only partly done, so work is left over
//   new_deadline / deadline_risk   a task has work with no time planned before its deadline
//   conflict      two events overlap
//   freed         an event was canceled, which opens up time (an opportunity)

import type { AppState, CalEvent, FreedSlot } from '../types';
import type { Conflict, Need } from './planner';
import { deficitMin, missingOf } from './planner';
import { priorityScore } from './priority';
import { isBusy } from './scheduler';
import { DAY, HOUR, MIN, overlaps } from './time';

export function findConflicts(state: AppState, now: number, horizonDays = 7): Conflict[] {
  const list = state.events
    .filter((e) => isBusy(e) && e.end > now && e.start < now + horizonDays * DAY)
    .sort((a, b) => a.start - b.start);
  const tasks = new Map(state.tasks.map((t) => [t.id, t]));
  const prio = (e: CalEvent) => {
    const t = e.taskId ? tasks.get(e.taskId) : undefined;
    return t ? priorityScore(t, now) : 0;
  };
  const out: Conflict[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length && list[j].start < list[i].end; j++) {
      const a = list[i];
      const b = list[j];
      if (!overlaps(a.start, a.end, b.start, b.end)) continue;
      const aMovable = a.kind === 'study' && !a.protected;
      const bMovable = b.kind === 'study' && !b.protected;
      let movable: CalEvent | undefined;
      if (aMovable && !bMovable) movable = a;
      else if (bMovable && !aMovable) movable = b;
      else if (aMovable && bMovable) movable = prio(a) <= prio(b) ? a : b;
      const fixed = movable ? (movable === a ? b : a) : undefined;
      out.push({ key: `conflict:${[a.id, b.id].sort().join(':')}:${Math.min(a.start, b.start)}`, a, b, movable, fixed });
    }
  }
  return out;
}

export interface Detection {
  needs: Need[];
  conflicts: Conflict[];
  freed: FreedSlot[];
}

export function detect(state: AppState, now: number): Detection {
  const open = new Map(state.tasks.filter((t) => !t.completedAt && t.due > now).map((t) => [t.id, t]));
  const needs: Need[] = [];
  const missingByTask: Record<string, number> = {};

  for (const b of state.events) {
    if (b.kind !== 'study' || !b.taskId || b.rescheduledTo) continue;
    if (b.status !== 'skipped' && b.status !== 'partial') continue;
    const reason = b.status === 'skipped' ? 'missed' : 'overrun';
    const key = `${reason}:${b.id}:${b.start}`;
    if (state.handled[key]) continue;
    const task = open.get(b.taskId);
    if (!task) continue;
    // Never more than the task still needs (e.g. the student already made up for it with a timer).
    const missing = Math.min(missingOf(b), deficitMin(state.events, task) - (missingByTask[task.id] ?? 0));
    if (missing < 10) continue;
    needs.push({ taskId: task.id, reason, key, originId: b.id, missingMin: missing });
    missingByTask[task.id] = (missingByTask[task.id] ?? 0) + missing;
  }

  for (const task of open.values()) {
    const deficit = deficitMin(state.events, task) - (missingByTask[task.id] ?? 0);
    if (deficit < 15) continue;
    const key = `risk:${task.id}`;
    const h = state.handled[key];
    if (h) {
      const cooldown = task.due - now < DAY ? 2 * HOUR : 12 * HOUR;
      const worse = deficit > (h.value ?? 0) + 15;
      if (now - h.at < cooldown && !worse) continue;
    }
    needs.push({
      taskId: task.id,
      reason: now - task.createdAt < 15 * MIN ? 'new_deadline' : 'deadline_risk',
      key,
      missingMin: deficit,
    });
  }

  const conflicts = findConflicts(state, now).filter((c) => !state.handled[c.key]);
  const freed = state.freed.filter((f) => !state.handled[`freed:${f.eventId}`] && f.end > now && now - f.at < DAY);
  return { needs, conflicts, freed };
}
