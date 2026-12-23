// Insights: what the assistant has learned about the student, in plain words.
// Patterns come with an offer ("Keep Friday evenings free?") so learning turns into a better plan.

import type { AppState, InsightAction, Learning, OutcomeCount, TaskKind } from '../types';
import { KIND_LABEL, KIND_PLURAL, TASK_KINDS } from './kinds';
import { fmtRatio } from './pace';
import { PEAK_WINDOW } from './scheduler';
import { addDays, durMin, fmtDuration, PART_RANGE, WEEKDAYS_LONG, type DayPart } from './time';

export interface WeekStats {
  studiedMin: number;
  plannedMin: number;
  done: number;
  partial: number;
  skipped: number;
  open: number;
  completionRate: number | null;
  tasksDone: number;
  deadlinesMet: number;
  deadlinesMissed: number;
}

export function weekStats(state: AppState, weekStart: number, now: number): WeekStats {
  const weekEnd = addDays(weekStart, 7);
  let studiedMin = 0;
  let plannedMin = 0;
  let done = 0;
  let partial = 0;
  let skipped = 0;
  let open = 0;
  for (const e of state.events) {
    if (e.kind !== 'study' || e.start < weekStart || e.start >= weekEnd) continue;
    const len = durMin(e.start, e.end);
    plannedMin += len;
    if (e.status === 'done') {
      done++;
      studiedMin += len;
    } else if (e.status === 'partial') {
      partial++;
      studiedMin += Math.round(len * (e.doneFraction ?? 0));
    } else if (e.status === 'skipped') skipped++;
    else if (e.end <= now) open++;
  }
  const answered = done + partial + skipped;
  const tasksDone = state.tasks.filter((t) => t.completedAt && t.completedAt >= weekStart && t.completedAt < weekEnd).length;
  const dueThisWeek = state.tasks.filter((t) => t.due >= weekStart && t.due < Math.min(weekEnd, now));
  const deadlinesMet = dueThisWeek.filter((t) => t.completedAt && t.completedAt <= t.due).length;
  return {
    studiedMin,
    plannedMin,
    done,
    partial,
    skipped,
    open,
    completionRate: answered ? (done + partial * 0.5) / answered : null,
    tasksDone,
    deadlinesMet,
    deadlinesMissed: dueThisWeek.length - deadlinesMet,
  };
}

export interface PaceRow {
  kind: TaskKind;
  label: string;
  ratio: number;
  n: number;
}

export function paceRows(learning: Learning): PaceRow[] {
  return TASK_KINDS.filter((k) => (learning.pace[k]?.n ?? 0) > 0).map((k) => ({ kind: k, label: KIND_LABEL[k], ratio: learning.pace[k]!.ratio, n: learning.pace[k]!.n }));
}

export interface PartRow {
  part: DayPart;
  label: string;
  rate: number;
  n: number;
}

const PART_LABEL: Record<DayPart, string> = { morning: 'Mornings', afternoon: 'Afternoons', evening: 'Evenings', late: 'After 21:00' };

function rate(c: OutcomeCount): number {
  const n = c.done + c.partial + c.skipped;
  return n ? (c.done + c.partial * 0.5) / n : 0;
}

function total(c: OutcomeCount): number {
  return c.done + c.partial + c.skipped;
}

/** How often planned sessions really happen, by part of the day. */
export function partRows(learning: Learning): PartRow[] {
  const sums: Record<DayPart, OutcomeCount> = {
    morning: { done: 0, partial: 0, skipped: 0 },
    afternoon: { done: 0, partial: 0, skipped: 0 },
    evening: { done: 0, partial: 0, skipped: 0 },
    late: { done: 0, partial: 0, skipped: 0 },
  };
  for (const [key, c] of Object.entries(learning.outcomes)) {
    const part = key.split(':')[1] as DayPart;
    if (!sums[part]) continue;
    sums[part] = { done: sums[part].done + c.done, partial: sums[part].partial + c.partial, skipped: sums[part].skipped + c.skipped };
  }
  return (Object.keys(sums) as DayPart[]).map((part) => ({ part, label: PART_LABEL[part], rate: rate(sums[part]), n: total(sums[part]) }));
}

export interface Insight {
  id: string;
  title: string;
  detail: string;
  action?: InsightAction;
  actionLabel?: string;
}

/** Patterns worth telling the student about. Ordered by how useful they are. */
export function findInsights(state: AppState): Insight[] {
  const { learning, settings } = state;
  const out: Insight[] = [];

  // 1. A weekday slot where sessions keep not happening.
  for (const [key, c] of Object.entries(learning.outcomes)) {
    const n = total(c);
    if (n < 3 || c.skipped / n < 0.6) continue;
    const [day, part] = key.split(':') as [string, DayPart];
    const weekday = Number(day);
    if (settings.blockedTimes.some((b) => b.days.includes(weekday) && b.startMin <= PART_RANGE[part][0] + 60)) continue;
    const [startMin, endMin] = part === 'late' ? [21 * 60, 24 * 60 - 1] : PART_RANGE[part];
    const name = `${WEEKDAYS_LONG[weekday]} ${part === 'late' ? 'nights' : `${part}s`}`;
    out.push({
      id: `skip:${key}`,
      title: `${name} don’t work for you`,
      detail: `${c.skipped} of the last ${n} sessions planned on ${name} didn’t happen. StudyBud can stop planning study then.`,
      action: { type: 'block', label: `${name} free`, days: [weekday], startMin, endMin },
      actionLabel: `Keep ${name} free`,
    });
  }

  // 2. Late sessions often fail.
  const late = partRows(learning).find((r) => r.part === 'late');
  if (late && late.n >= 4 && late.rate < 0.45 && settings.dayEndMin > 21 * 60) {
    out.push({
      id: 'late-sessions',
      title: 'Late sessions rarely happen',
      detail: `Only ${Math.round(late.rate * 100)} % of the sessions after 21:00 got done. Ending study at 21:00 makes the plan more realistic.`,
      action: { type: 'day-end', minutes: 21 * 60 },
      actionLabel: 'End study at 21:00',
    });
  }

  // 3. A better time of day than the one the student picked.
  const parts = partRows(learning).filter((r) => r.part !== 'late' && r.n >= 4);
  const best = [...parts].sort((a, b) => b.rate - a.rate)[0];
  const current = parts.find((r) => r.part === settings.peak);
  if (best && best.part !== settings.peak && best.part !== 'late' && (!current || best.rate - current.rate >= 0.2) && best.rate >= 0.7) {
    const peak = best.part as Exclude<DayPart, 'late'>;
    if (peak in PEAK_WINDOW) {
      out.push({
        id: `peak:${peak}`,
        title: `You get the most done in the ${peak}`,
        detail: `${Math.round(best.rate * 100)} % of your ${peak} sessions happen as planned. Hard work like problem sets and essays could go there first.`,
        action: { type: 'peak', peak },
        actionLabel: `Put hard work in the ${peak}`,
      });
    }
  }

  // 4. Pace: information only (already applied to new tasks).
  for (const row of paceRows(learning)) {
    if (row.n < 2 || Math.abs(row.ratio - 1) < 0.25) continue;
    out.push({
      id: `pace:${row.kind}:${row.n}`,
      title: `${cap(KIND_PLURAL[row.kind])} take you about ${fmtRatio(row.ratio)} your estimate`,
      detail: `Based on ${row.n} finished tasks. New ones are planned with ${row.ratio > 1 ? 'that extra time' : 'less time'} built in, so the week stays realistic.`,
    });
  }

  return out.filter((i) => !learning.insightsAnswered.includes(i.id));
}

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function fmtRate(r: number): string {
  return `${Math.round(r * 100)} %`;
}

export function studiedSentence(s: WeekStats): string {
  if (!s.done && !s.partial) return 'No sessions checked in yet this week.';
  return `${fmtDuration(s.studiedMin)} studied in ${s.done + s.partial} session${s.done + s.partial === 1 ? '' : 's'}.`;
}
