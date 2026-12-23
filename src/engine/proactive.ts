// The proactive assistant. Runs on every tick and every change, and decides WHAT to say, WHEN,
// HOW OFTEN and HOW:
//
//   TIMING        it waits for a natural break: never during class, a meeting, a focus session or
//                 the night, unless a deadline is less than 24 h away.
//   FREQUENCY     all changes are bundled into one suggestion; at most DAILY_CAP suggestions a day;
//                 after repeated dismissals similar ones become quiet hints. Check-ins are bundled
//                 into one card instead of one ping per session.
//   PRESENTATION  urgency picks the channel: hint (low) → card (medium) → notification (high).
//   CONTROL       nothing changes here; the student accepts, edits, dismisses or snoozes (actions.ts).
//
// Every decision is written to the assistant log, so "why is it quiet?" always has an answer.
//
// Study version B (the comparison in the A/B study) keeps planning and reminders but turns
// Plan Recovery off: no fixes when the week changes, no early overload warnings, no patterns.

import type {
  AppState,
  BriefingPrompt,
  Channel,
  CheckinPrompt,
  ConflictPrompt,
  InsightPrompt,
  OverloadPrompt,
  PacePrompt,
  Prompt,
  ProposalPrompt,
  ReviewPrompt,
  TriggerType,
} from '../types';
import { proposalFrom } from './actions';
import { addToast, isActive, markHandled, recordBlockResult, replacePrompt } from './blocks';
import { detect } from './detect';
import { forecastTasks } from './forecast';
import { uid } from './ids';
import { findInsights, weekStats } from './insights';
import { addDecision, addLog } from './log';
import { planFreedTime, planFrom, planRecovery, planTask, type PlanResult } from './planner';
import { isBusy } from './scheduler';
import { DAILY_CAP } from './state';
import {
  addDays,
  atMinutes,
  DAY,
  dayKey,
  durMin,
  fmtDayTime,
  fmtDue,
  fmtDuration,
  fmtHours,
  fmtTime,
  HOUR,
  inMinuteWindow,
  MIN,
  minutesOfDay,
  startOfDay,
  startOfWeek,
  weekKey,
} from './time';

const CHANNEL_NOTE: Record<Channel, string> = { hint: ' as a quiet hint,', card: '', push: ' with a notification,' };

/** Version B of the study: a static planner without Plan Recovery. */
export function recoveryOn(s: AppState): boolean {
  return s.settings.study?.condition !== 'B';
}

const TRIGGER_PHRASE: Record<TriggerType, string> = {
  missed: 'a session didn’t happen',
  overrun: 'a task needs more time',
  conflict: 'a session overlaps an event',
  new_deadline: 'a new deadline came in',
  deadline_risk: 'some work has no time planned',
  freed_time: 'time opened up',
  chat: 'you asked',
  plan_request: 'you asked',
};

// ───────────────────────────── Is the student interruptible? ─────────────────────────────

export interface Busy {
  busy: boolean;
  kind?: 'focus' | 'night' | 'event';
  reason?: string;
  until?: number;
}

export function busyState(s: AppState, now: number): Busy {
  if (s.focus && s.focus.pausedAt) return { busy: true, kind: 'focus', reason: 'your focus timer is paused' };
  if (s.focus && now < s.focus.end) return { busy: true, kind: 'focus', reason: 'you’re in a focus session', until: s.focus.end };
  const { bedMin, wakeMin } = s.settings;
  if (inMinuteWindow(minutesOfDay(now), bedMin, wakeMin)) {
    const endToday = atMinutes(now, wakeMin);
    return { busy: true, kind: 'night', reason: 'it’s night time', until: endToday > now ? endToday : atMinutes(addDays(now, 1), wakeMin) };
  }
  const ev = s.events.find((e) => (e.kind === 'class' || e.kind === 'meeting' || e.kind === 'exam') && e.start <= now && now < e.end);
  if (ev) return { busy: true, kind: 'event', reason: `you’re in ${ev.title}`, until: ev.end };
  return { busy: false };
}

function breakpointReason(s: AppState, now: number): string {
  const ended = s.events
    .filter((e) => (e.kind === 'class' || e.kind === 'meeting' || e.kind === 'study' || e.kind === 'exam') && e.end <= now && now - e.end <= 30 * MIN)
    .sort((a, b) => b.end - a.end)[0];
  return ended ? `right after ${ended.title} ended` : 'while you were free';
}

/** "you’re in Ergonomics (until 11:25)" → "you were in Ergonomics", for the decision history. */
function pastReason(reason: string): string {
  return reason
    .replace(/ \(until [^)]*\)/, '')
    .replace(/^you’re in a focus session/, 'you were in a focus session')
    .replace(/^your focus timer is paused/, 'you were in a focus session')
    .replace(/^you’re in /, 'you were in ')
    .replace(/^it’s night time/, 'it was night time')
    .replace(/^you’ve had (\d+) suggestions today, the limit you chose/, 'you’d had $1 suggestions that day, the limit you chose')
    .replace(/^saved for your evening summary/, 'they were saved for your evening summary')
    .replace(/^spacing things out so they don’t all arrive at once/, 'two updates had just arrived, so the rest were spaced out');
}

export function promptLabel(p: Prompt): string {
  switch (p.kind) {
    case 'checkin':
      return 'Check-in';
    case 'conflict':
      return 'Overlap';
    case 'overload':
      return 'Deadline warning';
    case 'briefing':
      return 'Morning summary';
    case 'pace':
      return 'Pace question';
    case 'insight':
      return 'Pattern';
    case 'review':
      return 'Weekly review';
    case 'proposal': {
      if (p.breakdown) return 'Task breakdown';
      if (p.userInitiated) return 'Plan';
      if (p.trigger === 'freed_time') return 'Free-time suggestion';
      return 'Plan fix';
    }
  }
}

/** The same thing in a sentence: "the plan fix", "a check-in". */
function promptPhrase(p: Prompt): string {
  switch (p.kind) {
    case 'checkin':
      return 'a check-in';
    case 'conflict':
      return 'an overlap warning';
    case 'overload':
      return 'a deadline warning';
    case 'insight':
      return 'a pattern it noticed';
    case 'proposal':
      return p.trigger === 'freed_time' ? 'a free-time suggestion' : 'a plan fix';
    default:
      return promptLabel(p).toLowerCase();
  }
}

/** Shown in the assistant panel: what is being held back and why. */
export function assistantStatus(s: AppState): string | null {
  const held = s.prompts.filter((p) => isActive(p) && p.status !== 'shown' && p.heldReason);
  if (!held.length) return null;
  const first = held[0];
  return `${held.length === 1 ? `1 ${promptLabel(first).toLowerCase()}` : `${held.length} updates`} waiting: ${first.heldReason}.`;
}

// ───────────────────────────── Tick ─────────────────────────────

export function engineTick(state: AppState, now: number): AppState {
  if (!state.settings.onboarded) return state.now === now ? state : { ...state, now };
  let s = state.now === now ? state : { ...state, now };
  s = focusEndStep(s, now);
  s = finishFocus(s, now);
  s = revalidate(s, now);
  s = collectCheckins(s, now);
  s = fireReminders(s, now);
  s = detectStep(s, now);
  s = overloadStep(s, now);
  s = paceStep(s, now);
  s = briefingStep(s, now);
  s = reviewStep(s, now);
  s = insightStep(s, now);
  s = deliver(s, now);
  s = expire(s, now);
  return s;
}

/** Grace period after the timer runs out: the student answers "how did it go?" on the timer itself.
 *  If nobody answers (the app was closed), the session counts as done. */
export const FOCUS_GRACE_MIN = 15;

/** Tell the student once when the timer runs out (a notification if they allowed it). */
function focusEndStep(s: AppState, now: number): AppState {
  const f = s.focus;
  if (!f || f.pausedAt || now < f.end) return s;
  const key = `focus-end:${f.start}`;
  if (s.reminded[key]) return s;
  let next: AppState = { ...s, reminded: { ...s.reminded, [key]: f.end } };
  if (s.settings.notifications) next = { ...next, outbox: [...next.outbox, { id: uid('ntf'), title: 'Time’s up', body: `${f.title}: how did it go?` }] };
  return addLog(next, 'focus_time_up', { title: f.title, minutes: durMin(f.start, f.end) });
}

function finishFocus(s: AppState, now: number): AppState {
  if (!s.focus || s.focus.pausedAt || now < s.focus.end + FOCUS_GRACE_MIN * MIN) return s;
  const f = s.focus;
  let next: AppState = { ...s, focus: undefined };
  if (f.blockId) next = recordBlockResult(next, f.blockId, 'done', 1, now);
  next = addLog(next, 'focus_completed', { blockId: f.blockId, minutes: durMin(f.start, f.end), answered: false });
  return addToast(next, `Focus session done: ${f.title}`);
}

/** A waiting plan may go stale when the calendar changes (another plan was accepted, time passed),
 *  so it never double-books. The assistant's own suggestions are rebuilt for the week as it is now;
 *  plans the student asked for are re-planned when they cover one task, and withdrawn otherwise. */
function revalidate(s: AppState, now: number): AppState {
  let next = s;
  // Switched to version B: what Plan Recovery had prepared is taken back.
  if (!recoveryOn(s)) {
    for (const p of s.prompts) {
      if (!isActive(p) || !((p.kind === 'proposal' && !p.userInitiated) || p.kind === 'overload' || p.kind === 'insight')) continue;
      next = replacePrompt(next, { ...p, status: 'expired' });
      next = addLog(next, 'proposal_withdrawn', { id: p.id, kind: p.kind, reason: 'version B' });
    }
    return next;
  }
  let live: Set<string> | undefined;
  for (const p of s.prompts) {
    if (p.kind !== 'proposal' || !isActive(p)) continue;
    // The problem it fixes went away (the student fixed it, or the work got done): drop it.
    if (!p.userInitiated && p.keys.length) {
      if (!live) {
        const d = detect(next, now);
        live = new Set([...d.needs.map((n) => n.key), ...d.conflicts.map((c) => c.key), ...d.freed.map((f) => `freed:${f.eventId}`)]);
      }
      if (!p.keys.some((k) => live!.has(k))) {
        next = replacePrompt(next, { ...p, status: 'expired' });
        next = addLog(next, 'proposal_withdrawn', { id: p.id, kind: 'proposal', reason: 'resolved' });
        next = addDecision(next, 'Dropped a plan fix that wasn’t needed anymore: the problem it was about is solved.', 'info');
        continue;
      }
    }
    const own = new Set([...p.changes.map((c) => c.eventId).filter((x): x is string => Boolean(x)), ...(p.removeIds ?? [])]);
    const stale = p.changes.some(
      (c) =>
        c.after &&
        c.taskId &&
        (c.after.start < now - 5 * MIN || next.events.some((e) => isBusy(e) && !own.has(e.id) && e.start < c.after!.end && c.after!.start < e.end)),
    );
    if (!stale) continue;
    if (!p.userInitiated) {
      const fresh = computePlan(next, now);
      if (!fresh?.plan || !fresh.plan.changes.some((c) => c.type !== 'keep')) {
        next = replacePrompt(next, { ...p, status: 'expired' });
        next = addLog(next, 'proposal_withdrawn', { id: p.id, kind: 'proposal', reason: 'calendar changed' });
        next = addDecision(next, 'Dropped a waiting plan fix: your calendar changed and it wasn’t needed anymore.', 'info');
        continue;
      }
      const rebuilt = proposalFrom(fresh.plan, now, false, fresh.sig);
      next = replacePrompt(next, { ...rebuilt, id: p.id, createdAt: p.createdAt, status: p.status, channel: p.channel, shownAt: p.shownAt, heldReason: p.heldReason, snoozeUntil: p.snoozeUntil });
      next = addDecision(next, 'Updated a waiting plan fix to match your new calendar, so nothing gets double-booked.', 'info');
      continue;
    }
    const task = p.trigger === 'plan_request' && p.taskIds?.length === 1 ? next.tasks.find((t) => t.id === p.taskIds![0]) : undefined;
    const plan = task && !task.completedAt ? planTask(next, task, now) : null;
    if (plan && plan.changes.length) {
      const fresh = proposalFrom(plan, now, true);
      next = replacePrompt(next, { ...fresh, id: p.id, createdAt: p.createdAt, status: p.status, channel: p.channel, shownAt: p.shownAt });
      continue;
    }
    next = replacePrompt(next, { ...p, status: 'expired' });
    if (plan === null && task) continue; // nothing left to plan
    next = {
      ...next,
      chat: [...next.chat, { id: uid('msg'), role: 'assistant' as const, text: `Your calendar changed, so “${p.title}” no longer fits. Ask me again if you still need it.`, at: now }].slice(-40),
    };
  }
  return next;
}

/** One check-in card for every session that ended without an answer. */
function collectCheckins(s: AppState, now: number): AppState {
  const ended = s.events
    .filter((e) => e.kind === 'study' && e.status === 'planned' && e.end <= now && now - e.end < 36 * HOUR && s.focus?.blockId !== e.id)
    .sort((a, b) => a.start - b.start)
    .map((e) => e.id);
  const active = s.prompts.find((p): p is CheckinPrompt => p.kind === 'checkin' && isActive(p));
  if (!ended.length) {
    return active ? replacePrompt(s, { ...active, blockIds: [], status: 'answered' }) : s;
  }
  if (active) {
    if (active.blockIds.length === ended.length && active.blockIds.every((id, i) => id === ended[i])) return s;
    return replacePrompt(s, { ...active, blockIds: ended });
  }
  const p: CheckinPrompt = { kind: 'checkin', id: uid('chk'), createdAt: now, status: 'pending', urgency: 'low', keys: [], blockIds: ended };
  return addLog({ ...s, prompts: [...s.prompts, p] }, 'checkin_created', { id: p.id, kind: 'checkin', sessions: ended.length });
}

/** One rule for reminders, the same in both study versions: a heads-up `sessionReminderMin` minutes
 *  before each planned study session (and an hour before an exam). They don't wait for a break:
 *  a reminder that arrives late is useless. They do stay silent at night and during focus time. */
function fireReminders(s: AppState, now: number): AppState {
  const lead = s.settings.sessionReminderMin ?? 10;
  let next = s;
  let reminded: AppState['reminded'] | undefined;
  for (const e of s.events) {
    if (s.reminded[e.id] === e.start) continue;
    let at: number | undefined;
    if (e.kind === 'study' && e.status === 'planned') at = lead > 0 ? e.start - lead * MIN : undefined;
    else if (e.kind === 'exam') at = e.start - HOUR;
    if (at === undefined || now < at) continue;
    reminded = { ...(reminded ?? s.reminded), [e.id]: e.start };
    if (now - at > 5 * MIN || now >= e.end) continue; // too late now: stay silent
    const busy = busyState(s, now);
    if (busy.kind === 'night' || busy.kind === 'focus') continue;
    const text =
      e.kind === 'study'
        ? `${now < e.start ? `In ${Math.round((e.start - now) / MIN)} min` : 'Now'}: ${e.title} (${fmtDuration(durMin(e.start, e.end))})`
        : `${e.title} starts at ${fmtTime(e.start)}${e.location ? `, ${e.location}` : ''}`;
    next = addToast(next, text, e.kind === 'study' ? 'focus' : undefined, e.id);
    if (s.settings.notifications) next = { ...next, outbox: [...next.outbox, { id: uid('ntf'), title: 'StudyBud', body: text }] };
    next = addLog(next, 'reminder_shown', { event: e.title, kind: e.kind, leadMin: Math.round((e.start - now) / MIN) });
  }
  return reminded ? { ...next, reminded } : next;
}

// ───────────────────────────── What needs attention? ─────────────────────────────

interface Computed {
  sig: string;
  plan: PlanResult | null;
  same?: boolean;
  freedKey?: string;
}

/** Build the one bundled proposal for everything that currently needs fixing. */
function computePlan(s: AppState, now: number, knownSig?: string): Computed | null {
  const d = detect(s, now);
  const movable = d.conflicts.filter((c) => c.movable && c.fixed);
  if (d.needs.length || movable.length) {
    const sig = [...d.needs.map((n) => n.key), ...movable.map((c) => c.key)].sort().join('|');
    if (sig === knownSig) return { sig, plan: null, same: true };
    return { sig, plan: planRecovery(s, now, d.needs, movable) };
  }
  if (d.freed.length) {
    const key = `freed:${d.freed[0].eventId}`;
    if (key === knownSig) return { sig: key, plan: null, same: true };
    return { sig: key, plan: planFreedTime(s, now, d.freed[0]), freedKey: key };
  }
  return null;
}

function detectStep(s: AppState, now: number): AppState {
  const d = detect(s, now);
  let next = s;
  // Version B: overlaps between fixed events are still pointed out, but nothing gets fixed.
  const recovery = recoveryOn(s);

  // Two fixed events overlapping: the student has to decide.
  for (const c of d.conflicts) {
    if (c.movable && c.fixed) continue;
    if (next.prompts.some((p) => p.keys.includes(c.key) && isActive(p))) continue;
    const p: ConflictPrompt = {
      kind: 'conflict',
      id: uid('cfl'),
      createdAt: now,
      status: 'pending',
      urgency: 'medium',
      keys: [c.key],
      title: `${c.a.title} overlaps ${c.b.title}`,
      detail: `${fmtDayTime(Math.max(c.a.start, c.b.start))}. StudyBud never moves classes or your own events, so you decide which one to keep.`,
      eventIds: [c.a.id, c.b.id],
    };
    next = addLog({ ...next, prompts: [...next.prompts, p] }, 'conflict_created', { id: p.id, kind: 'conflict' });
  }

  if (!recovery) return next;
  // One proposal at a time. While one is on screen (or the student is looking at a plan they
  // asked for), new problems wait and get bundled into the next proposal.
  if (next.prompts.some((p) => p.kind === 'proposal' && (p.status === 'shown' || (p.userInitiated && isActive(p))))) return next;
  const pending = next.prompts.find((p): p is ProposalPrompt => p.kind === 'proposal' && !p.userInitiated && (p.status === 'pending' || p.status === 'snoozed'));
  const computed = computePlan(next, now, pending?.sig);
  if (!computed) {
    if (pending) {
      next = replacePrompt(next, { ...pending, status: 'expired' });
      next = addLog(next, 'proposal_withdrawn', { id: pending.id, kind: 'proposal', reason: 'resolved' });
    }
    return next;
  }
  if (computed.same) return next;
  const plan = computed.plan;
  if (!plan || !plan.changes.some((c) => c.type !== 'keep')) {
    // Nothing can move. The overload check explains what's missing and offers options.
    const keys = plan?.keys ?? (computed.freedKey ? [computed.freedKey] : []);
    for (const k of keys) {
      const taskId = k.startsWith('risk:') ? k.slice(5) : undefined;
      const t = taskId ? next.tasks.find((x) => x.id === taskId) : undefined;
      next = markHandled(next, [k], now, t ? Math.max(0, t.effortMin - t.doneMin) : undefined);
    }
    return next;
  }
  const fresh = proposalFrom(plan, now, false, computed.sig);
  const proposal: ProposalPrompt = pending
    ? { ...fresh, id: pending.id, createdAt: pending.createdAt, status: pending.status === 'snoozed' && plan.urgency !== 'high' ? 'snoozed' : 'pending', snoozeUntil: pending.snoozeUntil, heldReason: pending.heldReason }
    : fresh;
  next = { ...next, prompts: pending ? next.prompts.map((p) => (p.id === pending.id ? proposal : p)) : [...next.prompts, proposal] };
  const actionable = plan.changes.filter((c) => c.type !== 'keep').length;
  next = addLog(next, pending ? 'proposal_updated' : 'proposal_created', {
    id: proposal.id,
    kind: 'proposal',
    trigger: proposal.trigger,
    triggers: proposal.triggers.join('+'),
    urgency: proposal.urgency,
    changes: actionable,
  });
  const what = TRIGGER_PHRASE[proposal.trigger];
  return addDecision(
    next,
    pending
      ? `Added another change to the waiting plan fix (${what}), so it still comes as one suggestion (${actionable} changes).`
      : `Noticed that ${what} and prepared one plan fix with ${actionable} change${actionable === 1 ? '' : 's'}.`,
    'info',
  );
}

/** Deadlines that can't fit into the free time left: say so early and offer real options. */
function overloadStep(s: AppState, now: number): AppState {
  if (!recoveryOn(s)) return s;
  const forecast = forecastTasks(s, now);
  let next = s;
  for (const task of s.tasks) {
    const f = forecast.get(task.id);
    const active = next.prompts.find((p): p is OverloadPrompt => p.kind === 'overload' && p.taskId === task.id && isActive(p));
    if (!f || f.health !== 'overloaded' || f.shortMin < 30 || task.due - now > 14 * DAY) {
      if (active) next = replacePrompt(next, { ...active, status: 'expired' });
      continue;
    }
    const detail = `${fmtHours(f.unplannedMin)} of ${task.title} has no time yet, and there isn’t enough free study time before ${fmtDue(task.due, now)}: about ${fmtHours(f.shortMin)} is missing.`;
    if (active) {
      if (active.shortMin !== f.shortMin) next = replacePrompt(next, { ...active, shortMin: f.shortMin, detail });
      continue;
    }
    // Let a waiting plan for this task go first.
    if (next.prompts.some((p) => p.kind === 'proposal' && isActive(p) && p.taskIds?.includes(task.id))) continue;
    const key = `overload:${task.id}`;
    const h = next.handled[key];
    if (h && now - h.at < DAY && f.shortMin <= (h.value ?? 0) + 30) continue;
    const p: OverloadPrompt = {
      kind: 'overload',
      id: uid('ovl'),
      createdAt: now,
      status: 'pending',
      urgency: task.due - now < 48 * HOUR ? 'high' : 'medium',
      keys: [key],
      taskIds: [task.id],
      taskId: task.id,
      shortMin: f.shortMin,
      title: `${task.title} won’t fit`,
      detail,
      options: ['stretch', 'scope', 'email'],
    };
    next = markHandled({ ...next, prompts: [...next.prompts, p] }, [key], now, f.shortMin);
    next = addLog(next, 'overload_created', { id: p.id, kind: 'overload', task: task.title, shortMin: f.shortMin });
    const daysLeft = Math.max(1, Math.round((task.due - now) / DAY));
    next = addDecision(next, `Found that ${task.title} won’t fit before its deadline, ${daysLeft} day${daysLeft === 1 ? '' : 's'} ahead, and prepared options while there’s still time to use them.`, 'info');
  }
  return next;
}

/** A task just finished: ask how long it really took (that's how the assistant learns your pace). */
function paceStep(s: AppState, now: number): AppState {
  let next = s;
  for (const t of s.tasks) {
    if (!t.completedAt || t.actualMin !== undefined || now - t.completedAt > 3 * DAY || next.handled[`pace:${t.id}`]) continue;
    if (next.prompts.some((p) => p.kind === 'pace' && p.taskId === t.id)) continue;
    const p: PacePrompt = { kind: 'pace', id: uid('pace'), createdAt: now, status: 'pending', urgency: 'low', keys: [`pace:${t.id}`], taskIds: [t.id], taskId: t.id, trackedMin: t.doneMin };
    next = markHandled({ ...next, prompts: [...next.prompts, p] }, [`pace:${t.id}`], now);
  }
  return next;
}

/** Morning summary: today's plan in three lines. */
function briefingStep(s: AppState, now: number): AppState {
  const today = dayKey(now);
  const key = `brief:${today}`;
  if (s.handled[key]) return s;
  const m = minutesOfDay(now);
  if (m < s.settings.wakeMin || m > 13 * 60) return s;
  const dayEnd = addDays(startOfDay(now), 1);
  const todays = s.events.filter((e) => isBusy(e) && e.end > now && e.start < dayEnd).sort((a, b) => a.start - b.start);
  const open = s.tasks.filter((t) => !t.completedAt && t.due > now);
  if (!todays.length && !open.length) return markHandled(s, [key], now);
  const study = todays.filter((e) => e.kind === 'study');
  const fixed = todays.filter((e) => e.kind !== 'study');
  const lines: string[] = [];
  lines.push(study.length ? `${study.length} study session${study.length === 1 ? '' : 's'} today, ${fmtHours(study.reduce((x, e) => x + durMin(e.start, e.end), 0))} in total. First at ${fmtTime(study[0].start)}.` : 'No study sessions planned today.');
  if (fixed.length) lines.push(`Also: ${fixed.slice(0, 3).map((e) => `${e.title} ${fmtTime(e.start)}`).join(', ')}${fixed.length > 3 ? ` and ${fixed.length - 3} more` : ''}.`);
  const forecast = forecastTasks(s, now);
  const risky = open
    .map((t) => ({ t, f: forecast.get(t.id) }))
    .filter((x) => x.f && (x.f.health === 'overloaded' || x.f.health === 'tight'))
    .sort((a, b) => a.t.due - b.t.due)[0];
  if (risky) lines.push(`Watch out: ${risky.t.title} (due ${fmtDue(risky.t.due, now)}) is ${risky.f!.health === 'overloaded' ? 'short on time' : 'tight'}.`);
  else if (open.length) lines.push('All deadlines are on track.');
  if (s.settings.delivery === 'digest') lines.push('Check-ins and suggestions will come together this evening.');
  const p: BriefingPrompt = { kind: 'briefing', id: uid('brf'), createdAt: now, status: 'pending', urgency: 'low', keys: [key], day: today, title: 'Your day', lines };
  return markHandled({ ...s, prompts: [...s.prompts.map((x) => (x.kind === 'briefing' && isActive(x) ? { ...x, status: 'expired' as const } : x)), p] }, [key], now);
}

/** Sunday evening (or Monday morning): a short look back. */
function reviewStep(s: AppState, now: number): AppState {
  const d = new Date(now);
  const sundayEvening = d.getDay() === 0 && minutesOfDay(now) >= 17 * 60;
  const mondayMorning = d.getDay() === 1 && minutesOfDay(now) < 12 * 60;
  if (!sundayEvening && !mondayMorning) return s;
  const weekStart = mondayMorning ? addDays(startOfWeek(now), -7) : startOfWeek(now);
  const key = `review:${weekKey(weekStart)}`;
  if (s.handled[key]) return s;
  const st = weekStats(s, weekStart, now);
  if (st.done + st.partial + st.skipped < 2) return markHandled(s, [key], now);
  const lines = [
    `You studied ${fmtHours(st.studiedMin)} in ${st.done + st.partial} session${st.done + st.partial === 1 ? '' : 's'}${st.skipped ? `; ${st.skipped} didn’t happen` : ''}.`,
    st.tasksDone ? `${st.tasksDone} task${st.tasksDone === 1 ? '' : 's'} finished${st.deadlinesMissed ? `, ${st.deadlinesMissed} deadline${st.deadlinesMissed === 1 ? '' : 's'} missed` : ''}.` : 'No tasks finished this week.',
  ];
  const p: ReviewPrompt = { kind: 'review', id: uid('rev'), createdAt: now, status: 'pending', urgency: 'low', keys: [key], week: weekKey(weekStart), title: 'Your week in review', lines };
  return markHandled({ ...s, prompts: [...s.prompts, p] }, [key], now);
}

/** At most one new pattern a day, and only one waiting at a time. */
function insightStep(s: AppState, now: number): AppState {
  if (!recoveryOn(s)) return s;
  const key = `insights:${dayKey(now)}`;
  if (s.handled[key]) return s;
  if (s.prompts.some((p) => p.kind === 'insight' && isActive(p))) return s;
  const found = findInsights(s).find((i) => i.action && !s.prompts.some((p) => p.kind === 'insight' && p.insightId === i.id));
  if (!found) return markHandled(s, [key], now);
  const p: InsightPrompt = {
    kind: 'insight',
    id: uid('ins'),
    createdAt: now,
    status: 'pending',
    urgency: 'low',
    keys: [key],
    insightId: found.id,
    title: found.title,
    detail: found.detail,
    action: found.action,
    actionLabel: found.actionLabel,
  };
  return markHandled(addLog({ ...s, prompts: [...s.prompts, p] }, 'insight_created', { id: p.id, kind: 'insight', insight: found.id }), [key], now);
}

// ───────────────────────────── When and how to show it ─────────────────────────────

function deliveryOrder(p: Prompt): number {
  if (p.kind === 'proposal' && p.userInitiated) return 0;
  if (p.kind === 'briefing') return 1;
  if (p.urgency === 'high') return 2;
  if (p.kind === 'checkin') return 3;
  if (p.urgency === 'medium') return 4;
  return 5;
}

function isCounted(p: Prompt): boolean {
  if (p.kind === 'proposal') return !p.userInitiated;
  return p.kind === 'overload' || p.kind === 'conflict' || p.kind === 'insight';
}

/** Digest style: non-urgent things wait for the morning or the evening summary. */
function inDigestWindow(s: AppState, now: number): boolean {
  const m = minutesOfDay(now);
  const morning = m >= s.settings.wakeMin && m < s.settings.wakeMin + 150;
  const evening = m >= Math.max(18 * 60, s.settings.dayEndMin - 150) && !inMinuteWindow(m, s.settings.bedMin, s.settings.wakeMin);
  return morning || evening;
}

/** At most this many non-urgent things arrive together; the rest follow a little later. */
const MAX_AT_ONCE = 2;
const SPACING_MIN = 30;

/** Check-ins, urgent warnings and plans the student asked for never wait for spacing. */
function isSpaced(p: Prompt): boolean {
  return p.urgency !== 'high' && p.kind !== 'checkin' && !(p.kind === 'proposal' && p.userInitiated);
}

function deliver(s: AppState, now: number, force = false): AppState {
  const due = s.prompts
    .filter((p) => p.status === 'pending' || (p.status === 'snoozed' && (p.snoozeUntil ?? 0) <= now))
    .sort((a, b) => deliveryOrder(a) - deliveryOrder(b) || a.createdAt - b.createdAt);
  if (!due.length) return s;

  const busy = busyState(s, now);
  const today = dayKey(now);
  const cap = DAILY_CAP[s.settings.proactivity];
  let shownToday = s.promptsShown[today] ?? 0;
  let recent = s.prompts.filter((p) => p.shownAt && now - p.shownAt < SPACING_MIN * MIN && isSpaced(p)).length;
  let next = s;
  const newlyHeld = new Map<string, string[]>();

  const hold = (p: Prompt, reason: string) => {
    if (p.heldReason === reason) return;
    next = replacePrompt(next, { ...p, heldReason: reason });
    next = addLog(next, 'prompt_held', { id: p.id, kind: p.kind, reason });
    newlyHeld.set(reason, [...(newlyHeld.get(reason) ?? []), promptLabel(p)]);
  };

  for (const original of due) {
    let p: Prompt = next.prompts.find((x) => x.id === original.id) ?? original;
    const high = p.urgency === 'high';
    const userInitiated = p.kind === 'proposal' && Boolean(p.userInitiated);
    const counted = isCounted(p);

    if (!userInitiated && !force) {
      if (busy.busy && !high) {
        hold(p, `${busy.reason}${busy.until ? ` (until ${fmtTime(busy.until)})` : ''}`);
        continue;
      }
      const digestKinds = p.kind === 'proposal' || p.kind === 'overload' || p.kind === 'conflict' || p.kind === 'checkin' || p.kind === 'insight';
      if (s.settings.delivery === 'digest' && digestKinds && !high && !inDigestWindow(s, now)) {
        hold(p, 'saved for your evening summary');
        continue;
      }
      if (counted && shownToday >= cap && !high) {
        hold(p, `you’ve had ${shownToday} suggestions today, the limit you chose`);
        continue;
      }
      if (isSpaced(p) && recent >= MAX_AT_ONCE) {
        hold(p, 'spacing things out so they don’t all arrive at once');
        continue;
      }
    }

    // A proposal prepared a while ago is rebuilt so it fits the calendar right now.
    if (p.kind === 'proposal' && !userInitiated && (now - p.createdAt > 20 * MIN || p.changes.some((c) => c.after && c.after.start < planFrom(now)))) {
      const fresh = computePlan(next, now);
      if (!fresh?.plan || !fresh.plan.changes.some((c) => c.type !== 'keep')) {
        next = replacePrompt(next, { ...p, status: 'expired' });
        next = addLog(next, 'proposal_withdrawn', { id: p.id, kind: 'proposal', reason: 'no longer needed' });
        continue;
      }
      const built = proposalFrom(fresh.plan, now, false, fresh.sig);
      p = { ...built, id: p.id, createdAt: p.createdAt, status: p.status };
    }

    let channel: Channel;
    if (p.kind === 'checkin' || p.kind === 'briefing' || p.kind === 'pace' || p.kind === 'review' || userInitiated) channel = 'card';
    else if (high) channel = 'push';
    else if (p.urgency === 'medium') channel = 'card';
    else channel = s.settings.proactivity === 'active' ? 'card' : 'hint';

    let note = '';
    const trigger: TriggerType | undefined = p.kind === 'proposal' ? p.trigger : undefined;
    const dismissals = trigger ? (next.learning.dismissals[trigger] ?? 0) : 0;
    if (trigger && channel === 'card' && !high && !userInitiated && dismissals >= 2) {
      channel = 'hint';
      note = ' (kept quiet because you dismissed similar ones)';
    }

    const shown: Prompt = { ...p, status: 'shown', channel, shownAt: now, heldReason: undefined };
    next = replacePrompt(next, shown);
    if (isSpaced(shown)) recent += 1;
    if (counted) {
      shownToday += 1;
      next = { ...next, promptsShown: { ...next.promptsShown, [today]: shownToday } };
    }
    if (counted || p.kind === 'checkin') {
      const text =
        busy.busy && high
          ? `Showed ${promptPhrase(shown)}${CHANNEL_NOTE[channel]} even though ${pastReason(busy.reason ?? 'you were busy')}: the deadline is less than a day away.`
          : `Showed ${promptPhrase(shown)}${CHANNEL_NOTE[channel]} ${breakpointReason(next, now)}${note}.`;
      next = addDecision(next, text, 'shown');
    }
    next = addLog(next, 'prompt_shown', {
      id: p.id,
      kind: p.kind,
      trigger,
      urgency: p.urgency,
      channel,
      waitedMin: Math.round((now - p.createdAt) / MIN),
    });
    if (channel === 'push' && next.settings.notifications) {
      next = { ...next, outbox: [...next.outbox, { id: uid('ntf'), title: 'StudyBud', body: 'title' in shown ? shown.title : 'You have an update' }] };
    }
  }

  for (const [reason, labels] of newlyHeld) {
    const what = labels.length === 1 ? `a ${labels[0].toLowerCase()}` : `${labels.length} updates`;
    next = addDecision(next, `Waited with ${what}: ${pastReason(reason)}.`, 'held');
  }
  return next;
}

/** The student tapped "Show now": everything held back is shown at once, as cards. */
export function releaseHeld(s: AppState, now: number): AppState {
  const held = s.prompts.filter((p) => p.status === 'pending' && p.heldReason).length;
  if (!held) return s;
  const next = deliver({ ...s, now }, now, true);
  return addDecision(next, `Showed ${held === 1 ? 'a waiting update' : `${held} waiting updates`} early because you tapped Show now.`, 'info');
}

function expire(s: AppState, now: number): AppState {
  let next = s;
  for (const p of s.prompts) {
    if (p.status !== 'shown' || !p.shownAt) continue;
    const limit = p.kind === 'briefing' ? (dayKey(now) !== p.day ? 0 : Infinity) : (p.kind === 'checkin' ? 36 : 24) * HOUR;
    if (now - p.shownAt < limit) continue;
    next = replacePrompt(next, { ...p, status: 'expired' });
    next = markHandled(next, p.keys, now);
    next = addLog(next, 'prompt_ignored', { id: p.id, kind: p.kind });
  }
  // Keep the prompt list short: drop old finished prompts.
  if (next.prompts.length > 120) {
    const cutoff = now - 7 * DAY;
    next = { ...next, prompts: next.prompts.filter((p) => isActive(p) || p.createdAt > cutoff) };
  }
  return next;
}
