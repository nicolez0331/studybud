// Scheduling engine: finds free time and places study sessions in it.
// Hard constraints: no overlaps (with a buffer), only inside the study window, never in meals or
// blocked times, at most maxStudyPerDayMin of study per day, sessions between sessionMinMin and
// sessionMaxMin. Soft: earlier days are safer; within a day, hard work goes into the student's
// best hours (energy matching) and near the times they usually pick.

import type { CalEvent, Interval, Learning, Peak, Settings, TaskKind } from '../types';
import { isHard } from './kinds';
import { addDays, atMinutes, ceilTo, dayKey, durMin, MIN, startOfDay } from './time';

/** Does this event occupy time? Done/skipped study blocks no longer do. */
export function isBusy(e: CalEvent): boolean {
  if (e.kind === 'study') return e.status === 'planned' || e.status === undefined;
  return true;
}

export const PEAK_WINDOW: Record<Exclude<Peak, 'any'>, [number, number]> = {
  morning: [8 * 60, 12 * 60],
  afternoon: [13 * 60, 17 * 60],
  evening: [18 * 60, 22 * 60],
};

function subtract(segments: Interval[], cut: Interval): Interval[] {
  const out: Interval[] = [];
  for (const s of segments) {
    if (cut.end <= s.start || cut.start >= s.end) {
      out.push(s);
      continue;
    }
    if (cut.start > s.start) out.push({ start: s.start, end: cut.start });
    if (cut.end < s.end) out.push({ start: cut.end, end: s.end });
  }
  return out;
}

export function freeSlots(
  events: CalEvent[],
  from: number,
  to: number,
  settings: Settings,
  exclude: Set<string> = new Set(),
  extraBusy: Interval[] = [],
): Interval[] {
  const slots: Interval[] = [];
  if (to <= from) return slots;
  const buffer = settings.bufferMin * MIN;
  const busy: Interval[] = events
    // A session skipped ahead of time means the student can't study then: never offer that time again.
    .filter((e) => (e.status === 'skipped' || (!exclude.has(e.id) && isBusy(e))) && e.end + buffer > from && e.start - buffer < to)
    .map((e) => ({ start: e.start - buffer, end: e.end + buffer }))
    .concat(extraBusy.map((b) => ({ start: b.start - buffer, end: b.end + buffer })));

  for (let day = startOfDay(from); day < to; day = addDays(day, 1)) {
    const windowStart = Math.max(atMinutes(day, settings.dayStartMin), from);
    const windowEnd = Math.min(atMinutes(day, settings.dayEndMin), to);
    if (windowEnd - windowStart < settings.sessionMinMin * MIN) continue;
    let segments: Interval[] = [{ start: windowStart, end: windowEnd }];
    for (const p of settings.protectedTimes) {
      segments = subtract(segments, { start: atMinutes(day, p.startMin), end: atMinutes(day, p.endMin) });
    }
    const weekday = new Date(day).getDay();
    for (const b of settings.blockedTimes) {
      if (b.days.includes(weekday)) segments = subtract(segments, { start: atMinutes(day, b.startMin), end: atMinutes(day, b.endMin) });
    }
    for (const b of busy) if (b.end > windowStart && b.start < windowEnd) segments = subtract(segments, b);
    for (const s of segments) {
      const start = ceilTo(s.start, 15);
      if (s.end - start >= settings.sessionMinMin * MIN) slots.push({ start, end: s.end });
    }
  }
  return slots;
}

/** Minutes of planned study on the day of t. */
export function studyLoad(events: CalEvent[], t: number, exclude: Set<string> = new Set(), extra: Interval[] = []): number {
  const s = startOfDay(t);
  const e = addDays(s, 1);
  let total = 0;
  for (const ev of events) {
    if (!exclude.has(ev.id) && ev.kind === 'study' && isBusy(ev) && ev.start >= s && ev.start < e) total += durMin(ev.start, ev.end);
  }
  for (const x of extra) if (x.start >= s && x.start < e) total += durMin(x.start, x.end);
  return total;
}

function peakInterval(day: number, peak: Peak): Interval | null {
  if (peak === 'any') return null;
  const [a, b] = PEAK_WINDOW[peak];
  return { start: atMinutes(day, a), end: atMinutes(day, b) };
}

function overlapMin(a: Interval, b: Interval | null): number {
  if (!b) return 0;
  return Math.max(0, durMin(Math.max(a.start, b.start), Math.min(a.end, b.end)));
}

function preferenceOf(slot: Interval, prefs: Record<number, number>): number {
  let best = 0;
  for (let t = slot.start; t < slot.end; t += 60 * MIN) best = Math.max(best, prefs[new Date(t).getHours()] ?? 0);
  return best;
}

interface Taste {
  learning?: Learning;
  peak: Peak;
  hard: boolean;
}

/** Score of a slot within its day: learned favourite hours, then energy match. */
function slotScore(slot: Interval, taste: Taste): number {
  const prefs = taste.learning?.preferredHours ?? {};
  let score = Math.min(preferenceOf(slot, prefs), 3) * 2;
  const peak = peakInterval(slot.start, taste.peak);
  if (peak) {
    const inPeak = overlapMin(slot, peak) >= 30;
    if (taste.hard && inPeak) score += 3;
    if (!taste.hard && !inPeak) score += 1;
  }
  return score;
}

function orderSlots(slots: Interval[], taste: Taste): Interval[] {
  return [...slots].sort((a, b) => {
    const da = startOfDay(a.start);
    const db = startOfDay(b.start);
    if (da !== db) return da - db;
    const diff = slotScore(b, taste) - slotScore(a, taste);
    if (diff !== 0) return diff;
    return a.start - b.start;
  });
}

function preferredStart(slot: Interval, lengthMin: number, taste: Taste): number {
  const len = lengthMin * MIN;
  const prefs = taste.learning?.preferredHours ?? {};
  const hours = Object.entries(prefs)
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([h]) => Number(h));
  for (const h of hours) {
    const t = atMinutes(slot.start, h * 60);
    if (t >= slot.start && t + len <= slot.end) return t;
  }
  const peak = peakInterval(slot.start, taste.peak);
  if (peak && taste.hard && peak.start > slot.start && peak.start + len <= slot.end) return peak.start;
  return slot.start;
}

export interface PlaceOptions {
  events: CalEvent[];
  from: number;
  to: number;
  minutes: number;
  settings: Settings;
  learning?: Learning;
  kind?: TaskKind;
  exclude?: Set<string>;
  extraBusy?: Interval[];
  /** Try to keep everything in one block first (used when moving a missed session). */
  contiguous?: boolean;
  /** Max sessions of this task per day (counting existing ones). */
  maxPerDay?: number;
  existingPerDay?: Record<string, number>;
}

/** Greedy placement: earliest feasible days first, best hours within a day. */
export function placeSessions(o: PlaceOptions): Interval[] {
  const exclude = o.exclude ?? new Set<string>();
  const extra: Interval[] = [...(o.extraBusy ?? [])];
  const placed: Interval[] = [];
  const perDay: Record<string, number> = { ...(o.existingPerDay ?? {}) };
  const maxPerDay = o.maxPerDay ?? 2;
  const { sessionMinMin, sessionMaxMin, maxStudyPerDayMin } = o.settings;
  const taste: Taste = { learning: o.learning, peak: o.settings.peak, hard: o.kind ? isHard(o.kind) : false };
  let remaining = Math.round(o.minutes);
  if (remaining <= 0 || o.to <= o.from) return placed;

  const tryPlace = (want: number, singleBlock: boolean, minLen: number): Interval | null => {
    const slots = orderSlots(freeSlots(o.events, o.from, o.to, o.settings, exclude, extra), taste);
    for (const slot of slots) {
      if ((perDay[dayKey(slot.start)] ?? 0) >= maxPerDay) continue;
      const capLeft = maxStudyPerDayMin - studyLoad(o.events, slot.start, exclude, extra);
      const room = durMin(slot.start, slot.end);
      let len = Math.min(want, sessionMaxMin, room, capLeft);
      if (singleBlock && len < want) continue;
      if (len < Math.min(minLen, want)) continue;
      if (len < want) len = Math.floor(len / 5) * 5;
      if (len <= 0) continue;
      const start = preferredStart(slot, len, taste);
      return { start, end: start + len * MIN };
    }
    return null;
  };

  if (o.contiguous && remaining <= sessionMaxMin) {
    const block = tryPlace(remaining, true, sessionMinMin);
    if (block) return [block];
  }

  // Prefer real sessions (≥ 60 min) on any day before squeezing work into short gaps.
  const useful = Math.max(sessionMinMin, Math.min(60, sessionMaxMin));
  for (let guard = 0; remaining > 0 && guard < 40; guard++) {
    const block = tryPlace(remaining, false, useful) ?? tryPlace(remaining, false, sessionMinMin);
    if (!block) break;
    placed.push(block);
    extra.push(block);
    const key = dayKey(block.start);
    perDay[key] = (perDay[key] ?? 0) + 1;
    remaining -= durMin(block.start, block.end);
  }
  return placed.sort((a, b) => a.start - b.start);
}

/** Sessions per day that a task already has (for the per-day limit). */
export function sessionsPerDay(events: CalEvent[], taskId: string, exclude: Set<string> = new Set()): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of events) {
    if (e.kind === 'study' && e.taskId === taskId && isBusy(e) && !exclude.has(e.id)) {
      const key = dayKey(e.start);
      out[key] = (out[key] ?? 0) + 1;
    }
  }
  return out;
}

/** Free study minutes per day between from and to, after the daily cap and planned study. */
export function capacityByDay(events: CalEvent[], from: number, to: number, settings: Settings): Map<string, number> {
  const out = new Map<string, number>();
  for (const slot of freeSlots(events, from, to, settings)) {
    const key = dayKey(slot.start);
    out.set(key, (out.get(key) ?? 0) + durMin(slot.start, slot.end));
  }
  for (const [key, free] of out) {
    const day = new Date(`${key}T12:00:00`).getTime();
    const capLeft = Math.max(0, settings.maxStudyPerDayMin - studyLoad(events, day));
    out.set(key, Math.min(free, capLeft));
  }
  return out;
}
