// The conversational side of the assistant: the student says what's going on in plain words,
// and gets an answer plus, where it helps, a ready plan to approve.
//
// Two ways in, one way through: the built-in rules (intents.ts) or an AI model (agent.ts) decide
// WHAT the student wants; runIntent() does it with the planning engine, so every plan is checked
// against the calendar the same way and nothing changes without the student's OK.

import type { AppState, EmailDraft, Task } from '../types';
import { addChat, addMoreTime, addEvent, addTask, completeTask, planWeek, pushUserProposal, updateSettings, type TaskInput } from './actions';
import { extensionEmail } from './email';
import { forecastTasks, summarize } from './forecast';
import { matchTask, understand, type Intent } from './intents';
import { DEFAULT_ESTIMATE, KIND_PLURAL } from './kinds';
import { nowInfo } from './nextAction';
import { paceFor, paceSentence } from './pace';
import { parseQuickAdd, type ParseResult } from './parser';
import { planBusy, planDayOff, planWindow } from './planner';
import { sortByPriority } from './priority';
import { addDays, durMin, fmtDayTime, fmtDue, fmtDuration, fmtHours, fmtTime, startOfWeek, WEEKDAYS } from './time';

export const EXAMPLES = ['What should I do now?', 'I’m sick today', 'Busy tonight', 'Essay due Friday, about 4 h', 'How’s my week?'];

const HELP =
  'Tell me what’s going on and I’ll adjust your plan. For example: a new deadline (“Lab report due Thu, 3 h”), a change (“I’m sick today”, “busy Friday evening”), free time (“I have 2 hours now”), or a question (“What should I do now?”).';

export function openTasks(s: AppState, now: number): Task[] {
  return s.tasks.filter((t) => !t.completedAt && t.due > now - 86_400_000);
}

/** What one request did: a full sentence (rule replies), a short note (under an AI reply) and any card. */
export interface Outcome {
  state: AppState;
  text: string;
  note?: string;
  promptId?: string;
  email?: EmailDraft;
  suggestions?: string[];
}

/** A new task from the chat (rules or AI), with its plan. */
export function addTaskFromChat(s: AppState, input: TaskInput & { effortGuessed?: boolean }, now: number): Outcome {
  const kind = input.kind ?? 'other';
  const pace = paceFor(s.learning, kind);
  const r = addTask(s, input, now, 'chat', true);
  const task = r.task;
  const estimateNote = input.effortGuessed
    ? `You didn’t say how long it takes, so I assumed ${fmtHours(DEFAULT_ESTIMATE[task.kind])} for ${KIND_PLURAL[task.kind]}${task.effortMin !== task.estimateMin ? ` (${fmtHours(task.effortMin)} with your usual pace)` : ''}.`
    : task.effortMin !== task.estimateMin
      ? `You said ${fmtHours(task.estimateMin)}. ${paceSentence(task.kind, pace) ?? ''} So I planned ${fmtHours(task.effortMin)}.`
      : '';
  const plan = r.promptId ? r.state.prompts.find((p) => p.id === r.promptId) : undefined;
  const split = plan?.kind === 'proposal' && plan.breakdown ? ' Here’s how I’d split it up:' : ' Here’s a plan:';
  const paceNote = task.effortMin !== task.estimateMin ? `, planned ${fmtHours(task.effortMin)} because your ${KIND_PLURAL[task.kind]} usually take ${(task.effortMin / task.estimateMin).toFixed(1)}× your estimate` : '';
  return {
    state: r.state,
    text: `Added ${task.title}, due ${fmtDue(task.due, now)}. ${estimateNote}${r.promptId ? split : ' It already fits, nothing to plan.'}`.replace(/\s+/g, ' ').trim(),
    note: `Added ${task.title}, due ${fmtDue(task.due, now)}${paceNote}`,
    promptId: r.promptId,
  };
}

/** A class, meeting or other appointment from the chat. An exam also gets a spaced review plan. */
export function addEventFromChat(
  s: AppState,
  p: { title: string; kind: Exclude<ParseResult['eventKind'], undefined>; start: number; end: number; repeatDays?: number[]; location?: string; effortMin?: number },
  now: number,
): Outcome {
  const repeat = Boolean(p.repeatDays?.length);
  let next = addEvent(s, { title: p.title, kind: p.kind, start: p.start, end: p.end, repeatDays: p.repeatDays, weeks: repeat ? 16 : 1, location: p.location }, now);
  const when = repeat ? `every ${p.repeatDays!.map((d) => WEEKDAYS[d]).join(', ')}, ${fmtTime(p.start)}–${fmtTime(p.end)}` : `${fmtDayTime(p.start)}–${fmtTime(p.end)}`;
  if (p.kind === 'exam') {
    const r = addTask(next, { title: `${p.title} prep`, kind: 'exam', due: p.start, estimateMin: p.effortMin && p.effortMin > 180 ? p.effortMin : undefined, weight: 5, spaced: true }, now, 'chat', true);
    next = r.state;
    return {
      state: next,
      text: `Added ${p.title} on ${fmtDayTime(p.start)}. I also made a review task (${fmtHours(r.task.effortMin)}) and spread it over several days before the exam, which helps you remember more than cramming.`,
      note: `Added ${p.title} (${fmtDayTime(p.start)}) and a ${fmtHours(r.task.effortMin)} review plan spread over several days`,
      promptId: r.promptId,
    };
  }
  return { state: next, text: `Added ${p.title}: ${when}. I’ll plan around it.`, note: `Added ${p.title}: ${when}` };
}

/** Do what the student asked. The caller adds the reply to the chat. */
export function runIntent(state: AppState, intent: Intent, now: number, llmParsed?: Partial<ParseResult>): Outcome {
  let s = state;
  const out = (text: string, extra: Omit<Outcome, 'state' | 'text'> = {}): Outcome => ({ state: s, text, ...extra });

  switch (intent.type) {
    case 'help':
      return out(HELP, { suggestions: EXAMPLES.slice(0, 3) });

    case 'what_now': {
      const n = nowInfo(s, now);
      let text: string;
      if (n.mode === 'free' && n.task) text = `You have ${n.title.replace(/ free.*$/, '')} free${n.until ? ` until ${fmtTime(n.until)}` : ''}. ${n.detail} Tap “Start timer” on Today to begin a focus session.`;
      else if (n.mode === 'break' && n.event) text = `${n.title}. ${n.detail}`;
      else if (n.mode === 'break') text = `${n.title} until ${fmtTime(n.until!)}: nothing is planned now, so take the break.${n.next && n.next.start < n.until! + 3 * 3_600_000 ? ` Next: ${n.next.title} at ${fmtTime(n.next.start)}.` : ''}`;
      else if (n.mode === 'study') text = `You’re in a planned session right now: ${n.title}, until ${fmtTime(n.until!)}. Good luck!`;
      else if (n.mode === 'event') text = `You’re in ${n.title} until ${fmtTime(n.until!)}. ${n.next ? `After that: ${n.next.title} at ${fmtTime(n.next.start)}.` : ''}`;
      else if (n.mode === 'quiet') text = `It’s late, so rest is the best use of time now. ${n.detail}.`;
      else text = `${n.title}. ${n.detail}`;
      return out(text.trim(), { note: text.trim() });
    }

    case 'status': {
      const f = forecastTasks(s, now);
      const open = sortByPriority(openTasks(s, now).filter((t) => t.due > now), now);
      if (!open.length) return out('You have no open tasks. Add one with a deadline and I’ll plan it.');
      const sum = summarize(f);
      const worst = open.map((t) => ({ t, f: f.get(t.id)! })).filter((x) => x.f.health === 'overloaded' || x.f.health === 'tight').sort((a, b) => a.t.due - b.t.due)[0];
      const parts = [`${open.length} open task${open.length === 1 ? '' : 's'}: ${sum.onTrack} on track`];
      if (sum.atRisk) parts.push(`${sum.atRisk} not fully planned`);
      if (sum.overloaded) parts.push(`${sum.overloaded} won’t fit as things stand`);
      let msg = sum.onTrack === open.length ? `${open.length} open task${open.length === 1 ? ', on track' : 's, all on track'}.` : `${parts.join(', ')}.`;
      if (worst) msg += ` The one to watch is ${worst.t.title} (due ${fmtDue(worst.t.due, now)}): ${worst.f.detail.toLowerCase()}.`;
      else {
        const first = [...open].sort((a, b) => a.due - b.due)[0];
        msg += ` Next deadline: ${first.title}, ${fmtDue(first.due, now)}.`;
      }
      const weekEnd = addDays(startOfWeek(now), 7);
      const plannedMin = s.events.filter((e) => e.kind === 'study' && e.status === 'planned' && e.end > now && e.start < weekEnd).reduce((m, e) => m + durMin(Math.max(now, e.start), e.end), 0);
      if (plannedMin >= 15) msg += ` ${fmtHours(plannedMin)} of study is planned for the rest of this week.`;
      if (sum.unplannedMin >= 15) msg += ` ${fmtHours(sum.unplannedMin)} of work still needs a time.`;
      return out(msg, { suggestions: sum.unplannedMin >= 15 ? ['Plan my week'] : undefined, note: msg });
    }

    case 'plan_week': {
      const r = planWeek(s, now);
      s = r.state;
      return r.id ? out('Here’s one plan for all the work that still needs time:', { promptId: r.id, note: 'Planned all work that had no time yet' }) : out('Everything already has time planned. Nothing to do here.', { note: 'Everything already has time planned' });
    }

    case 'day_off': {
      const plan = planDayOff(s, now, intent.day, intent.reason, intent.sick);
      if (!plan) return out(`${intent.reason} The study day is already over, so there’s nothing to move.`, { note: 'The study day is already over, nothing to move' });
      const r = pushUserProposal(s, plan, now);
      s = r.state;
      const moves = plan.changes.some((c) => c.taskId);
      const label = intent.sick ? 'Sick day' : 'Day off';
      return out(
        moves
          ? `${intent.reason} I moved that day’s sessions to other days and kept the day free. Nothing changes until you accept.`
          : `${intent.reason} Nothing is planned then. Should I keep the day free so nothing new lands on it?`,
        { promptId: r.id, note: moves ? `${label}: that day’s sessions move to other days` : `${label}: nothing to move, the day stays free` },
      );
    }

    case 'busy': {
      if (intent.end <= now) return out('That time has already passed. Tell me a time later today or another day.', { note: 'That time has already passed' });
      const plan = planBusy(s, now, { start: Math.max(intent.start, now), end: intent.end }, intent.label);
      if (!plan) return out('I couldn’t find another place for those sessions before their deadlines. You may need to drop one or ask for more time.', { note: 'No other place for those sessions before their deadlines' });
      const r = pushUserProposal(s, plan, now);
      s = r.state;
      return out(`Got it, ${fmtDayTime(intent.start)}–${fmtTime(intent.end)} stays free.`, { promptId: r.id, note: `Keeps ${fmtDayTime(intent.start)}–${fmtTime(intent.end)} free` });
    }

    case 'free': {
      const plan = planWindow(s, now, { start: intent.start, end: intent.end }, 'You have free time.', 'chat');
      if (!plan) {
        const planned = s.events.find((e) => e.kind === 'study' && e.status === 'planned' && e.end > intent.start && e.start < intent.end);
        const text = planned
          ? `You already have ${planned.title} planned then (${fmtTime(planned.start)}–${fmtTime(planned.end)}). That’s the best use of this time.`
          : 'Everything is planned or done, so enjoy the free time. If you want to get ahead anyway, start any task from the Tasks page.';
        return out(text, { note: text });
      }
      const r = pushUserProposal(s, plan, now);
      s = r.state;
      return out('Here’s the most useful thing to do with that time:', { promptId: r.id, note: 'A suggestion for your free time' });
    }

    case 'done': {
      const task = matchTask(openTasks(s, now), intent.query);
      if (!task) return out('Which task did you finish?', { suggestions: openTasks(s, now).slice(0, 3).map((t) => `I finished ${t.title}`), note: 'Couldn’t tell which task you finished' });
      s = completeTask(s, task.id, now);
      return out(`Nice work! ${task.title} is marked as done, and its remaining sessions are cleared. How long did it take overall? Answer on the card so I can learn your pace.`, {
        note: `Marked ${task.title} as done`,
      });
    }

    case 'more_time': {
      const task = matchTask(openTasks(s, now), intent.query);
      if (!task) return out('Which task needs more time?', { suggestions: openTasks(s, now).slice(0, 3).map((t) => `${t.title} needs 1 more hour`), note: 'Couldn’t tell which task needs more time' });
      const r = addMoreTime(s, task.id, intent.minutes, now);
      s = r.state;
      return out(r.id ? `Added ${fmtDuration(intent.minutes)} to ${task.title}. Here’s where it fits:` : `Added ${fmtDuration(intent.minutes)} to ${task.title}, but there’s no free time left before the deadline.`, {
        promptId: r.id,
        note: `Added ${fmtDuration(intent.minutes)} to ${task.title}`,
      });
    }

    case 'extension': {
      const f = forecastTasks(s, now);
      const open = openTasks(s, now).filter((t) => t.due > now);
      const task = matchTask(open, intent.query) ?? [...open].sort((a, b) => (f.get(b.id)?.shortMin ?? 0) - (f.get(a.id)?.shortMin ?? 0) || a.due - b.due)[0];
      if (!task) return out('You have no open deadlines to ask about.', { note: 'No open deadlines to ask about' });
      const draft = extensionEmail(task, s.settings.name, f.get(task.id)?.shortMin ?? 0, now);
      return out(`Here’s a draft for ${task.title}. Asking early, with a concrete new date, works best. Edit it before sending.`, { email: draft, note: `Drafted an extension email for ${task.title}` });
    }

    case 'prefer': {
      s = updateSettings(s, { peak: intent.peak });
      return out(`Got it. From now on, hard work like problem sets and essays goes into your ${intent.peak}s first. Already planned sessions stay where they are.`, {
        note: `Hard work now goes into your ${intent.peak}s first`,
      });
    }

    case 'add': {
      const rule = parseQuickAdd(intent.text, now);
      const p: ParseResult = { ...rule, ...(llmParsed ?? {}) } as ParseResult;
      if (p.kind === 'event' && p.start !== undefined && p.end !== undefined) {
        const r = addEventFromChat(s, { title: p.title, kind: p.eventKind ?? 'other', start: p.start, end: p.end, repeatDays: p.repeatDays, effortMin: p.effortMin }, now);
        s = r.state;
        return r;
      }
      const r = addTaskFromChat(s, { title: p.title, kind: p.taskKind ?? 'other', due: p.due ?? now + 7 * 86_400_000, estimateMin: p.effortMin, weight: p.weight, effortGuessed: p.effortGuessed }, now);
      s = r.state;
      return r;
    }
  }
}

/** Handle one message with the built-in rules. `userAdded`: the message is already in the chat. */
export function handleMessage(state: AppState, text: string, now: number, opts: { userAdded?: boolean; note?: string } = {}): AppState {
  const s = opts.userAdded ? state : addChat(state, { role: 'user', text });
  const o = runIntent(s, understand(text, now), now);
  return addChat(o.state, { role: 'assistant', text: o.text, promptId: o.promptId, email: o.email, suggestions: o.suggestions, notes: opts.note ? [opts.note] : undefined });
}

/** One-line summary of what the message did, for the toast on small screens. */
export function lastReply(s: AppState): string | undefined {
  return [...s.chat].reverse().find((m) => m.role === 'assistant')?.text;
}
