// Data model. All times are epoch milliseconds in the browser's local time zone.

export type ID = string;

export type EventKind = 'class' | 'meeting' | 'personal' | 'exam' | 'study' | 'other';
export type BlockStatus = 'planned' | 'done' | 'partial' | 'skipped';

export interface CalEvent {
  id: ID;
  title: string;
  kind: EventKind;
  start: number;
  end: number;
  location?: string;
  /** Instances of one weekly series share a seriesId. */
  seriesId?: ID;
  /** JS weekday numbers (0 = Sunday) of the series this instance belongs to. */
  repeatDays?: number[];
  /** Study blocks only: pinned blocks are never moved by the assistant. */
  protected?: boolean;
  /** Study blocks only: the task they belong to and what happened. */
  taskId?: ID;
  status?: BlockStatus;
  doneFraction?: number;
  /** A skipped/partial block keeps its history; the new session gets its own id. */
  rescheduledTo?: ID;
  source?: 'user' | 'ai' | 'import';
}

/** What kind of work a task is. Used for time estimates, breakdown and energy matching. */
export type TaskKind = 'assignment' | 'essay' | 'reading' | 'exam' | 'project' | 'presentation' | 'other';

export interface TaskStep {
  id: ID;
  title: string;
  minutes: number;
}

export interface Task {
  id: ID;
  title: string;
  course?: string;
  kind: TaskKind;
  due: number;
  /** The student's own estimate. */
  estimateMin: number;
  /** The time StudyBud plans for (the estimate adjusted to the student's real pace). */
  effortMin: number;
  /** Pace multiplier that was applied when the task was created (1 = none). */
  paceRatio: number;
  /** Importance 1–5 (e.g. share of the grade). */
  weight: number;
  steps: TaskStep[];
  /** Who named the steps: the AI model, the student, or the built-in templates. */
  stepsBy?: 'ai' | 'you' | 'template';
  /** Minutes confirmed as done through check-ins or focus sessions. */
  doneMin: number;
  createdAt: number;
  completedAt?: number;
  /** Total time the student says it really took (asked when the task is done). */
  actualMin?: number;
  /** Exams: spread review over several days. */
  spaced?: boolean;
}

export type TriggerType =
  | 'missed'
  | 'overrun'
  | 'new_deadline'
  | 'deadline_risk'
  | 'conflict'
  | 'freed_time'
  | 'plan_request'
  | 'chat';

export type Urgency = 'low' | 'medium' | 'high';
/** How a prompt reaches the student: a quiet hint, an in-app card, or a system notification. */
export type Channel = 'hint' | 'card' | 'push';
export type PromptStatus = 'pending' | 'shown' | 'snoozed' | 'accepted' | 'edited' | 'dismissed' | 'answered' | 'expired';

export interface Interval {
  start: number;
  end: number;
}

export interface Change {
  id: ID;
  type: 'move' | 'add' | 'remove' | 'keep';
  title: string;
  eventId?: ID;
  taskId?: ID;
  before?: Interval;
  after?: Interval;
  note?: string;
}

export interface Outcome {
  taskId: ID;
  text: string;
  ok: boolean;
}

interface PromptBase {
  id: ID;
  createdAt: number;
  status: PromptStatus;
  urgency: Urgency;
  channel?: Channel;
  shownAt?: number;
  respondedAt?: number;
  snoozeUntil?: number;
  /** Why the assistant is holding this prompt back right now (shown to the student). */
  heldReason?: string;
  /** Trigger keys this prompt resolves (used to avoid asking twice). */
  keys: string[];
  /** Tasks this prompt is about. */
  taskIds?: ID[];
}

export interface ProposalPrompt extends PromptBase {
  kind: 'proposal';
  trigger: TriggerType;
  triggers: TriggerType[];
  title: string;
  changes: Change[];
  why: string;
  outcomes: Outcome[];
  /** Signature of the situation it answers; a new signature rebuilds the plan. */
  sig: string;
  /** Asked for by the student (plan button, chat, overload option). */
  userInitiated?: boolean;
  /** Set when a language model rewrote the explanation. */
  whyByLLM?: boolean;
  /** A new task's work split into steps over several days (shown as a task breakdown). */
  breakdown?: BreakdownInfo;
  /** Blocks to remove when accepted (sick day, busy time). */
  removeIds?: ID[];
  /** A "busy" event to add when accepted. */
  addEvent?: { title: string; start: number; end: number };
}

export interface BreakdownInfo {
  taskId: ID;
  /** Days the steps are spread over. */
  days: number;
  /** Last day with work, when it is before the deadline day (a buffer). */
  finishDay?: number;
  /** Steps were named by the AI model. */
  aiSteps?: boolean;
}

/** One card for all study sessions that ended without an answer. */
export interface CheckinPrompt extends PromptBase {
  kind: 'checkin';
  blockIds: ID[];
}

export interface ConflictPrompt extends PromptBase {
  kind: 'conflict';
  title: string;
  detail: string;
  eventIds: ID[];
}

export type OverloadOption = 'stretch' | 'scope' | 'email';

/** A deadline that does not fit into the free time left before it. */
export interface OverloadPrompt extends PromptBase {
  kind: 'overload';
  taskId: ID;
  shortMin: number;
  title: string;
  detail: string;
  options: OverloadOption[];
}

export interface BriefingPrompt extends PromptBase {
  kind: 'briefing';
  day: string;
  title: string;
  lines: string[];
}

/** Asked once a task is done: how long did it really take? Teaches the assistant your pace. */
export interface PacePrompt extends PromptBase {
  kind: 'pace';
  taskId: ID;
  trackedMin: number;
}

export type InsightAction =
  | { type: 'block'; label: string; days: number[]; startMin: number; endMin: number }
  | { type: 'day-end'; minutes: number }
  | { type: 'peak'; peak: Peak };

/** A pattern the assistant noticed, with a change it can make for you. */
export interface InsightPrompt extends PromptBase {
  kind: 'insight';
  insightId: string;
  title: string;
  detail: string;
  action?: InsightAction;
  actionLabel?: string;
}

export interface ReviewPrompt extends PromptBase {
  kind: 'review';
  week: string;
  title: string;
  lines: string[];
}

export type Prompt =
  | ProposalPrompt
  | CheckinPrompt
  | ConflictPrompt
  | OverloadPrompt
  | BriefingPrompt
  | PacePrompt
  | InsightPrompt
  | ReviewPrompt;

export interface Toast {
  id: ID;
  text: string;
  action?: 'undo' | 'focus' | 'open-task';
  actionLabel?: string;
  payload?: string;
  at: number;
}

export interface OutboxItem {
  id: ID;
  title: string;
  body: string;
}

export interface ChatMessage {
  id: ID;
  role: 'user' | 'assistant';
  text: string;
  at: number;
  /** A proposal the reply is about (rendered under the message). */
  promptId?: ID;
  /** More cards under one reply (an AI reply can do several things at once). */
  cards?: ID[];
  /** Short lines saying what the app did for this reply ("Added Lab report, due Fri 17:00"). */
  notes?: string[];
  /** Written by the AI model (not the built-in engine). */
  ai?: boolean;
  email?: EmailDraft;
  /** Quick replies the student can tap. */
  suggestions?: string[];
}

export interface EmailDraft {
  to?: string;
  subject: string;
  body: string;
}

export type Proactivity = 'quiet' | 'balanced' | 'active';
/** When suggestions arrive: at the next natural break (after a class or focus session), or bundled twice a day. */
export type Delivery = 'breaks' | 'digest';
/** Study version: A = with Plan Recovery, B = static plan (the comparison in the A/B study). */
export type StudyCondition = 'A' | 'B';
export type Peak = 'morning' | 'afternoon' | 'evening' | 'any';

export interface ProtectedTime {
  label: string;
  startMin: number;
  endMin: number;
}

/** A recurring window where StudyBud never plans study (e.g. "Friday evenings"). */
export interface BlockedTime {
  id: ID;
  label: string;
  days: number[];
  startMin: number;
  endMin: number;
}

export interface Settings {
  onboarded: boolean;
  name: string;
  wakeMin: number;
  bedMin: number;
  /** Window in which study sessions may be placed. */
  dayStartMin: number;
  dayEndMin: number;
  maxStudyPerDayMin: number;
  sessionMinMin: number;
  sessionMaxMin: number;
  bufferMin: number;
  peak: Peak;
  /** Meals and other daily times that are never used for study. */
  protectedTimes: ProtectedTime[];
  blockedTimes: BlockedTime[];
  proactivity: Proactivity;
  /** Minutes before each planned study session for a reminder (0 = no reminders). */
  sessionReminderMin: number;
  delivery: Delivery;
  notifications: boolean;
  /** Use the connected AI model for chat (when one is connected). */
  useLLM: boolean;
  /** For the usability study. */
  study: { participant: string; condition: StudyCondition };
  sample?: boolean;
}

export interface PaceStat {
  /** Real time ÷ estimate, smoothed. */
  ratio: number;
  n: number;
}

export interface OutcomeCount {
  done: number;
  partial: number;
  skipped: number;
}

export interface Learning {
  /** Consecutive dismissals per trigger type; resets on accept. */
  dismissals: Partial<Record<TriggerType, number>>;
  accepts: Partial<Record<TriggerType, number>>;
  /** Hour of day → weight, learned from the times the student picks when editing. */
  preferredHours: Record<number, number>;
  pace: Partial<Record<TaskKind, PaceStat>>;
  paceAll: PaceStat;
  /** "weekday:part" → what happened to study sessions in that slot. */
  outcomes: Record<string, OutcomeCount>;
  /** Insight ids the student already answered. */
  insightsAnswered: string[];
}

export interface LogEntry {
  t: number;
  type: string;
  data: Record<string, unknown>;
}

export interface Decision {
  t: number;
  text: string;
  tone: 'held' | 'shown' | 'info' | 'learned';
}

export interface Snapshot {
  at: number;
  label: string;
  events: CalEvent[];
  tasks: Task[];
  taskIds: ID[];
  /** Undoing an accepted suggestion brings the suggestion back as it was. */
  prompt?: Prompt;
  handled?: Record<string, { at: number; value?: number }>;
}

export interface FreedSlot {
  eventId: ID;
  title: string;
  start: number;
  end: number;
  at: number;
}

export interface Focus {
  blockId?: ID;
  taskId?: ID;
  title: string;
  start: number;
  end: number;
  /** Set while the timer is paused. */
  pausedAt?: number;
}

export interface Reflection {
  week: string;
  mood: 'rough' | 'okay' | 'good';
  at: number;
}

export interface AppState {
  version: number;
  now: number;
  events: CalEvent[];
  tasks: Task[];
  prompts: Prompt[];
  toasts: Toast[];
  outbox: OutboxItem[];
  settings: Settings;
  learning: Learning;
  /** Trigger key → when it was handled (and e.g. the deficit at that time). */
  handled: Record<string, { at: number; value?: number }>;
  /** Day key (YYYY-MM-DD) → proactive prompts shown that day. */
  promptsShown: Record<string, number>;
  freed: FreedSlot[];
  reminded: Record<ID, number>;
  focus?: Focus;
  undo: Snapshot[];
  log: LogEntry[];
  decisions: Decision[];
  chat: ChatMessage[];
  reflections: Reflection[];
}
