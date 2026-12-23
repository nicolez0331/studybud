// What the student does: accept / edit / dismiss / snooze suggestions, answer check-ins, add and
// edit tasks and events, focus sessions, undo. All functions are pure (state in, state out).

import type {
  AppState,
  CalEvent,
  Change,
  EventKind,
  InsightAction,
  InsightPrompt,
  OverloadPrompt,
  Prompt,
  ProposalPrompt,
  Reflection,
  Settings,
  Task,
  TaskKind,
  TaskStep,
  TriggerType,
} from '../types';
import { breakdown, rescaleSteps } from './breakdown';
import { addToast, isActive, markHandled, recordBlockResult, replacePrompt, type BlockResult } from './blocks';
import { extensionEmail } from './email';
import { forecastTasks } from './forecast';
import { uid } from './ids';
import { DEFAULT_ESTIMATE, detectKind } from './kinds';
import { addDecision, addLog } from './log';
import { applyPace, learnPace, paceFor } from './pace';
import { deficitMin, planAll, planRecovery, planStretch, planTask, relabelBlocks, type PlanResult } from './planner';
import { addDays, atMinutes, ceilTo, DAY, durMin, fmtDuration, fmtTime, HOUR, MIN, minutesOfDay, pad, startOfDay, startOfWeek, weekKey, WEEKDAYS as WEEKDAY_SHORT } from './time';

// ───────────────────────────── Proposals ─────────────────────────────

function pushUndo(s: AppState, label: string, taskIds: string[], prompt?: Prompt): AppState {
  const snap = { at: s.now, label, events: s.events, tasks: s.tasks, taskIds, ...(prompt ? { prompt, handled: s.handled } : {}) };
  return { ...s, undo: [...s.undo, snap].slice(-10) };
}

/** Apply proposal changes. A skipped session keeps its history; the new session is a new block. */
export function applyChanges(s: AppState, changes: Change[], now: number, removeIds: string[] = []): AppState {
  const remove = new Set(removeIds);
  const events: CalEvent[] = s.events.filter((e) => !remove.has(e.id)).map((e) => ({ ...e }));
  const byId = new Map(events.map((e) => [e.id, e]));
  for (const c of changes) {
    if (c.type === 'remove' && c.eventId) {
      const i = events.findIndex((e) => e.id === c.eventId);
      if (i >= 0) events.splice(i, 1);
      continue;
    }
    if (!c.after) continue;
    if (c.type === 'move' && c.eventId) {
      const e = byId.get(c.eventId);
      if (!e) continue;
      if (e.kind === 'study' && (e.status === 'skipped' || e.status === 'partial')) {
        const id = uid('blk');
        events.push({ ...e, id, start: c.after.start, end: c.after.end, status: 'planned', doneFraction: undefined, rescheduledTo: undefined, source: 'ai' });
        e.rescheduledTo = id;
      } else {
        e.start = c.after.start;
        e.end = c.after.end;
        if (e.kind === 'study') e.status = 'planned';
        e.source = 'ai';
      }
    } else if (c.type === 'add' && c.taskId) {
      events.push({ id: uid('blk'), title: c.title, kind: 'study', start: c.after.start, end: c.after.end, taskId: c.taskId, status: 'planned', source: 'ai' });
    }
  }
  events.sort((a, b) => a.start - b.start);
  return { ...s, events: relabelBlocks(events, s.tasks, now) };
}

export function proposalFrom(plan: PlanResult, now: number, userInitiated: boolean, sig = `user:${now}`): ProposalPrompt {
  return {
    kind: 'proposal',
    id: uid('prp'),
    createdAt: now,
    status: 'pending',
    urgency: plan.urgency,
    keys: plan.keys,
    taskIds: [...new Set([...plan.outcomes.map((o) => o.taskId), ...plan.changes.map((c) => c.taskId).filter((x): x is string => Boolean(x))])],
    trigger: plan.triggers[0] ?? 'plan_request',
    triggers: plan.triggers,
    title: plan.title,
    changes: plan.changes,
    why: plan.why,
    outcomes: plan.outcomes,
    sig,
    userInitiated,
    removeIds: plan.removeIds,
    addEvent: plan.addEvent,
    breakdown: plan.breakdown,
  };
}

/** Add a suggestion the student asked for (replacing an older one about the same tasks). */
export function pushUserProposal(s: AppState, plan: PlanResult, now: number): { state: AppState; id: string } {
  const p = proposalFrom(plan, now, true);
  const prompts = s.prompts.map((x) =>
    x.kind === 'proposal' && x.userInitiated && isActive(x) && x.taskIds?.some((id) => p.taskIds?.includes(id)) ? { ...x, status: 'expired' as const } : x,
  );
  const next = addLog({ ...s, prompts: [...prompts, p] }, 'plan_requested', { id: p.id, kind: 'proposal', changes: plan.changes.length });
  return { state: next, id: p.id };
}

export function acceptProposal(s: AppState, id: string, now: number, edited?: Change[]): AppState {
  const p = s.prompts.find((x): x is ProposalPrompt => x.id === id && x.kind === 'proposal');
  if (!p || !isActive(p)) return s;
  const changes = edited ?? p.changes;
  const taskIds = [...new Set(changes.map((c) => c.taskId).filter((x): x is string => Boolean(x)))];
  let next = pushUndo(s, p.userInitiated ? p.title : 'Plan Recovery', taskIds, p);
  if (p.addEvent) {
    const e: CalEvent = { id: uid('ev'), title: p.addEvent.title, kind: 'personal', start: p.addEvent.start, end: p.addEvent.end, source: 'user' };
    next = { ...next, events: [...next.events, e] };
  }
  next = applyChanges(
    next,
    changes.filter((c) => !(p.addEvent && c.type === 'add' && !c.taskId)),
    now,
    p.removeIds,
  );
  next = replacePrompt(next, { ...p, status: edited ? 'edited' : 'accepted', respondedAt: now, changes });
  next = markHandled(next, p.keys, now, 0);
  // Removed sessions (sick day with no room) shouldn't immediately come back as "at risk".
  for (const taskId of taskIds) {
    const t = next.tasks.find((x) => x.id === taskId);
    if (t) next = markHandled(next, [`risk:${taskId}`], now, deficitMin(next.events, t));
  }

  const learning = {
    ...next.learning,
    dismissals: { ...next.learning.dismissals },
    accepts: { ...next.learning.accepts },
    preferredHours: { ...next.learning.preferredHours },
  };
  for (const t of p.triggers) {
    learning.dismissals[t] = 0;
    learning.accepts[t] = (learning.accepts[t] ?? 0) + 1;
  }
  const learnedHours: number[] = [];
  if (edited) {
    for (const c of edited) {
      const original = p.changes.find((o) => o.id === c.id);
      if (original?.after && c.after && original.after.start !== c.after.start) {
        const h = new Date(c.after.start).getHours();
        learning.preferredHours[h] = (learning.preferredHours[h] ?? 0) + 1;
        learnedHours.push(h);
      }
    }
  }
  next = { ...next, learning };
  for (const h of [...new Set(learnedHours)]) next = addDecision(next, `Learned from your edit: you like studying around ${pad(h)}:00, so future plans try that time first.`, 'learned');

  next = addLog(next, edited ? 'proposal_edited' : 'proposal_accepted', {
    id: p.id,
    kind: 'proposal',
    trigger: p.trigger,
    urgency: p.urgency,
    channel: p.channel,
    responseSec: p.shownAt ? Math.round((now - p.shownAt) / 1000) : null,
    changes: changes.filter((c) => c.type !== 'keep').length,
  });
  return addToast(next, edited ? 'Your version of the plan is saved' : p.userInitiated ? 'Added to your calendar' : 'Plan updated', 'undo');
}

export function dismissPrompt(s: AppState, id: string, now: number): AppState {
  const p = s.prompts.find((x) => x.id === id);
  if (!p || !isActive(p)) return s;
  let next = replacePrompt(s, { ...p, status: 'dismissed', respondedAt: now });
  next = markHandled(next, p.keys, now);
  for (const taskId of p.taskIds ?? []) {
    const t = next.tasks.find((x) => x.id === taskId);
    if (t) next = markHandled(next, [`risk:${taskId}`], now, deficitMin(next.events, t));
  }
  if (p.kind === 'overload') {
    const f = forecastTasks(next, now).get(p.taskId);
    next = markHandled(next, [`overload:${p.taskId}`], now, f?.shortMin ?? p.shortMin);
  }
  if (p.kind === 'insight') next = { ...next, learning: { ...next.learning, insightsAnswered: [...next.learning.insightsAnswered, p.insightId] } };
  if (p.kind === 'proposal' && !p.userInitiated) {
    const count = (next.learning.dismissals[p.trigger] ?? 0) + 1;
    next = { ...next, learning: { ...next.learning, dismissals: { ...next.learning.dismissals, [p.trigger]: count } } };
    if (count === 2) next = addDecision(next, 'You dismissed two similar suggestions in a row, so the next ones will come as quiet hints.', 'learned');
  }
  return addLog(next, 'prompt_dismissed', {
    id: p.id,
    kind: p.kind,
    trigger: p.kind === 'proposal' ? p.trigger : undefined,
    urgency: p.urgency,
    channel: p.channel,
    responseSec: p.shownAt ? Math.round((now - p.shownAt) / 1000) : null,
  });
}

export function snoozePrompt(s: AppState, id: string, now: number): AppState {
  const p = s.prompts.find((x) => x.id === id);
  if (!p) return s;
  const until = now + (p.kind === 'checkin' ? 1 : 2) * HOUR;
  let next = replacePrompt(s, { ...p, status: 'snoozed', snoozeUntil: until, heldReason: undefined });
  next = addDecision(next, `You asked to be reminded later. I’ll ask again after ${fmtTime(until)}, at the next free moment.`, 'info');
  return addLog(next, 'prompt_snoozed', { id: p.id, kind: p.kind, responseSec: p.shownAt ? Math.round((now - p.shownAt) / 1000) : null });
}

// ───────────────────────────── Check-ins and pace ─────────────────────────────

export function answerBlock(s: AppState, blockId: string, answer: BlockResult, fraction: number, now: number): AppState {
  const block = s.events.find((e) => e.id === blockId);
  if (!block) return s;
  const next = recordBlockResult(s, blockId, answer, fraction, now);
  return addLog(next, 'checkin_answered', { kind: 'checkin', block: block.title, answer, fraction: answer === 'partial' ? fraction : undefined });
}

/** The student says how long a finished task really took: the assistant learns their pace. */
export function answerPace(s: AppState, taskId: string, actualMin: number | null, now: number, promptId?: string): AppState {
  const task = s.tasks.find((t) => t.id === taskId);
  if (!task) return s;
  let next = s;
  if (promptId) {
    const p = next.prompts.find((x) => x.id === promptId);
    if (p) next = replacePrompt(next, { ...p, status: 'answered', respondedAt: now });
  }
  next = markHandled(next, [`pace:${taskId}`], now);
  if (actualMin === null) return next;
  const before = paceFor(next.learning, task.kind);
  next = {
    ...next,
    tasks: next.tasks.map((t) => (t.id === taskId ? { ...t, actualMin } : t)),
    learning: learnPace(next.learning, task.kind, task.estimateMin, actualMin),
  };
  const after = paceFor(next.learning, task.kind);
  next = addLog(next, 'pace_learned', { kind: task.kind, estimateMin: task.estimateMin, actualMin });
  const ratio = actualMin / task.estimateMin;
  // Be honest about when the answer starts to count: one answer alone doesn't change plans yet.
  const using = after.source !== 'none';
  const msg =
    ratio > 1.15
      ? `Thanks. ${task.title} took ${fmtDuration(actualMin)} instead of ${fmtDuration(task.estimateMin)}. ${using ? 'I’ll plan more time for work like this.' : 'After one more answer like this, I’ll plan more time for it.'}`
      : ratio < 0.85
        ? `Thanks. ${task.title} went faster than you expected. ${using ? 'I’ll plan a bit less time for work like this.' : 'After one more answer like this, I’ll plan a bit less.'}`
        : `Thanks. Your estimate for ${task.title} was spot on.`;
  if (after.source !== before.source || Math.abs(after.ratio - before.ratio) >= 0.05) next = addDecision(next, `Learned your pace: ${msg.replace(/^Thanks\. /, '')}`, 'learned');
  return addToast(next, msg);
}

// ───────────────────────────── Tasks ─────────────────────────────

export interface TaskInput {
  title: string;
  course?: string;
  kind?: TaskKind;
  due: number;
  /** The student's estimate; undefined = use the default for this kind of work. */
  estimateMin?: number;
  weight: number;
  usePace?: boolean;
  spaced?: boolean;
  steps?: { title: string; minutes: number }[];
  /** Who wrote `steps`. */
  stepsBy?: 'ai' | 'you';
}

export function newTask(s: AppState, input: TaskInput, now: number): Task {
  const kind = input.kind ?? detectKind(input.title);
  const estimateMin = Math.max(15, Math.round(input.estimateMin ?? DEFAULT_ESTIMATE[kind]));
  const pace = input.usePace === false ? { ratio: 1 } : paceFor(s.learning, kind);
  const effortMin = applyPace(estimateMin, pace.ratio);
  const steps: TaskStep[] = input.steps?.length
    ? rescaleSteps(
        input.steps.map((x) => ({ id: uid('step'), title: x.title, minutes: Math.max(5, Math.round(x.minutes)) })),
        effortMin,
      )
    : breakdown(kind, effortMin, input.title);
  return {
    id: uid('task'),
    title: input.title.trim() || 'New task',
    course: input.course?.trim() || undefined,
    kind,
    due: input.due,
    estimateMin,
    effortMin,
    paceRatio: effortMin / estimateMin,
    weight: input.weight,
    steps,
    stepsBy: input.steps?.length ? (input.stepsBy ?? 'you') : 'template',
    doneMin: 0,
    createdAt: now,
    spaced: kind === 'exam' ? input.spaced !== false : undefined,
  };
}

/** Ask for a plan for one task (the "Plan it" button, a new task, chat). */
export function requestPlan(s: AppState, taskId: string, now: number): { state: AppState; id?: string } {
  const task = s.tasks.find((t) => t.id === taskId);
  if (!task) return { state: s };
  const plan = planTask(s, task, now);
  if (!plan || !plan.changes.length) {
    return { state: addToast(s, plan ? plan.why : `${task.title} already has enough time planned.`) };
  }
  return pushUserProposal(s, plan, now);
}

export function addTask(s: AppState, input: TaskInput, now: number, source: string, plan: boolean): { state: AppState; task: Task; promptId?: string } {
  const task = newTask(s, input, now);
  let next: AppState = { ...s, tasks: [...s.tasks, task] };
  next = addLog(next, 'task_added', { source, task: task.title, kind: task.kind, dueInH: Math.round((task.due - now) / HOUR), estimateMin: task.estimateMin, effortMin: task.effortMin });
  if (!plan) return { state: next, task };
  const r = requestPlan(next, task.id, now);
  return { state: r.state, task, promptId: r.id };
}

export function updateTask(s: AppState, id: string, patch: Partial<TaskInput>, now: number): AppState {
  const tasks = s.tasks.map((t) => {
    if (t.id !== id) return t;
    const kind = patch.kind ?? t.kind;
    const estimateMin = patch.estimateMin !== undefined ? Math.max(15, Math.round(patch.estimateMin)) : t.estimateMin;
    const ratio = patch.usePace === false ? 1 : patch.usePace === true || patch.estimateMin !== undefined || patch.kind ? paceFor(s.learning, kind).ratio : t.paceRatio;
    const effortMin = patch.estimateMin !== undefined || patch.kind || patch.usePace !== undefined ? applyPace(estimateMin, ratio) : t.effortMin;
    const named = patch.steps?.length ? patch.steps.map((x) => ({ id: uid('step'), title: x.title, minutes: Math.max(5, Math.round(x.minutes)) })) : undefined;
    const steps = named
      ? rescaleSteps(named, effortMin)
      : effortMin !== t.effortMin || patch.kind
        ? t.doneMin === 0 && t.stepsBy !== 'ai' && t.stepsBy !== 'you'
          ? breakdown(kind, effortMin, patch.title ?? t.title)
          : rescaleSteps(t.steps, effortMin)
        : t.steps;
    return {
      ...t,
      title: patch.title?.trim() || t.title,
      course: patch.course !== undefined ? patch.course.trim() || undefined : t.course,
      kind,
      due: patch.due ?? t.due,
      weight: patch.weight ?? t.weight,
      estimateMin,
      effortMin,
      paceRatio: effortMin / estimateMin,
      steps,
      stepsBy: named ? (patch.stepsBy ?? 'you') : t.stepsBy,
      spaced: kind === 'exam' ? (patch.spaced ?? t.spaced ?? true) : undefined,
    };
  });
  const next = { ...s, tasks, events: relabelBlocks(s.events, tasks, now) };
  return addLog(next, 'task_edited', { task: tasks.find((t) => t.id === id)?.title });
}

/** The student (or the AI) renamed or resized a task's steps: save them and offer a fresh breakdown. */
export function setTaskSteps(s: AppState, taskId: string, steps: { title: string; minutes: number }[], now: number, by: 'ai' | 'you' = 'you'): { state: AppState; id?: string } {
  const task = s.tasks.find((t) => t.id === taskId);
  const clean = steps.filter((x) => x.title.trim() && x.minutes > 0).map((x) => ({ id: uid('step'), title: x.title.trim(), minutes: Math.max(5, Math.round(x.minutes / 5) * 5) }));
  if (!task || !clean.length) return { state: s };
  const total = clean.reduce((m, x) => m + x.minutes, 0);
  const effortMin = Math.max(task.doneMin + 5, total);
  let next: AppState = {
    ...s,
    tasks: s.tasks.map((t) => (t.id === taskId ? { ...t, steps: clean, stepsBy: by, effortMin, paceRatio: effortMin / t.estimateMin } : t)),
  };
  // Sessions planned for the old steps make way for the new breakdown (only future, unpinned ones).
  next = { ...next, events: next.events.filter((e) => !(e.taskId === taskId && e.kind === 'study' && e.status === 'planned' && e.start > now && !e.protected)) };
  next = { ...next, events: relabelBlocks(next.events, next.tasks, now) };
  next = addLog(next, 'steps_changed', { task: task.title, steps: clean.length, by, minutes: total });
  return requestPlan(next, taskId, now);
}

export function deleteTask(s: AppState, id: string, now: number): AppState {
  const task = s.tasks.find((t) => t.id === id);
  if (!task) return s;
  let next: AppState = pushUndo(s, `Delete ${task.title}`, []);
  next = {
    ...next,
    tasks: next.tasks.filter((t) => t.id !== id),
    events: next.events.filter((e) => !(e.taskId === id && e.status === 'planned' && e.end > now)),
    prompts: next.prompts.map((p) => (isActive(p) && p.taskIds?.includes(id) ? { ...p, status: 'expired' as const } : p)),
  };
  return addToast(addLog(next, 'task_deleted', { task: task.title }), `Deleted ${task.title}`, 'undo');
}

/** Mark a task done. With actualMin the assistant learns the student's pace right away. */
export function completeTask(s: AppState, id: string, now: number, actualMin?: number): AppState {
  const task = s.tasks.find((t) => t.id === id);
  if (!task) return s;
  let next: AppState = {
    ...s,
    tasks: s.tasks.map((t) => (t.id === id ? { ...t, completedAt: now } : t)),
    events: s.events.filter((e) => !(e.taskId === id && e.status === 'planned' && e.start > now)),
    prompts: s.prompts.map((p) => (isActive(p) && p.kind !== 'pace' && p.taskIds?.length === 1 && p.taskIds[0] === id ? { ...p, status: 'expired' as const } : p)),
  };
  next = addLog(next, 'task_completed', { task: task.title });
  if (actualMin !== undefined) return answerPace(next, id, actualMin, now);
  return addToast(next, `${task.title} is done. Nice work!`);
}

export function reopenTask(s: AppState, id: string): AppState {
  return { ...s, tasks: s.tasks.map((t) => (t.id === id ? { ...t, completedAt: undefined } : t)) };
}

/** "This needs more time": add work and offer a plan for it right away. */
export function addMoreTime(s: AppState, id: string, minutes: number, now: number): { state: AppState; id?: string } {
  const task = s.tasks.find((t) => t.id === id);
  if (!task) return { state: s };
  const effortMin = task.effortMin + minutes;
  let next: AppState = {
    ...s,
    tasks: s.tasks.map((t) => (t.id === id ? { ...t, effortMin, completedAt: undefined, steps: rescaleSteps(t.steps, effortMin) } : t)),
  };
  next = addLog(next, 'more_time', { task: task.title, minutes });
  const r = requestPlan(next, id, now);
  return { state: addToast(r.state, `Added ${fmtDuration(minutes)} to ${task.title}`), id: r.id };
}

export function planWeek(s: AppState, now: number): { state: AppState; id?: string } {
  const plan = planAll(s, now);
  if (!plan || !plan.changes.some((c) => c.type !== 'keep')) return { state: addToast(s, 'Everything already has time planned.') };
  return pushUserProposal(s, { ...plan, triggers: ['plan_request'] }, now);
}

// ───────────────────────────── Overload options ─────────────────────────────

export function overloadAction(s: AppState, promptId: string, option: 'stretch' | 'scope' | 'email', now: number): AppState {
  const p = s.prompts.find((x): x is OverloadPrompt => x.id === promptId && x.kind === 'overload');
  if (!p) return s;
  const task = s.tasks.find((t) => t.id === p.taskId);
  if (!task) return s;
  let next = s;
  if (option === 'stretch') {
    const plan = planStretch(next, task, now);
    if (!plan) return addToast(next, 'Even longer days don’t add free time before this deadline. Try asking for an extension.');
    next = pushUserProposal(next, plan, now).state;
    next = replacePrompt(next, { ...p, status: 'answered', respondedAt: now });
  } else if (option === 'scope') {
    const covered = task.effortMin - deficitMin(next.events, task);
    const effortMin = Math.max(task.doneMin, covered);
    next = {
      ...next,
      tasks: next.tasks.map((t) => (t.id === task.id ? { ...t, effortMin, steps: rescaleSteps(t.steps, Math.max(15, effortMin)) } : t)),
    };
    next = replacePrompt(next, { ...p, status: 'answered', respondedAt: now });
    next = addToast(next, `Planned the ${fmtDuration(effortMin)} that fit. Focus on the parts that count most.`, 'undo');
  } else {
    const draft = extensionEmail(task, next.settings.name, p.shortMin, now);
    next = addChat(next, {
      role: 'assistant',
      text: `Here’s a draft for asking about more time for ${task.title}. Asking early, with a concrete new date, works best. Edit it before sending.`,
      email: draft,
    });
    next = replacePrompt(next, { ...p, status: 'answered', respondedAt: now });
  }
  next = markHandled(next, [`overload:${task.id}`], now, p.shortMin);
  return addLog(next, 'overload_option', { id: p.id, kind: 'overload', option, task: task.title });
}

// ───────────────────────────── Insights, briefing, review ─────────────────────────────

export function acceptInsight(s: AppState, promptId: string, now: number): AppState {
  const p = s.prompts.find((x): x is InsightPrompt => x.id === promptId && x.kind === 'insight');
  if (!p) return s;
  return applyInsight(replacePrompt(s, { ...p, status: 'accepted', respondedAt: now }), { id: p.insightId, title: p.title, action: p.action, actionLabel: p.actionLabel }, now);
}

/** Turn a pattern the student confirmed into a planning rule, and move sessions that now break it. */
export function applyInsight(s: AppState, insight: { id: string; title: string; action?: InsightAction; actionLabel?: string }, now: number): AppState {
  let settings: Settings = s.settings;
  const a = insight.action;
  if (a?.type === 'block') settings = { ...settings, blockedTimes: [...settings.blockedTimes, { id: uid('blkt'), label: a.label, days: a.days, startMin: a.startMin, endMin: a.endMin }] };
  if (a?.type === 'day-end') settings = { ...settings, dayEndMin: a.minutes };
  if (a?.type === 'peak') settings = { ...settings, peak: a.peak };
  let next: AppState = {
    ...s,
    settings,
    learning: { ...s.learning, insightsAnswered: [...new Set([...s.learning.insightsAnswered, insight.id])] },
    prompts: s.prompts.map((x) => (x.kind === 'insight' && x.insightId === insight.id && isActive(x) ? { ...x, status: 'accepted' as const, respondedAt: now } : x)),
  };
  next = addDecision(next, `Changed your plan settings after a pattern you confirmed: ${insight.actionLabel ?? insight.title}.`, 'learned');
  // Sessions already planned in the newly freed time get a new place (as a suggestion).
  const outside = (e: CalEvent): boolean => {
    if (a?.type === 'day-end') return minutesOfDay(e.end) > a.minutes || startOfDay(e.end) > startOfDay(e.start);
    if (a?.type === 'block') {
      const d = new Date(e.start).getDay();
      return a.days.includes(d) && minutesOfDay(e.start) < a.endMin && minutesOfDay(e.end) > a.startMin;
    }
    return false;
  };
  const affected = next.events.filter((e) => e.kind === 'study' && e.status === 'planned' && e.start > now && !e.protected && outside(e));
  if (affected.length) {
    const plan = planRecovery(next, now, [], [], {
      forced: affected.map((block) => ({ block, reason: 'outside your new study times' })),
      situation: `${affected.length} planned session${affected.length === 1 ? ' is' : 's are'} in that time. Here’s where ${affected.length === 1 ? 'it goes' : 'they go'} instead.`,
    });
    if (plan) next = pushUserProposal(next, plan, now).state;
  }
  return addToast(addLog(next, 'insight_accepted', { kind: 'insight', insight: insight.id }), 'Done. Future plans follow this.');
}

export function answerReview(s: AppState, promptId: string, mood: Reflection['mood'], now: number): AppState {
  const p = s.prompts.find((x) => x.id === promptId);
  if (!p) return s;
  const week = p.kind === 'review' ? p.week : weekKey(now);
  let next: AppState = { ...s, reflections: [...s.reflections.filter((r) => r.week !== week), { week, mood, at: now }] };
  next = replacePrompt(next, { ...p, status: 'answered', respondedAt: now });
  return addToast(addLog(next, 'week_reflection', { mood }), mood === 'rough' ? 'Thanks for telling me. Next week’s plan will leave more room.' : 'Thanks! Noted.');
}

// ───────────────────────────── Calendar ─────────────────────────────

export interface EventInput {
  title: string;
  kind: EventKind;
  start: number;
  end: number;
  location?: string;
  repeatDays?: number[];
  weeks?: number;
  taskId?: string;
}

export function addEvent(s: AppState, input: EventInput, now: number): AppState {
  const make = (start: number, end: number, extra: Partial<CalEvent> = {}): CalEvent => ({
    id: uid(input.kind === 'study' ? 'blk' : 'ev'),
    title: input.title.trim() || 'Event',
    kind: input.kind,
    start,
    end,
    location: input.location?.trim() || undefined,
    taskId: input.kind === 'study' ? input.taskId : undefined,
    status: input.kind === 'study' ? 'planned' : undefined,
    source: 'user',
    ...extra,
  });
  const created: CalEvent[] = [];
  const weeks = input.weeks ?? 1;
  if (input.repeatDays?.length && weeks > 1) {
    const seriesId = uid('ser');
    const startMin = minutesOfDay(input.start);
    const lengthMin = Math.max(5, durMin(input.start, input.end));
    const firstDay = startOfDay(input.start);
    const week0 = startOfWeek(input.start);
    for (let w = 0; w < weeks; w++) {
      for (const d of input.repeatDays) {
        const day = addDays(week0, w * 7 + ((d + 6) % 7));
        if (day < firstDay) continue;
        const start = atMinutes(day, startMin);
        created.push(make(start, start + lengthMin * MIN, { seriesId, repeatDays: input.repeatDays }));
      }
    }
  } else {
    created.push(make(input.start, input.end));
  }
  const events = [...s.events, ...created].sort((a, b) => a.start - b.start);
  const next = { ...s, events: relabelBlocks(events, s.tasks, now) };
  return addLog(next, 'event_added', { title: input.title, kind: input.kind, instances: created.length });
}

export function importEvents(s: AppState, events: CalEvent[], now: number): AppState {
  const existing = new Set(s.events.map((e) => `${e.title}|${e.start}`));
  const fresh = events.filter((e) => !existing.has(`${e.title}|${e.start}`));
  let next = pushUndo(s, 'Calendar import', []);
  next = { ...next, events: relabelBlocks([...next.events, ...fresh].sort((a, b) => a.start - b.start), next.tasks, now) };
  next = addLog(next, 'calendar_imported', { events: fresh.length });
  return addToast(next, fresh.length ? `Imported ${fresh.length} event${fresh.length === 1 ? '' : 's'}` : 'Nothing new to import', fresh.length ? 'undo' : undefined);
}

export type EventPatch = Partial<Pick<CalEvent, 'title' | 'kind' | 'start' | 'end' | 'location' | 'protected'>>;

export function updateEvent(s: AppState, id: string, patch: EventPatch, scope: 'one' | 'series', now: number): AppState {
  const ev = s.events.find((e) => e.id === id);
  if (!ev) return s;
  let events: CalEvent[];
  if (scope === 'series' && ev.seriesId) {
    const startShift = patch.start !== undefined ? (minutesOfDay(patch.start) - minutesOfDay(ev.start)) * MIN : 0;
    const endShift = patch.end !== undefined ? (minutesOfDay(patch.end) - minutesOfDay(ev.end)) * MIN : 0;
    events = s.events.map((e) =>
      e.seriesId === ev.seriesId && e.start >= startOfDay(ev.start)
        ? { ...e, title: patch.title ?? e.title, kind: patch.kind ?? e.kind, location: patch.location ?? e.location, start: e.start + startShift, end: e.end + endShift }
        : e,
    );
  } else {
    events = s.events.map((e) => (e.id === id ? { ...e, ...patch, source: e.kind === 'study' ? e.source : ('user' as const) } : e));
  }
  events.sort((a, b) => a.start - b.start);
  const next = { ...s, events: relabelBlocks(events, s.tasks, now) };
  return addLog(next, 'event_edited', { title: patch.title ?? ev.title, kind: ev.kind, scope });
}

/** Drag and drop in the week: one event or session to a new time. A session that already ended
 *  (missed or partly done) keeps its history and a new session is planned at the new time. */
export function moveEvent(s: AppState, id: string, start: number, end: number, now: number): AppState {
  const ev = s.events.find((e) => e.id === id);
  if (!ev || end <= start || (ev.start === start && ev.end === end)) return s;
  let next = pushUndo(s, `Move ${ev.title}`, ev.taskId ? [ev.taskId] : []);
  const past = ev.kind === 'study' && ev.end <= now && ev.status !== 'done';
  let events: CalEvent[];
  if (past) {
    const newId = uid('blk');
    events = next.events.map((e) => (e.id === id ? { ...e, status: e.status === 'partial' ? ('partial' as const) : ('skipped' as const), rescheduledTo: newId } : e));
    events.push({ ...ev, id: newId, start, end, status: 'planned', doneFraction: undefined, rescheduledTo: undefined, source: 'user' });
  } else {
    events = next.events.map((e) => (e.id === id ? { ...e, start, end, source: e.kind === 'study' ? ('user' as const) : e.source } : e));
  }
  events.sort((a, b) => a.start - b.start);
  next = { ...next, events: relabelBlocks(events, next.tasks, now) };
  // A session the student moved by hand teaches the assistant which hours they like.
  if (ev.kind === 'study') {
    const h = new Date(start).getHours();
    next = { ...next, learning: { ...next.learning, preferredHours: { ...next.learning.preferredHours, [h]: (next.learning.preferredHours[h] ?? 0) + 1 } } };
    const task = ev.taskId ? next.tasks.find((t) => t.id === ev.taskId) : undefined;
    if (task) next = markHandled(next, [`risk:${task.id}`], now, deficitMin(next.events, task));
  }
  const clash = next.events.find((e) => e.id !== id && (e.kind === 'class' || e.kind === 'exam' || e.kind === 'meeting') && e.start < end && start < e.end);
  next = addLog(next, 'event_moved', { title: ev.title, kind: ev.kind, by: 'drag', minutesMoved: Math.round((start - ev.start) / MIN), past });
  const where = `${WEEKDAY_SHORT[new Date(start).getDay()]} ${fmtTime(start)}`;
  return addToast(next, clash ? `Moved ${ev.title} to ${where}. It overlaps ${clash.title}.` : `Moved ${ev.title} to ${where}${ev.seriesId ? ' (this week only)' : ''}`, 'undo');
}

export function deleteEvent(s: AppState, id: string, scope: 'one' | 'series', now: number): AppState {
  const ev = s.events.find((e) => e.id === id);
  if (!ev) return s;
  const removeSeries = scope === 'series' && ev.seriesId;
  let next: AppState = pushUndo(s, `Delete ${ev.title}`, []);
  next = { ...next, events: next.events.filter((e) => (removeSeries ? !(e.seriesId === ev.seriesId && e.start >= ev.start) : e.id !== id)) };
  // A canceled class or meeting soon is an opportunity the assistant may point out.
  if (ev.kind !== 'study' && !removeSeries && ev.start > now && ev.start - now < 3 * DAY) {
    next = { ...next, freed: [...next.freed.filter((f) => f.end > now), { eventId: ev.id, title: ev.title, start: ev.start, end: ev.end, at: now }] };
  }
  // The student removed a study block on purpose: don't nag about it right away.
  if (ev.kind === 'study' && ev.taskId) {
    const t = next.tasks.find((x) => x.id === ev.taskId);
    if (t) next = markHandled(next, [`risk:${t.id}`], now, deficitMin(next.events, t));
  }
  next = { ...next, events: relabelBlocks(next.events, next.tasks, now) };
  return addToast(addLog(next, 'event_deleted', { title: ev.title, kind: ev.kind, scope }), `Deleted ${ev.title}`, 'undo');
}

// ───────────────────────────── Focus ─────────────────────────────

export function startFocus(s: AppState, now: number, title: string, minutes: number, blockId?: string, taskId?: string): AppState {
  const end = now + minutes * MIN;
  let next: AppState = { ...s, focus: { blockId, taskId, title, start: now, end } };
  next = addDecision(next, `You started a focus timer, so suggestions waited until ${fmtTime(end)}.`, 'info');
  return addLog(next, 'focus_started', { title, minutes, blockId });
}

export function pauseFocus(s: AppState, now: number): AppState {
  if (!s.focus || s.focus.pausedAt || now >= s.focus.end) return s;
  return addLog({ ...s, focus: { ...s.focus, pausedAt: now } }, 'focus_paused', { title: s.focus.title, leftMin: Math.round((s.focus.end - now) / MIN) });
}

/** The pause doesn't count: the timer (and its session in the calendar) end that much later. */
export function resumeFocus(s: AppState, now: number): AppState {
  const f = s.focus;
  if (!f?.pausedAt) return s;
  const shift = Math.max(0, now - f.pausedAt);
  const end = f.end + shift;
  const events = f.blockId ? s.events.map((e) => (e.id === f.blockId ? { ...e, end: Math.max(e.end, end) } : e)) : s.events;
  return addLog({ ...s, events, focus: { ...f, end, pausedAt: undefined } }, 'focus_resumed', { title: f.title, pausedMin: Math.round(shift / MIN) });
}

/** The timer ran out and the student says how it went. */
export function finishFocusNow(s: AppState, now: number, answer: 'done' | 'partial', fraction = 0.5): AppState {
  const f = s.focus;
  if (!f) return s;
  let next: AppState = { ...s, focus: undefined };
  if (f.blockId) {
    next = recordBlockResult(next, f.blockId, answer, answer === 'partial' ? fraction : 1, now);
  }
  next = addLog(next, 'focus_completed', { blockId: f.blockId, minutes: durMin(f.start, Math.min(now, f.end)), answer });
  // Finishing the last session finishes the task, which already says so.
  const finished = f.taskId && next.tasks.find((t) => t.id === f.taskId)?.completedAt && !s.tasks.find((t) => t.id === f.taskId)?.completedAt;
  if (finished) return next;
  return addToast(next, answer === 'done' ? `Nice work: ${f.title}` : `Saved: ${f.title}, partly done`);
}

/** "Start now" from the Today card: a session from now, in the calendar, with focus on. */
export function startNow(s: AppState, taskId: string, minutes: number, now: number, pullBlockId?: string): AppState {
  const task = s.tasks.find((t) => t.id === taskId);
  if (!task) return s;
  const start = Math.floor(now / MIN) * MIN;
  let next = s;
  let blockId: string;
  if (pullBlockId) {
    blockId = pullBlockId;
    const b = next.events.find((e) => e.id === pullBlockId);
    const len = b ? durMin(b.start, b.end) : minutes;
    next = { ...next, events: next.events.map((e) => (e.id === pullBlockId ? { ...e, start, end: start + len * MIN, source: 'user' as const } : e)) };
    minutes = len;
  } else {
    blockId = uid('blk');
    const len = Math.max(15, Math.round(minutes / 5) * 5);
    next = { ...next, events: [...next.events, { id: blockId, title: task.title, kind: 'study' as const, start, end: start + len * MIN, taskId, status: 'planned' as const, source: 'user' as const }] };
    minutes = len;
  }
  next = { ...next, events: relabelBlocks(next.events.sort((a, b) => a.start - b.start), next.tasks, now) };
  const title = next.events.find((e) => e.id === blockId)?.title ?? task.title;
  return startFocus(next, now, title, minutes, blockId, taskId);
}

export function extendFocus(s: AppState, minutes: number, now = s.now): AppState {
  if (!s.focus) return s;
  // After the timer ran out, "+10 min" means ten more minutes from now.
  const end = (s.focus.pausedAt ? s.focus.end : Math.max(s.focus.end, now)) + minutes * MIN;
  const events = s.focus.blockId ? s.events.map((e) => (e.id === s.focus!.blockId ? { ...e, end: Math.max(e.end, end) } : e)) : s.events;
  return { ...s, events, focus: { ...s.focus, end } };
}

export function stopFocus(s: AppState, now: number): AppState {
  const f = s.focus;
  if (!f) return s;
  const planned = Math.max(1, durMin(f.start, f.end));
  const elapsed = Math.max(0, Math.min(planned, durMin(f.start, f.pausedAt ?? now)));
  const fraction = elapsed / planned;
  let next: AppState = { ...s, focus: undefined };
  if (f.blockId) {
    // The session ends now: shorten the block so the calendar shows what really happened.
    if (fraction >= 0.9) next = recordBlockResult(next, f.blockId, 'done', 1, now);
    else if (fraction >= 0.1) next = recordBlockResult(next, f.blockId, 'partial', Math.round(fraction * 20) / 20, now);
  }
  next = addLog(next, 'focus_stopped', { title: f.title, minutes: elapsed, plannedMin: planned });
  return addToast(next, elapsed >= 1 ? `Focus session ended after ${fmtDuration(elapsed)}` : 'Focus session canceled');
}

// ───────────────────────────── Chat, settings, undo ─────────────────────────────

export function addChat(s: AppState, msg: Omit<AppState['chat'][number], 'id' | 'at'>): AppState {
  return { ...s, chat: [...s.chat, { ...msg, id: uid('msg'), at: s.now }].slice(-40) };
}

export function updateSettings(s: AppState, patch: Partial<Settings>): AppState {
  return addLog({ ...s, settings: { ...s.settings, ...patch } }, 'settings_changed', { ...patch });
}

export function undoLast(s: AppState, now: number): AppState {
  const snap = s.undo[s.undo.length - 1];
  if (!snap) return s;
  let next: AppState = { ...s, events: snap.events, tasks: snap.tasks, undo: s.undo.slice(0, -1) };
  if (snap.prompt) {
    // The suggestion comes back, so the student can edit it or decide later instead.
    next = replacePrompt({ ...next, handled: snap.handled ?? next.handled }, snap.prompt);
  } else {
    for (const taskId of snap.taskIds) {
      const t = next.tasks.find((x) => x.id === taskId);
      if (t) next = markHandled(next, [`risk:${taskId}`], now, deficitMin(next.events, t));
    }
  }
  next = addLog(next, 'undo', { label: snap.label });
  return addToast(next, `Undone: ${snap.label}`);
}

export function triggerOf(p: Prompt): TriggerType | undefined {
  return p.kind === 'proposal' ? p.trigger : undefined;
}

/** Round "now" for new events in editors. */
export function nextQuarter(now: number): number {
  return ceilTo(now, 15);
}
