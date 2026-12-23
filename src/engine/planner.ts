// Planning: the first plan for a task, Plan Recovery when the week breaks, and the plans behind
// chat commands ("I'm sick today", "busy tonight", "I have an hour free").
// Plan Recovery tries the smallest fix first:
//   1. put the missing work into free time before the deadline,
//   2. if that is not enough, move lower-priority study blocks (due later) out of the way,
//   3. otherwise say honestly how much time is missing.
// Classes, meetings, exams and personal events are never moved; neither are pinned study blocks.

import type { AppState, BreakdownInfo, CalEvent, Change, FreedSlot, Interval, Outcome, Settings, Task, TriggerType, Urgency } from '../types';
import { uid } from './ids';
import { priorityScore, sortByPriority } from './priority';
import { capacityByDay, freeSlots, isBusy, placeSessions, sessionsPerDay } from './scheduler';
import {
  addDays,
  atMinutes,
  ceilTo,
  DAY,
  dayKey,
  durMin,
  fmtDayTime,
  fmtDue,
  fmtDuration,
  fmtTime,
  fmtWeekday,
  HOUR,
  MIN,
  overlaps,
  startOfDay,
  WEEKDAYS,
  WEEKDAYS_LONG,
} from './time';

export const LEAD_MIN = 15;

/** Earliest time the assistant may plan something: a little after now, on a quarter hour. */
export function planFrom(now: number): number {
  return ceilTo(now + LEAD_MIN * MIN, 15);
}

export function blocksOf(events: CalEvent[], taskId: string): CalEvent[] {
  return events.filter((e) => e.kind === 'study' && e.taskId === taskId);
}

/** Work that is done, or still planned before the deadline (unconfirmed past blocks count as planned). */
export function coveredMin(events: CalEvent[], task: Task): number {
  return (
    task.doneMin +
    blocksOf(events, task.id)
      .filter((b) => isBusy(b) && b.end <= task.due)
      .reduce((sum, b) => sum + durMin(b.start, b.end), 0)
  );
}

export function plannedMin(events: CalEvent[], task: Task, after: number): number {
  return blocksOf(events, task.id)
    .filter((b) => isBusy(b) && b.end <= task.due && b.end > after)
    .reduce((sum, b) => sum + durMin(b.start, b.end), 0);
}

export function deficitMin(events: CalEvent[], task: Task): number {
  return Math.max(0, task.effortMin - coveredMin(events, task));
}

/** How much of a skipped or partly done block still has to happen. */
export function missingOf(block: CalEvent): number {
  const len = durMin(block.start, block.end);
  if (block.status === 'partial') return Math.round(((1 - (block.doneFraction ?? 0)) * len) / 5) * 5;
  return len;
}

/** Name a block after the task step it mostly covers ("Stats PS3: Part 2 of 3"). */
export function blockTitle(task: Task, offsetMin: number, lengthMin: number): string {
  if (task.steps.length <= 1) return task.title;
  let acc = 0;
  let best = task.steps[task.steps.length - 1];
  let bestOverlap = -1;
  for (const step of task.steps) {
    const s = acc;
    const e = acc + step.minutes;
    const ov = Math.min(e, offsetMin + lengthMin) - Math.max(s, offsetMin);
    if (ov > bestOverlap) {
      bestOverlap = ov;
      best = step;
    }
    acc = e;
  }
  return `${task.title}: ${best.title}`;
}

/** Keep study block names in step order after blocks were moved around. */
export function relabelBlocks(events: CalEvent[], tasks: Task[], now: number): CalEvent[] {
  const byTask = new Map(tasks.map((t) => [t.id, t]));
  const offsets = new Map<string, number>();
  const sorted = [...events].sort((a, b) => a.start - b.start);
  const renamed = new Map<string, string>();
  for (const e of sorted) {
    if (e.kind !== 'study' || !e.taskId || !isBusy(e)) continue;
    const task = byTask.get(e.taskId);
    if (!task) continue;
    const offset = offsets.get(task.id) ?? task.doneMin;
    const len = durMin(e.start, e.end);
    if (e.end > now) renamed.set(e.id, blockTitle(task, offset, len));
    offsets.set(task.id, offset + len);
  }
  return events.map((e) => (renamed.has(e.id) && renamed.get(e.id) !== e.title ? { ...e, title: renamed.get(e.id)! } : e));
}

function deadlineName(due: number, now: number): string {
  const days = (due - now) / DAY;
  if (days < 1 && new Date(due).getDate() === new Date(now).getDate()) return 'tonight’s deadline';
  if (days < 7) return `${WEEKDAYS_LONG[new Date(due).getDay()]}’s deadline`;
  return `the deadline (${fmtDue(due, now)})`;
}

export interface PlanResult {
  title: string;
  changes: Change[];
  outcomes: Outcome[];
  why: string;
  triggers: TriggerType[];
  keys: string[];
  urgency: Urgency;
  removeIds?: string[];
  addEvent?: { title: string; start: number; end: number };
  breakdown?: BreakdownInfo;
}

const sum = (xs: Interval[]) => xs.reduce((s, x) => s + durMin(x.start, x.end), 0);

/** Personal events in the window that stay where they are (shown so the student can trust the plan). */
function keptChanges(events: CalEvent[], from: number, to: number): Change[] {
  const groups = new Map<string, number[]>();
  for (const e of events) {
    if (e.kind !== 'personal' || e.start < from || e.start >= to) continue;
    const days = groups.get(e.title) ?? [];
    const d = new Date(e.start).getDay();
    if (!days.includes(d)) days.push(d);
    groups.set(e.title, days);
  }
  return [...groups.entries()].slice(0, 2).map(([title, days]) => ({
    id: uid('chg'),
    type: 'keep' as const,
    title: `${title} on ${joinList(days.slice(0, 3).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => WEEKDAYS[d]))}`,
    note: 'Stays as it is',
  }));
}

function joinList(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

const DEFAULT_WHY = 'This keeps your deadlines safe with as few changes as possible.';
const FORCED_WHY = 'Each session goes to the earliest free time before its deadline. Nothing else in your calendar changes.';

function addChanges(task: Task, placed: Interval[], startOffset: number): Change[] {
  let offset = startOffset;
  return placed.map((p) => {
    const len = durMin(p.start, p.end);
    const c: Change = { id: uid('chg'), type: 'add', title: blockTitle(task, offset, len), taskId: task.id, after: p };
    offset += len;
    return c;
  });
}

// ───────────────────────────── First plan for one task ─────────────────────────────

export function planTask(state: AppState, task: Task, now: number, settings: Settings = state.settings): PlanResult | null {
  const need = deficitMin(state.events, task);
  if (need <= 0) return null;
  if (task.kind === 'exam' && task.spaced) {
    const spaced = planSpaced(state, task, now);
    if (spaced) return spaced;
  }
  if (task.steps.length > 1 || need > settings.sessionMaxMin) {
    const spread = planBreakdown(state, task, now, settings);
    if (spread?.changes.length) return spread;
  }
  const urgent = task.due - now < 36 * HOUR;
  const placed = placeSessions({
    events: state.events,
    from: planFrom(now),
    to: task.due - 30 * MIN,
    minutes: need,
    settings,
    learning: state.learning,
    kind: task.kind,
    maxPerDay: urgent ? 4 : 2,
    existingPerDay: sessionsPerDay(state.events, task.id),
  });
  const short = need - sum(placed);
  const peakNote = settings.peak !== 'any' && placed.length ? ` Harder work goes into your ${settings.peak}s when they’re free.` : '';
  return {
    title: placed.length ? `Plan for ${task.title}` : `${task.title} has no free time left`,
    changes: addChanges(task, placed, coveredMin(state.events, task)),
    outcomes: [
      {
        taskId: task.id,
        ok: short <= 0,
        text: short <= 0 ? `Fits before ${fmtDue(task.due, now)}` : `Still ${fmtDuration(short)} short before ${fmtDue(task.due, now)}`,
      },
    ],
    why: placed.length
      ? `${fmtDuration(need)} of work, split into ${placed.length} session${placed.length === 1 ? '' : 's'} in your earliest free time.${peakNote}`
      : `There is no free study time left before ${fmtDue(task.due, now)}.`,
    triggers: ['plan_request'],
    keys: [`risk:${task.id}`],
    urgency: urgent ? 'high' : 'medium',
  };
}

// ───────────────────────────── Task breakdown ─────────────────────────────

const dayFromKey = (k: string) => startOfDay(new Date(`${k}T12:00:00`).getTime());

/** Task breakdown: the task's steps, in order, spread over the days before the deadline so nothing
 *  piles up on one day (no cramming), finished a day early when there is room for it. */
export function planBreakdown(state: AppState, task: Task, now: number, settings: Settings = state.settings): PlanResult | null {
  const need = deficitMin(state.events, task);
  if (need < 15) return null;
  const from = planFrom(now);
  const latest = task.due - 30 * MIN;
  if (latest - from < settings.sessionMinMin * MIN) return null;

  // What is left of each step after the work that is done or already planned.
  const covered = coveredMin(state.events, task);
  const pieces: { title: string; minutes: number }[] = [];
  let acc = 0;
  for (const step of task.steps) {
    const s0 = acc;
    const s1 = acc + step.minutes;
    acc = s1;
    const left = Math.round(s1 - Math.max(s0, covered));
    if (left < 5) continue;
    // A step longer than one session becomes several sessions.
    const n = Math.ceil(left / settings.sessionMaxMin);
    const base = Math.round(left / n / 5) * 5;
    for (let i = 0; i < n; i++) pieces.push({ title: step.title, minutes: i === n - 1 ? left - base * (n - 1) : base });
  }
  const extraNeed = need - pieces.reduce((m, p) => m + p.minutes, 0);
  if (extraNeed >= 15) pieces.push({ title: task.steps[task.steps.length - 1]?.title ?? task.title, minutes: extraNeed });
  // What's left of a half-done step is too short for a session of its own: it joins its neighbour.
  for (let i = 0; i < pieces.length && pieces.length > 1; i++) {
    if (pieces[i].minutes >= settings.sessionMinMin) continue;
    const j = i + 1 < pieces.length ? i + 1 : i - 1;
    pieces[j] = { ...pieces[j], minutes: pieces[j].minutes + pieces[i].minutes };
    pieces.splice(i, 1);
    i--;
  }
  for (let i = 0; i < pieces.length; i++) {
    if (pieces[i].minutes <= settings.sessionMaxMin) continue;
    const half = Math.round(pieces[i].minutes / 2 / 5) * 5;
    pieces.splice(i, 1, { ...pieces[i], minutes: half }, { ...pieces[i], minutes: pieces[i].minutes - half });
  }
  if (!pieces.length) return null;

  // Days that still have free study time before the deadline.
  const cap = capacityByDay(state.events, from, latest, settings);
  const days = [...cap.entries()]
    .filter(([, m]) => m >= Math.min(settings.sessionMinMin, 30))
    .map(([k]) => dayFromKey(k))
    .sort((a, b) => a - b);
  if (days.length < 2) return null;
  // Finish a day early when there are enough days (a buffer for surprises).
  const dueDay = startOfDay(task.due);
  const early = days.filter((d) => d < dueDay);
  const target = days.length >= 3 && early.length >= 2 ? early : days;

  const placed: Interval[] = [];
  const perDay: Record<string, number> = sessionsPerDay(state.events, task.id);
  const maxPerDay = pieces.length > target.length ? 2 : 1;
  const urgent = task.due - now < 36 * HOUR;
  let prevEnd = from;
  let missing = 0;
  const placeOn = (day: number, minutes: number, contiguous: boolean, limit: number): Interval[] => {
    const start = Math.max(from, day, prevEnd);
    const end = Math.min(addDays(day, 1), latest);
    if (end - start < Math.min(minutes, settings.sessionMinMin) * MIN) return [];
    if ((perDay[dayKey(day)] ?? 0) >= limit) return [];
    return placeSessions({
      events: state.events,
      from: start,
      to: end,
      minutes,
      settings,
      learning: state.learning,
      kind: task.kind,
      extraBusy: placed,
      contiguous,
      maxPerDay: limit,
      existingPerDay: perDay,
    });
  };
  const keep = (got: Interval[]) => {
    for (const g of got) {
      placed.push(g);
      perDay[dayKey(g.start)] = (perDay[dayKey(g.start)] ?? 0) + 1;
      prevEnd = Math.max(prevEnd, g.end);
    }
  };

  pieces.forEach((piece, i) => {
    const home = Math.floor((i * target.length) / pieces.length);
    // Its own day first, then later days (the deadline day last), never before the previous step.
    const order = [...target.slice(home), ...days.filter((d) => !target.includes(d) && d >= target[home])];
    for (const limit of [maxPerDay, urgent ? 4 : 2]) {
      for (const day of order) {
        const got = placeOn(day, piece.minutes, true, limit);
        if (got.length === 1 && durMin(got[0].start, got[0].end) === piece.minutes) {
          keep(got);
          return;
        }
      }
    }
    missing += piece.minutes;
  });

  // Whatever didn't fit as whole steps goes into the earliest free time left, in smaller sessions.
  if (missing >= 15) {
    const rest = placeSessions({
      events: state.events,
      from: Math.max(from, prevEnd),
      to: latest,
      minutes: missing,
      settings,
      learning: state.learning,
      kind: task.kind,
      extraBusy: placed,
      maxPerDay: urgent ? 4 : 2,
      existingPerDay: perDay,
    });
    keep(rest);
    missing -= sum(rest);
  }
  if (!placed.length) return null;
  placed.sort((a, b) => a.start - b.start);

  const used = [...new Set(placed.map((p) => startOfDay(p.start)))];
  const lastDay = used[used.length - 1];
  const short = Math.max(0, missing);
  const steps = new Set(pieces.map((p) => p.title)).size;
  const perDayAvg = Math.round(sum(placed) / used.length / 5) * 5;
  const daysEarly = Math.round((dueDay - lastDay) / DAY);
  const finish =
    lastDay < dueDay
      ? ` Done by ${WEEKDAYS_LONG[new Date(lastDay).getDay()]}, ${daysEarly === 1 ? 'a day' : `${daysEarly} days`} before the deadline, so nothing piles up the night before.`
      : ' Nothing piles up on one day.';
  const peakNote = settings.peak !== 'any' ? ` Harder steps go into your ${settings.peak}s when they’re free.` : '';
  return {
    title: `Task breakdown: ${task.title}`,
    changes: addChanges(task, placed, covered),
    outcomes: [
      {
        taskId: task.id,
        ok: short <= 0,
        text: short <= 0 ? `Fits before ${fmtDue(task.due, now)}` : `Still ${fmtDuration(short)} short before ${fmtDue(task.due, now)}`,
      },
    ],
    why: `${steps} step${steps === 1 ? '' : 's'} over ${used.length} day${used.length === 1 ? '' : 's'}, about ${fmtDuration(perDayAvg)} a day.${finish}${peakNote}`,
    triggers: ['plan_request'],
    keys: [`risk:${task.id}`],
    urgency: urgent ? 'high' : 'medium',
    breakdown: { taskId: task.id, days: used.length, finishDay: lastDay < dueDay ? lastDay : undefined, aiSteps: task.stepsBy === 'ai' },
  };
}

/** Exams: short reviews on separate days (spaced practice) instead of one long session the night before. */
export function planSpaced(state: AppState, task: Task, now: number): PlanResult | null {
  const need = deficitMin(state.events, task);
  const from = planFrom(now);
  const lastDay = startOfDay(task.due - 1);
  const days: number[] = [];
  for (let d = startOfDay(from); d <= lastDay; d = addDays(d, 1)) if (atMinutes(d, state.settings.dayEndMin) > from) days.push(d);
  if (days.length < 3 || need < 90) return null;

  const count = Math.min(days.length, Math.max(3, Math.min(6, Math.ceil(need / 75))));
  // Days before the exam, getting further apart: 1, 2, 4, 7, 11, 16 …
  const gaps = [1, 2, 4, 7, 11, 16];
  const examDay = startOfDay(task.due);
  const chosen: number[] = [];
  for (const g of gaps) {
    const d = addDays(examDay, -g);
    if (d >= days[0] && chosen.length < count) chosen.push(d);
  }
  for (const d of [...days].reverse()) if (chosen.length < count && !chosen.includes(d)) chosen.push(d);
  chosen.sort((a, b) => a - b);

  const share = Math.max(state.settings.sessionMinMin, Math.round(need / chosen.length / 5) * 5);
  const placed: Interval[] = [];
  const used = new Set<number>();
  for (const day of chosen) {
    for (const d of [day, addDays(day, -1)]) {
      if (used.has(d) || d < startOfDay(from)) continue;
      const got = placeSessions({
        events: state.events,
        from: Math.max(from, d),
        to: Math.min(addDays(d, 1), task.due - 30 * MIN),
        minutes: Math.min(share, need - sum(placed)),
        settings: state.settings,
        learning: state.learning,
        kind: task.kind,
        extraBusy: placed,
        contiguous: true,
        maxPerDay: 1,
      });
      if (got.length) {
        placed.push(...got);
        used.add(d);
        break;
      }
    }
    if (sum(placed) >= need) break;
  }
  const leftover = need - sum(placed);
  if (leftover >= 15) {
    placed.push(
      ...placeSessions({
        events: state.events,
        from,
        to: task.due - 30 * MIN,
        minutes: leftover,
        settings: state.settings,
        learning: state.learning,
        kind: task.kind,
        extraBusy: placed,
        maxPerDay: 2,
      }),
    );
  }
  if (!placed.length) return null;
  placed.sort((a, b) => a.start - b.start);
  const short = need - sum(placed);
  const nDays = new Set(placed.map((p) => startOfDay(p.start))).size;
  return {
    title: `Review plan for ${task.title}`,
    changes: addChanges(task, placed, coveredMin(state.events, task)),
    outcomes: [{ taskId: task.id, ok: short <= 0, text: short <= 0 ? `${fmtDuration(need)} of review over ${nDays} days` : `Still ${fmtDuration(short)} short` }],
    why: `Spread over ${nDays} days instead of one long session the night before: short reviews on separate days stick better (spaced practice).`,
    triggers: ['plan_request'],
    keys: [`risk:${task.id}`],
    urgency: task.due - now < 36 * HOUR ? 'high' : 'medium',
  };
}

// ───────────────────────────── Plan Recovery ─────────────────────────────

export interface Need {
  taskId: string;
  reason: TriggerType;
  key: string;
  /** Skipped or partly done block that has to be rescheduled. */
  originId?: string;
  missingMin: number;
}

export interface Conflict {
  key: string;
  a: CalEvent;
  b: CalEvent;
  /** The study block that can move, and the fixed event it overlaps. */
  movable?: CalEvent;
  fixed?: CalEvent;
}

const TRIGGER_ORDER: TriggerType[] = ['missed', 'overrun', 'conflict', 'new_deadline', 'deadline_risk', 'freed_time', 'chat', 'plan_request'];

export interface RecoveryOptions {
  /** Extra time that must stay free (a busy evening, a sick day). */
  extraBusy?: Interval[];
  settings?: Settings;
  /** Blocks that must move even though nothing is wrong with them (sick day, busy time). */
  forced?: { block: CalEvent; reason: string }[];
  /** Used in the title of forced plans. */
  situation?: string;
}

export function planRecovery(state: AppState, now: number, needs: Need[], conflicts: Conflict[], opts: RecoveryOptions = {}): PlanResult | null {
  const settings = opts.settings ?? state.settings;
  const { learning } = state;
  const tasksById = new Map(state.tasks.map((t) => [t.id, t]));
  const work: CalEvent[] = state.events.map((e) => ({ ...e }));
  const workById = new Map(work.map((e) => [e.id, e]));
  const from = planFrom(now);
  const extraBusy = opts.extraBusy ?? [];

  interface Origin {
    block: CalEvent;
    before: Interval;
    minutes: number;
    reason: TriggerType;
    fixed?: CalEvent;
    why?: string;
  }
  interface Item {
    task: Task;
    origins: Origin[];
    reasons: Set<TriggerType>;
  }
  const items = new Map<string, Item>();
  const itemFor = (task: Task): Item => {
    let it = items.get(task.id);
    if (!it) {
      it = { task, origins: [], reasons: new Set() };
      items.set(task.id, it);
    }
    return it;
  };
  const triggers = new Set<TriggerType>();
  const keys: string[] = [];

  for (const n of needs) {
    const task = tasksById.get(n.taskId);
    if (!task) continue;
    const it = itemFor(task);
    it.reasons.add(n.reason);
    triggers.add(n.reason);
    keys.push(n.key);
    const b = n.originId ? workById.get(n.originId) : undefined;
    if (b) it.origins.push({ block: b, before: { start: b.start, end: b.end }, minutes: n.missingMin, reason: n.reason });
  }
  for (const c of conflicts) {
    if (!c.movable || !c.fixed || !c.movable.taskId) continue;
    const task = tasksById.get(c.movable.taskId);
    const b = workById.get(c.movable.id);
    if (!task || !b) continue;
    const it = itemFor(task);
    it.reasons.add('conflict');
    triggers.add('conflict');
    keys.push(c.key);
    it.origins.push({ block: b, before: { start: b.start, end: b.end }, minutes: durMin(b.start, b.end), reason: 'conflict', fixed: c.fixed });
  }
  for (const f of opts.forced ?? []) {
    const task = f.block.taskId ? tasksById.get(f.block.taskId) : undefined;
    const b = workById.get(f.block.id);
    if (!task || !b) continue;
    const it = itemFor(task);
    it.reasons.add('chat');
    triggers.add('chat');
    it.origins.push({ block: b, before: { start: b.start, end: b.end }, minutes: durMin(b.start, b.end), reason: 'chat', why: f.reason });
  }
  if (!items.size) return null;

  const changes: Change[] = [];
  const outcomes: Outcome[] = [];
  const bumpReasons: string[] = [];
  const slotReasons: string[] = [];
  const shortReasons: string[] = [];
  const removeIds: string[] = [];
  const moved = new Set<string>();
  const relocating = new Set<string>();
  for (const it of items.values()) for (const o of it.origins) relocating.add(o.block.id);

  // Move a lower-priority block (due later) past this task's deadline to make room.
  const bump = (task: Task, needMin: number): number => {
    let freed = 0;
    const candidates = work
      .filter((e) => e.kind === 'study' && isBusy(e) && !e.protected && e.taskId && e.taskId !== task.id)
      .filter((e) => e.start >= from && e.start < task.due && !moved.has(e.id) && !relocating.has(e.id))
      .map((e) => ({ e, t: tasksById.get(e.taskId!)! }))
      .filter((x) => x.t && !x.t.completedAt && x.t.due > task.due)
      .sort((a, b) => priorityScore(a.t, now) - priorityScore(b.t, now) || a.e.start - b.e.start);
    for (const { e, t } of candidates) {
      if (freed >= needMin) break;
      const len = durMin(e.start, e.end);
      const spot = placeSessions({
        events: work,
        from: Math.max(task.due, from),
        to: t.due - 30 * MIN,
        minutes: len,
        settings,
        learning,
        kind: t.kind,
        exclude: new Set([e.id]),
        extraBusy,
        contiguous: true,
        existingPerDay: sessionsPerDay(work, t.id, new Set([e.id])),
      });
      if (spot.length !== 1 || durMin(spot[0].start, spot[0].end) !== len) continue;
      changes.push({ id: uid('chg'), type: 'move', eventId: e.id, title: e.title, taskId: t.id, before: { start: e.start, end: e.end }, after: spot[0], note: 'makes room' });
      e.start = spot[0].start;
      e.end = spot[0].end;
      moved.add(e.id);
      freed += len;
      bumpReasons.push(`${task.title} is due first${task.weight > t.weight ? ' and matters more' : ''}; ${t.title} isn’t due until ${fmtDue(t.due, now)}.`);
    }
    return freed;
  };

  const place = (task: Task, minutes: number, contiguous: boolean, exclude: Set<string>): Interval[] => {
    const urgent = task.due - now < 36 * HOUR;
    const opts2 = {
      events: work,
      from,
      to: task.due - 30 * MIN,
      minutes,
      settings,
      learning,
      kind: task.kind,
      exclude,
      extraBusy,
      contiguous,
      maxPerDay: urgent ? 4 : 2,
      existingPerDay: sessionsPerDay(work, task.id, exclude),
    };
    let placed = placeSessions(opts2);
    if (sum(placed) < minutes && bump(task, minutes - sum(placed)) > 0) placed = placeSessions({ ...opts2, events: work });
    return placed;
  };

  const ordered = [...items.values()].sort((a, b) => priorityScore(b.task, now) - priorityScore(a.task, now));
  for (const it of ordered) {
    const { task } = it;
    let short = 0;

    for (const o of it.origins) {
      const exclude = new Set([o.block.id]);
      const placed = place(task, o.minutes, true, exclude);
      if (!placed.length) {
        short += o.minutes;
        if (o.reason === 'chat') {
          changes.push({ id: uid('chg'), type: 'remove', eventId: o.block.id, title: o.block.title, taskId: task.id, before: o.before, note: 'no free time before the deadline' });
          removeIds.push(o.block.id);
          const w = workById.get(o.block.id);
          if (w) w.status = 'skipped';
        }
        continue;
      }
      const first = placed[0];
      const note =
        o.reason === 'conflict' && o.fixed
          ? `overlapped ${o.fixed.title}`
          : o.reason === 'chat'
            ? o.why
            : o.minutes < durMin(o.before.start, o.before.end)
              ? `${o.minutes} min left`
              : undefined;
      changes.push({ id: uid('chg'), type: 'move', eventId: o.block.id, title: o.block.title, taskId: task.id, before: o.before, after: first, note });
      // In the working copy the session now lives at its new time.
      if (o.block.status === 'skipped' || o.block.status === 'partial') {
        work.push({ ...o.block, id: uid('tmp'), start: first.start, end: first.end, status: 'planned' });
      } else {
        o.block.start = first.start;
        o.block.end = first.end;
      }
      moved.add(o.block.id);
      for (const p of placed.slice(1)) {
        changes.push({ id: uid('chg'), type: 'add', title: `${o.block.title} (cont.)`, taskId: task.id, after: p });
        work.push({ id: uid('tmp'), title: o.block.title, kind: 'study', start: p.start, end: p.end, taskId: task.id, status: 'planned' });
      }
      short += Math.max(0, o.minutes - sum(placed));
      if (o.reason === 'conflict' && o.fixed) slotReasons.push(`${o.fixed.title} now overlaps that session, so it moves to ${fmtDayTime(first.start)}.`);
      else if (o.reason !== 'chat') slotReasons.push(`${fmtDayTime(first.start)} is your next free ${durMin(first.start, first.end)}-min slot before ${deadlineName(task.due, now)}.`);
    }

    // Work that still has no time (new deadline, more effort than planned, …)
    const extra = deficitMin(work, task) - short;
    if (extra >= 15 && !it.reasons.has('chat')) {
      const placed = place(task, extra, false, new Set());
      let offset = coveredMin(work, task);
      for (const p of placed) {
        const len = durMin(p.start, p.end);
        const title = blockTitle(task, offset, len);
        offset += len;
        changes.push({ id: uid('chg'), type: 'add', title, taskId: task.id, after: p });
        work.push({ id: uid('tmp'), title, kind: 'study', start: p.start, end: p.end, taskId: task.id, status: 'planned' });
      }
      if (placed.length) slotReasons.push(`${task.title} needs ${fmtDuration(extra)} more before ${fmtDue(task.due, now)}; these are the earliest free slots.`);
      short += Math.max(0, extra - sum(placed));
    }

    if (short > 0) shortReasons.push(`There isn’t enough free time before ${fmtDue(task.due, now)}: ${fmtDuration(short)} is still missing.`);
    const isNew = it.reasons.has('new_deadline') && it.reasons.size === 1;
    outcomes.push({
      taskId: task.id,
      ok: short <= 0,
      text:
        short <= 0
          ? isNew
            ? `${task.title} fits before ${fmtDue(task.due, now)}`
            : `${task.title} (due ${fmtDue(task.due, now)}) is back on track`
          : `${task.title} is still ${fmtDuration(short)} short`,
    });
  }

  const actionable = changes.filter((c) => c.type !== 'keep').length;
  if (actionable) changes.push(...keptChanges(state.events, from, Math.max(...ordered.map((it) => it.task.due))));

  const situations = needs.length + conflicts.filter((c) => c.movable && c.fixed).length;
  const primary = TRIGGER_ORDER.find((t) => triggers.has(t)) ?? 'deadline_risk';
  const firstItem = ordered[0];
  const firstOrigin = ordered.flatMap((it) => it.origins)[0];
  let title: string;
  if (opts.situation) title = opts.situation;
  else if (situations > 1) title = `Your week changed in ${situations} ways. Here’s one updated plan.`;
  else if (primary === 'missed' && firstOrigin)
    title = `${WEEKDAYS_LONG[new Date(firstOrigin.before.start).getDay()]}’s ${fmtTime(firstOrigin.before.start)} session didn’t happen. Here’s a new plan.`;
  else if (primary === 'overrun' && firstOrigin) title = `${firstOrigin.block.title} needs more time. Here’s a new plan.`;
  else if (primary === 'conflict' && firstOrigin?.fixed) title = `${firstOrigin.fixed.title} overlaps a study session. Here’s a fix.`;
  else if (primary === 'new_deadline') title = `New deadline: ${firstItem.task.title}, ${fmtDue(firstItem.task.due, now)}. Here’s a plan.`;
  else title = `${firstItem.task.title} has work with no time planned. Here’s a fix.`;

  const urgent = ordered.some((it) => it.task.due - now < 24 * HOUR);
  const why = [...bumpReasons, ...slotReasons, ...shortReasons].slice(0, 2).join(' ');
  return {
    title,
    changes,
    outcomes,
    why: why || DEFAULT_WHY,
    triggers: TRIGGER_ORDER.filter((t) => triggers.has(t)),
    keys,
    urgency: urgent ? 'high' : 'medium',
    removeIds: removeIds.length ? removeIds : undefined,
  };
}

// ───────────────────────────── Time that opens up ─────────────────────────────

/** Best use of a free window: unplanned work first, otherwise pull a later session forward. */
export function planWindow(state: AppState, now: number, window: Interval, label: string, trigger: TriggerType): PlanResult | null {
  const { settings } = state;
  const slot = freeSlots(state.events, Math.max(planFrom(now) - LEAD_MIN * MIN, window.start), window.end, settings).find((s) =>
    overlaps(s.start, s.end, window.start, window.end),
  );
  if (!slot) return null;
  const room = Math.min(durMin(slot.start, slot.end), settings.sessionMaxMin);
  const open = sortByPriority(
    state.tasks.filter((t) => !t.completedAt && t.due > now && t.due - now < 10 * DAY),
    now,
  );
  const base = { triggers: [trigger], keys: trigger === 'freed_time' ? [`freed:${label}`] : [], urgency: 'low' as Urgency };

  for (const t of open) {
    const d = deficitMin(state.events, t);
    if (d < 15) continue;
    const len = Math.min(d, room);
    if (len < Math.min(settings.sessionMinMin, d)) continue;
    const title = blockTitle(t, coveredMin(state.events, t), len);
    return {
      ...base,
      title: `Use ${fmtTime(slot.start)}–${fmtTime(slot.start + len * MIN)} for ${t.title}?`,
      changes: [{ id: uid('chg'), type: 'add', title, taskId: t.id, after: { start: slot.start, end: slot.start + len * MIN } }],
      outcomes: [{ taskId: t.id, ok: len >= d, text: len >= d ? `${t.title} is fully planned` : `${t.title} gets ${fmtDuration(len)} more` }],
      why: `${label} ${t.title} still needs ${fmtDuration(d)} with no time planned, and it’s due ${fmtDue(t.due, now)}.`,
    };
  }
  for (const t of open) {
    const later = state.events
      .filter((e) => e.kind === 'study' && e.taskId === t.id && isBusy(e) && !e.protected && e.start >= slot.end)
      .sort((a, b) => a.start - b.start);
    const b = later.find((x) => durMin(x.start, x.end) <= room);
    if (!b) continue;
    const len = durMin(b.start, b.end);
    return {
      ...base,
      title: `Do ${b.title} now instead of ${fmtWeekday(b.start)}?`,
      changes: [{ id: uid('chg'), type: 'move', eventId: b.id, title: b.title, taskId: t.id, before: { start: b.start, end: b.end }, after: { start: slot.start, end: slot.start + len * MIN } }],
      outcomes: [{ taskId: t.id, ok: true, text: `${fmtWeekday(b.start)} ${fmtTime(b.start)} becomes free` }],
      why: `${label} Doing it earlier lowers the risk before ${fmtDue(t.due, now)} and frees ${fmtWeekday(b.start)}.`,
    };
  }
  return null;
}

export function planFreedTime(state: AppState, now: number, freed: FreedSlot): PlanResult | null {
  const plan = planWindow(state, now, { start: freed.start, end: freed.end }, `${freed.title} was canceled, so you have free time.`, 'freed_time');
  return plan ? { ...plan, keys: [`freed:${freed.eventId}`], title: `${freed.title} was canceled. ${plan.title}` } : null;
}

// ───────────────────────────── Plans behind chat commands ─────────────────────────────

/** Sick day / day off: move every study session of that day to other days. */
export function planDayOff(state: AppState, now: number, day: number, reason: string, sick = false): PlanResult | null {
  const dayStart = startOfDay(day);
  const dayEnd = addDays(dayStart, 1);
  const label = dayStart === startOfDay(now) ? 'today' : dayStart === addDays(startOfDay(now), 1) ? 'tomorrow' : WEEKDAYS_LONG[new Date(dayStart).getDay()];
  // The rest of the study day is kept free, so nothing new gets planned on it either.
  const offStart = Math.max(now, atMinutes(dayStart, state.settings.dayStartMin));
  const offEnd = atMinutes(dayStart, state.settings.dayEndMin);
  if (offEnd <= offStart) return null;
  const title = sick ? 'Sick day' : 'Day off';
  const addEvent = { title, start: offStart, end: offEnd };
  const keep: Change = { id: uid('chg'), type: 'add', title, after: { start: offStart, end: offEnd }, note: 'nothing new gets planned then' };
  const blocks = state.events.filter((e) => e.kind === 'study' && e.status === 'planned' && e.end > Math.max(now, dayStart) && e.start < dayEnd);
  if (!blocks.length) {
    return {
      title: `${reason} Keep ${label} free?`,
      changes: [{ ...keep, note: 'nothing needs to move' }],
      outcomes: [],
      why: `No study sessions are planned ${label}, so nothing has to move. StudyBud just won’t plan anything new then.`,
      triggers: ['chat'],
      keys: [],
      urgency: 'low',
      addEvent,
    };
  }
  const plan = planRecovery(state, now, [], [], {
    extraBusy: [{ start: Math.max(now, dayStart), end: dayEnd }],
    forced: blocks.map((block) => ({ block, reason: `${label} is off` })),
    situation: `${reason} Here’s ${label} cleared, with the work moved to other days.`,
  });
  if (!plan) return null;
  return { ...plan, why: plan.why === DEFAULT_WHY ? FORCED_WHY : plan.why, addEvent, changes: [keep, ...plan.changes] };
}

/** Busy time ("busy tonight"): keep the window free and move sessions out of it. */
export function planBusy(state: AppState, now: number, window: Interval, label: string): PlanResult | null {
  const blocks = state.events.filter((e) => e.kind === 'study' && e.status === 'planned' && e.end > now && overlaps(e.start, e.end, window.start, window.end));
  const busyEvent = { title: label, start: window.start, end: window.end };
  if (!blocks.length) {
    return {
      title: `Mark ${fmtDayTime(window.start)}–${fmtTime(window.end)} as busy?`,
      changes: [{ id: uid('chg'), type: 'add', title: label, after: window, note: 'nothing needs to move' }],
      outcomes: [],
      why: 'No study sessions are planned then, so nothing has to move. StudyBud just won’t plan anything in that time.',
      triggers: ['chat'],
      keys: [],
      urgency: 'low',
      addEvent: busyEvent,
    };
  }
  const plan = planRecovery(state, now, [], [], {
    extraBusy: [window],
    forced: blocks.map((block) => ({ block, reason: 'you’re busy then' })),
    situation: `Busy ${fmtDayTime(window.start)}–${fmtTime(window.end)}: ${blocks.length} session${blocks.length === 1 ? '' : 's'} need${blocks.length === 1 ? 's' : ''} a new time.`,
  });
  return plan
    ? { ...plan, why: plan.why === DEFAULT_WHY ? FORCED_WHY : plan.why, addEvent: busyEvent, changes: [{ id: uid('chg'), type: 'add', title: label, after: window, note: 'nothing gets planned then' }, ...plan.changes] }
    : null;
}

/** Stretch the study day (later evenings, higher daily cap) until a deadline. */
export function planStretch(state: AppState, task: Task, now: number): PlanResult | null {
  const s = state.settings;
  const stretched: Settings = {
    ...s,
    dayStartMin: Math.max(7 * 60, s.dayStartMin - 60),
    dayEndMin: Math.min(23 * 60 + 30, s.dayEndMin + 60),
    maxStudyPerDayMin: s.maxStudyPerDayMin + 90,
    blockedTimes: [],
  };
  const plan = planTask(state, task, now, stretched);
  if (!plan || !plan.changes.length) return null;
  return {
    ...plan,
    title: `Longer days until ${fmtDue(task.due, now)}`,
    why: `For the next ${Math.max(1, Math.ceil((task.due - now) / DAY))} day(s) only, sessions may start an hour earlier or end an hour later, and the daily limit goes up by 1 h 30. After the deadline everything goes back to normal.`,
    triggers: ['chat'],
  };
}

/** One plan for all tasks that still have work with no time (the "plan my week" button). */
export function planAll(state: AppState, now: number): PlanResult | null {
  const needs: Need[] = [];
  for (const t of state.tasks) {
    if (t.completedAt || t.due <= now) continue;
    const d = deficitMin(state.events, t);
    if (d >= 15) needs.push({ taskId: t.id, reason: 'deadline_risk', key: `risk:${t.id}`, missingMin: d });
  }
  if (!needs.length) return null;
  const plan = planRecovery(state, now, needs, []);
  if (!plan) return null;
  return { ...plan, title: needs.length === 1 ? plan.title : `A plan for ${needs.length} tasks with unplanned work`, triggers: ['plan_request'] };
}
