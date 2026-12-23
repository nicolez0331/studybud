import { LINK_PARTICIPANT, STUDY_LINK } from '../study';
import type { AppState, Learning, Proactivity, Settings } from '../types';

export const STATE_VERSION = 6;

export const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  name: '',
  wakeMin: 7 * 60 + 30,
  bedMin: 23 * 60 + 30,
  dayStartMin: 8 * 60 + 30,
  dayEndMin: 22 * 60,
  maxStudyPerDayMin: 300,
  sessionMinMin: 30,
  sessionMaxMin: 90,
  bufferMin: 10,
  peak: 'any',
  protectedTimes: [
    { label: 'Lunch', startMin: 12 * 60, endMin: 13 * 60 },
    { label: 'Dinner', startMin: 18 * 60, endMin: 19 * 60 },
  ],
  blockedTimes: [],
  proactivity: 'balanced',
  sessionReminderMin: 10,
  delivery: 'breaks',
  notifications: false,
  useLLM: true,
  study: { participant: LINK_PARTICIPANT, condition: STUDY_LINK ?? 'A' },
};

export const DEFAULT_LEARNING: Learning = {
  dismissals: {},
  accepts: {},
  preferredHours: {},
  pace: {},
  paceAll: { ratio: 1, n: 0 },
  outcomes: {},
  insightsAnswered: [],
};

/** Suggestions, overload warnings, conflicts and insights per day, by proactivity level. */
export const DAILY_CAP: Record<Proactivity, number> = { quiet: 1, balanced: 3, active: 6 };

export function createInitialState(now: number, settings: Settings = DEFAULT_SETTINGS): AppState {
  return {
    version: STATE_VERSION,
    now,
    events: [],
    tasks: [],
    prompts: [],
    toasts: [],
    outbox: [],
    settings,
    learning: { ...DEFAULT_LEARNING, pace: {}, outcomes: {}, insightsAnswered: [] },
    handled: {},
    promptsShown: {},
    freed: [],
    reminded: {},
    undo: [],
    log: [{ t: now, type: 'session_start', data: { condition: settings.study?.condition ?? 'A' } }],
    decisions: [],
    chat: [],
    reflections: [],
  };
}
