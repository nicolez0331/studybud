// The AI assistant. A language model reads the student's message together with their week and
// answers in its own words, and it can ask the app to do things (add a deadline, keep an evening
// free, move a session…). The planning engine carries those out, so the model never books over a
// class or changes the calendar without the student's OK: plans come back as cards to approve.
//
// This file is pure (no network): building the prompt, checking the model's answer, running it.

import type { AppState, EmailDraft, EventKind, Peak, TaskKind } from '../types';
import { addChat, pushUserProposal } from './actions';
import { addEventFromChat, addTaskFromChat, openTasks, runIntent, type Outcome } from './assistant';
import { forecastTasks } from './forecast';
import { matchTask, type Intent } from './intents';
import { KIND_PLURAL, TASK_KINDS, detectKind } from './kinds';
import { paceRows } from './insights';
import { busyState } from './proactive';
import { isBusy } from './scheduler';
import { addDays, atMinutes, DAY, fmtDuration, fmtHours, fmtTime, fromInputDateTime, MIN, startOfDay, toInputDateTime, WEEKDAYS, WEEKDAYS_LONG } from './time';
import { uid } from './ids';
import { remainingMin } from './priority';

// ───────────────────────────── What the model may answer ─────────────────────────────

export type AgentAction =
  | { type: 'add_task'; title: string; course?: string; due?: string; hours?: number; kind?: TaskKind; importance?: number; steps?: { title: string; minutes: number }[] }
  | { type: 'add_event'; title: string; kind?: Exclude<EventKind, 'study'>; start?: string; end?: string; repeat_weekdays?: number[]; location?: string }
  | { type: 'busy'; start?: string; end?: string; label?: string }
  | { type: 'day_off'; date?: string; sick?: boolean }
  | { type: 'free_time'; start?: string; end?: string }
  | { type: 'task_done'; task?: string }
  | { type: 'more_time'; task?: string; minutes?: number }
  | { type: 'move_session'; session?: string; start?: string }
  | { type: 'extension_email'; task?: string }
  | { type: 'prefer'; peak?: Exclude<Peak, 'any'> }
  | { type: 'show'; what?: 'next_step' | 'week_status' | 'plan_unplanned' };

export interface AgentReply {
  reply: string;
  actions: AgentAction[];
}

export const SYSTEM_PROMPT = `You are StudyBud, a friendly study assistant inside a university student's planner app. You talk with the student, and you can ask the app to do things for them. The app's planning engine picks the actual times for study sessions; you never invent those times yourself.

Answer with one JSON object only, no other text:
{"reply": string, "actions": [ ... ]}

"reply": 1 to 3 short sentences in the language the student writes in. Plain text, no markdown, no emoji. Say what you understood and what happens next. Plans appear under your reply as cards the student approves, so never say something is already scheduled or moved; say you've prepared a plan for them to check. If something essential is missing (a deadline without a date, which task they mean), ask one short question and return no actions.

"actions": what the app should do, in order. Times are local, written "YYYY-MM-DDTHH:mm"; dates "YYYY-MM-DD". Use only these:
- {"type":"add_task","title":"Lab report","course":"Physics","due":"2026-11-20T17:00","hours":3,"kind":"essay","importance":3,"steps":[{"title":"Analyse the data","minutes":60},{"title":"Write methods and results","minutes":70},{"title":"Discussion and final check","minutes":50}]}
  A deadline or a piece of work. title is a short name of 2 to 6 words, such as "Logistics homework 5"; never copy the student's whole sentence, and put what they plan to do (review, revise, practise) into the steps instead. kind is one of assignment, essay, reading, exam, project, presentation, other. hours is the student's own estimate (leave it out if they gave none; then leave out steps too). importance 1-5 (5 = big part of the grade). steps: 2 to 5 concrete steps for this specific task, each at most 6 words, minutes adding up to hours x 60. A deadline without a time is due at 23:59.
- {"type":"add_event","title":"Ergonomics","kind":"class","start":"2026-11-23T09:50","end":"2026-11-23T11:25","repeat_weekdays":[1],"location":"Room 6-201"}
  A fixed appointment. kind is class, meeting, exam, personal or other. repeat_weekdays only for weekly classes (0 = Sunday ... 6 = Saturday); start is then the first time it happens.
- {"type":"busy","start":"...","end":"...","label":"Party"}  The student can't study in that time.
- {"type":"day_off","date":"YYYY-MM-DD","sick":true}  Sick or taking the day off.
- {"type":"free_time","start":"...","end":"..."}  They have time and want something useful to do.
- {"type":"task_done","task":"<exact title of an open task>"}
- {"type":"more_time","task":"<exact title of an open task>","minutes":60}
- {"type":"move_session","session":"<id of a study session from the schedule>","start":"..."}  Only when the student asks to move a specific session.
- {"type":"extension_email","task":"<exact title of an open task>"}  Draft a polite email asking the teacher for more time.
- {"type":"prefer","peak":"morning"}  When they focus best: morning, afternoon or evening.
- {"type":"show","what":"next_step"}  next_step: what to do right now; week_status: how the week looks; plan_unplanned: plan all work that has no time yet.
Several things in one message become several actions. Questions, worries and chat (study tips, motivation, how to approach a task, questions about their schedule) get an answer in "reply" with no actions; use the student's data below to make the answer specific.`;

const TASK_KIND_SET = new Set<string>(TASK_KINDS);
const EVENT_KINDS = new Set(['class', 'meeting', 'exam', 'personal', 'other']);
const ACTION_TYPES = new Set(['add_task', 'add_event', 'busy', 'day_off', 'free_time', 'task_done', 'more_time', 'move_session', 'extension_email', 'prefer', 'show']);

const str = (v: unknown, max = 120): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined);
/** Keep task titles short even if the model copies the student's whole sentence. */
function shortTitle(raw: string): string {
  let t = raw.trim().replace(/\s+/g, ' ');
  if (t.length <= 48) return t;
  t = t.split(/[,;，；。]|\s(?:and|but|because|so that)\s/i)[0].trim();
  t = t.replace(/^(i\s+(have|need to|want to|must|should|got)|i've got)\s+/i, '');
  if (t.length > 48) t = t.slice(0, 48).replace(/\s+\S*$/, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Read the model's answer. Anything that doesn't fit the shape is dropped, never guessed. */
export function parseAgentReply(raw: string): AgentReply | null {
  let text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return text && !text.startsWith('{') ? { reply: text.slice(0, 800), actions: [] } : null;
  text = text.slice(a, b + 1);
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  const reply = str(j.reply, 800) ?? str(j.message, 800) ?? '';
  const list = Array.isArray(j.actions) ? j.actions : [];
  const actions: AgentAction[] = [];
  for (const item of list.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const x = item as Record<string, unknown>;
    const type = String(x.type ?? '');
    if (!ACTION_TYPES.has(type)) continue;
    switch (type) {
      case 'add_task': {
        const rawTitle = str(x.title, 80);
        if (!rawTitle) continue;
        const title = shortTitle(rawTitle);
        const steps = Array.isArray(x.steps)
          ? x.steps
              .map((st) => ({ title: str((st as Record<string, unknown>)?.title, 60), minutes: num((st as Record<string, unknown>)?.minutes) }))
              .filter((st): st is { title: string; minutes: number } => Boolean(st.title) && (st.minutes ?? 0) >= 5)
              .slice(0, 6)
          : undefined;
        const kind = str(x.kind);
        actions.push({ type, title, course: str(x.course, 60), due: str(x.due, 25), hours: num(x.hours), kind: kind && TASK_KIND_SET.has(kind) ? (kind as TaskKind) : undefined, importance: num(x.importance), steps: steps?.length ? steps : undefined });
        break;
      }
      case 'add_event': {
        const title = str(x.title, 80);
        if (!title) continue;
        const kind = str(x.kind);
        const days = Array.isArray(x.repeat_weekdays) ? x.repeat_weekdays.map(num).filter((d): d is number => d !== undefined && d >= 0 && d <= 6) : undefined;
        actions.push({ type, title, kind: kind && EVENT_KINDS.has(kind) ? (kind as Exclude<EventKind, 'study'>) : undefined, start: str(x.start, 25), end: str(x.end, 25), repeat_weekdays: days?.length ? [...new Set(days)] : undefined, location: str(x.location, 60) });
        break;
      }
      case 'busy':
        actions.push({ type, start: str(x.start, 25), end: str(x.end, 25), label: str(x.label, 40) });
        break;
      case 'day_off':
        actions.push({ type, date: str(x.date, 25), sick: x.sick === true || x.sick === 'true' });
        break;
      case 'free_time':
        actions.push({ type, start: str(x.start, 25), end: str(x.end, 25) });
        break;
      case 'task_done':
      case 'extension_email':
        actions.push({ type, task: str(x.task, 80) });
        break;
      case 'more_time':
        actions.push({ type, task: str(x.task, 80), minutes: num(x.minutes) });
        break;
      case 'move_session':
        actions.push({ type, session: str(x.session, 60), start: str(x.start, 25) });
        break;
      case 'prefer': {
        const peak = str(x.peak);
        if (peak === 'morning' || peak === 'afternoon' || peak === 'evening') actions.push({ type, peak });
        break;
      }
      case 'show': {
        const what = str(x.what);
        actions.push({ type, what: what === 'week_status' || what === 'plan_unplanned' ? what : 'next_step' });
        break;
      }
    }
  }
  if (!reply && !actions.length) return null;
  return { reply, actions };
}

// ───────────────────────────── What the model gets to see ─────────────────────────────

const local = (t: number) => toInputDateTime(t);

/** A compact picture of the student's week for the model. Only what it needs; no ids except
 *  for study sessions it might be asked to move. */
export function buildContext(s: AppState, now: number): string {
  const st = s.settings;
  const lines: string[] = [];
  lines.push(`Now: ${WEEKDAYS_LONG[new Date(now).getDay()]} ${local(now)}.`);
  const meals = st.protectedTimes.map((p) => `${p.label.toLowerCase()} ${fmtTime(atMinutes(now, p.startMin))}-${fmtTime(atMinutes(now, p.endMin))}`).join(', ');
  lines.push(
    `Student${st.name ? `: ${st.name}` : ''}. Studies between ${fmtTime(atMinutes(now, st.dayStartMin))} and ${fmtTime(atMinutes(now, st.dayEndMin))}, at most ${fmtHours(st.maxStudyPerDayMin)} a day${st.peak !== 'any' ? `, focuses best in the ${st.peak}` : ''}. Kept free: ${meals}${st.blockedTimes.length ? `, ${st.blockedTimes.map((b) => b.label).join(', ')}` : ''}.`,
  );

  const forecast = forecastTasks(s, now);
  const open = openTasks(s, now)
    .filter((t) => t.due > now)
    .sort((a, b) => a.due - b.due)
    .slice(0, 15);
  if (open.length) {
    lines.push('Open tasks (title | due | work left | status):');
    for (const t of open) {
      const f = forecast.get(t.id);
      const status = f ? f.label : '';
      lines.push(`- ${t.title}${t.course ? ` (${t.course})` : ''} | ${WEEKDAYS[new Date(t.due).getDay()]} ${local(t.due)} | ${fmtHours(remainingMin(t))} left, ${fmtHours(f?.plannedMin ?? 0)} planned | ${status}`);
    }
  } else lines.push('Open tasks: none.');

  const until = addDays(startOfDay(now), 8);
  const week = s.events.filter((e) => e.end > now && e.start < until && isBusy(e)).sort((a, b) => a.start - b.start);
  if (week.length) {
    lines.push('Schedule for the next 7 days (study sessions have an id):');
    let day = -1;
    let row: string[] = [];
    const flush = () => {
      if (row.length) lines.push(`${WEEKDAYS[new Date(day).getDay()]} ${local(day).slice(0, 10)}: ${row.join('; ')}`);
      row = [];
    };
    for (const e of week.slice(0, 70)) {
      const d = startOfDay(e.start);
      if (d !== day) {
        flush();
        day = d;
      }
      row.push(`${fmtTime(e.start)}-${fmtTime(e.end)} ${e.title} [${e.kind === 'study' ? `study, id ${e.id}` : e.kind}]`);
    }
    flush();
  } else lines.push('Schedule for the next 7 days: empty.');

  const missed = s.events.filter((e) => e.kind === 'study' && (e.status === 'skipped' || (e.status === 'planned' && e.end <= now)) && now - e.end < 3 * DAY && !e.rescheduledTo);
  if (missed.length) lines.push(`Sessions that didn't happen or aren't checked in yet: ${missed.map((e) => `${e.title} (${WEEKDAYS[new Date(e.start).getDay()]} ${fmtTime(e.start)})`).join('; ')}.`);

  const pace = paceRows(s.learning);
  if (pace.length) lines.push(`Learned pace (real time vs. the student's estimate): ${pace.map((r) => `${KIND_PLURAL[r.kind]} ${r.ratio.toFixed(1)}x`).join(', ')}.`);
  const busy = busyState(s, now);
  if (busy.busy) lines.push(`Right now ${busy.reason}.`);
  const held = s.prompts.filter((p) => p.status === 'pending' && p.heldReason).length;
  if (held) lines.push(`${held} suggestion${held === 1 ? ' is' : 's are'} waiting for a better moment.`);
  return lines.join('\n');
}

export function buildMessages(s: AppState, text: string, now: number): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  // The last few turns, so follow-ups like "make it 3 hours instead" work. The newest user message
  // is already in the chat (it appears right away), so it is left out here and sent last.
  const last = s.chat[s.chat.length - 1];
  const earlier = last?.role === 'user' && last.text === text ? s.chat.slice(0, -1) : s.chat;
  const history = earlier.slice(-8).map((m) => ({
    role: m.role,
    content: m.role === 'assistant' && m.notes?.length ? `${m.text} (${m.notes.join('; ')})` : m.text,
  }));
  return [{ role: 'system', content: `${SYSTEM_PROMPT}\n\nThe student's data:\n${buildContext(s, now)}` }, ...history, { role: 'user', content: text }];
}

// ───────────────────────────── Doing what the model asked ─────────────────────────────

/** "2026-11-20T17:00" → time; a date alone means `defaultMin` on that day. */
function parseTime(v: string | undefined, defaultMin?: number): number | undefined {
  if (!v) return undefined;
  const m = v.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}:\d{2}))?/);
  if (!m) return undefined;
  if (!m[2]) {
    if (defaultMin === undefined) return undefined;
    return atMinutes(fromInputDateTime(`${m[1]}T00:00`), defaultMin);
  }
  const t = fromInputDateTime(`${m[1]}T${m[2].padStart(5, '0')}`);
  return Number.isNaN(t) ? undefined : t;
}

function fail(s: AppState, note: string): Outcome {
  return { state: s, text: note, note };
}

function moveSession(s: AppState, a: Extract<AgentAction, { type: 'move_session' }>, now: number): Outcome {
  const ev = s.events.find((e) => e.id === a.session && e.kind === 'study');
  const start = parseTime(a.start);
  if (!ev || start === undefined) return fail(s, 'Couldn’t tell which session to move or where to');
  const end = start + (ev.end - ev.start);
  if (start < now) return fail(s, 'That time has already passed');
  const clash = s.events.find((e) => e.id !== ev.id && isBusy(e) && e.start < end && start < e.end);
  if (clash) return fail(s, `${fmtTime(start)} overlaps ${clash.title}, so ${ev.title} stays where it is`);
  const r = pushUserProposal(
    s,
    {
      title: `Move ${ev.title} to ${WEEKDAYS[new Date(start).getDay()]} ${fmtTime(start)}?`,
      changes: [{ id: uid('chg'), type: 'move', eventId: ev.id, title: ev.title, taskId: ev.taskId, before: { start: ev.start, end: ev.end }, after: { start, end } }],
      outcomes: [],
      why: 'You asked to move it. That time is free.',
      triggers: ['chat'],
      keys: [],
      urgency: 'low',
    },
    now,
  );
  return { state: r.state, text: 'Here’s the move:', note: `Prepared moving ${ev.title}`, promptId: r.id };
}

/** Carry out one action from the model with the planning engine. */
export function runAgentAction(s: AppState, a: AgentAction, now: number): Outcome {
  const intent = (i: Intent) => runIntent(s, i, now);
  const task = (q?: string) => (q ? matchTask(openTasks(s, now), q) : undefined);
  switch (a.type) {
    case 'add_task': {
      const due = parseTime(a.due, 23 * 60 + 59);
      if (due === undefined) return fail(s, `I need a due date for ${a.title}`);
      if (due <= now) return fail(s, `${a.title}: that due date has already passed`);
      const kind = a.kind ?? detectKind(a.title);
      const hours = a.hours && a.hours > 0 && a.hours <= 60 ? a.hours : undefined;
      const estimateMin = hours ? Math.round(hours * 60) : undefined;
      const steps = a.steps && a.steps.length >= 2 ? a.steps : undefined;
      return addTaskFromChat(
        s,
        {
          title: a.title,
          course: a.course,
          kind,
          due,
          estimateMin: estimateMin ?? (steps ? steps.reduce((m, x) => m + x.minutes, 0) : undefined),
          weight: Math.max(1, Math.min(5, Math.round(a.importance ?? 3))),
          steps,
          stepsBy: steps ? 'ai' : undefined,
          effortGuessed: !estimateMin && !steps,
        },
        now,
      );
    }
    case 'add_event': {
      const start = parseTime(a.start);
      if (start === undefined) return fail(s, `I need a time for ${a.title}`);
      let end = parseTime(a.end) ?? start + (a.kind === 'class' ? 90 : 60) * MIN;
      if (end <= start) end = start + 60 * MIN;
      return addEventFromChat(s, { title: a.title, kind: a.kind ?? 'other', start, end, repeatDays: a.repeat_weekdays, location: a.location }, now);
    }
    case 'busy': {
      const start = parseTime(a.start);
      const end = parseTime(a.end);
      if (start === undefined || end === undefined || end <= start) return fail(s, 'Couldn’t tell when you’re busy');
      return intent({ type: 'busy', start, end, label: a.label || 'Busy' });
    }
    case 'day_off': {
      const day = parseTime(a.date, 0) ?? startOfDay(now);
      return intent({ type: 'day_off', day: startOfDay(day), reason: a.sick ? 'Get well soon.' : 'Enjoy the day off.', sick: Boolean(a.sick) });
    }
    case 'free_time': {
      const start = parseTime(a.start) ?? now;
      const end = parseTime(a.end) ?? start + 90 * MIN;
      return intent({ type: 'free', start: Math.max(start, now), end });
    }
    case 'task_done': {
      const t = task(a.task);
      return t ? intent({ type: 'done', query: t.title }) : fail(s, 'Couldn’t tell which task you finished');
    }
    case 'more_time': {
      const t = task(a.task);
      const minutes = Math.max(15, Math.min(600, Math.round(a.minutes ?? 60)));
      return t ? intent({ type: 'more_time', query: t.title, minutes }) : fail(s, 'Couldn’t tell which task needs more time');
    }
    case 'extension_email':
      return intent({ type: 'extension', query: task(a.task)?.title ?? a.task ?? '' });
    case 'prefer':
      return intent({ type: 'prefer', peak: a.peak ?? 'morning' });
    case 'move_session':
      return moveSession(s, a, now);
    case 'show':
      return intent({ type: a.what === 'week_status' ? 'status' : a.what === 'plan_unplanned' ? 'plan_week' : 'what_now' });
  }
}

/** Put the model's answer into the chat: its reply, a line per thing the app did, and the cards.
 *  The student's message is already in the chat. */
export function applyAgentReply(state: AppState, reply: AgentReply, now: number): AppState {
  let s = state;
  const notes: string[] = [];
  const cards: string[] = [];
  let email: EmailDraft | undefined;
  let fallbackText = '';
  for (const action of reply.actions) {
    const o = runAgentAction(s, action, now);
    s = o.state;
    if (o.note) notes.push(o.note);
    if (o.promptId && !cards.includes(o.promptId)) cards.push(o.promptId);
    if (o.email) email = o.email;
    fallbackText ||= o.text;
  }
  // Answers that are only a status or "what now" are shown as the reply itself when the model said nothing.
  const text = reply.reply || fallbackText || 'Okay.';
  return addChat(s, { role: 'assistant', text, notes: notes.length && reply.reply ? notes : undefined, cards: cards.length ? cards : undefined, email, ai: true });
}

/** Short summary for the decision history and tests. */
export function describeActions(r: AgentReply): string {
  return r.actions.map((a) => a.type).join(', ') || 'chat only';
}

export const AI_TIMEOUT_NOTE = (why: string) => `The AI model didn’t answer (${why.replace(/\.$/, '')}), so the built-in planner replied.`;

/** Used by "Suggest steps": ask for 2–5 steps of a task. */
export function stepsPrompt(title: string, kind: TaskKind, effortMin: number): { role: 'system' | 'user'; content: string }[] {
  return [
    {
      role: 'system',
      content: `Split a university student's task into 2 to 5 concrete steps they can start right away, in the order they'd do them. Each step title has at most 6 words. The minutes must add up to ${effortMin}. Answer with JSON only: {"steps":[{"title":string,"minutes":number}]}`,
    },
    { role: 'user', content: `Task: ${title}\nKind of work: ${kind}\nTotal time: ${fmtDuration(effortMin)}` },
  ];
}

export function parseSteps(raw: string): { title: string; minutes: number }[] | null {
  try {
    const t = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
    const j = JSON.parse(t) as { steps?: { title?: unknown; minutes?: unknown }[] };
    const steps = (j.steps ?? [])
      .map((x) => ({ title: str(x.title, 60) ?? '', minutes: num(x.minutes) ?? 0 }))
      .filter((x) => x.title && x.minutes >= 5)
      .slice(0, 6);
    return steps.length >= 2 ? steps : null;
  } catch {
    return null;
  }
}
