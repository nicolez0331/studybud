// Everything stays in this browser (localStorage). No server, no account.
// Data saved by the earlier StudyRoute version (v5) is carried over once.

import { createInitialState, DEFAULT_SETTINGS, STATE_VERSION } from '../engine/state';
import { addChat } from '../engine/actions';
import { LINK_PARTICIPANT, STUDY_LINK } from '../study';
import type { AppState, Settings, StudyCondition } from '../types';

// Each study link keeps its own data, so version A and B never mix.
const studyKey = (v: StudyCondition) => `studybud:v6:${v}`;
const KEY = STUDY_LINK ? studyKey(STUDY_LINK) : 'studybud:v6';
const OLD_KEY = 'studyroute:v5';

/** Bring an older saved state up to date (new settings get their defaults). */
export function migrate(raw: unknown): AppState | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as AppState & { settings: Settings & { reminderStyle?: string } };
  if (!Array.isArray(s.events) || !Array.isArray(s.tasks) || !s.settings) return null;
  if (s.version === STATE_VERSION) return s;
  if (s.version !== 5) return null;
  const { reminderStyle, ...old } = s.settings;
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    ...old,
    sessionReminderMin: reminderStyle === 'digest' ? 0 : 10,
    delivery: reminderStyle === 'digest' ? 'digest' : 'breaks',
    study: { participant: '', condition: 'A' as const },
  };
  return { ...s, version: STATE_VERSION, settings };
}

/** On a study link the version always follows the link, whatever was saved or restored. */
export function lockVersion(s: AppState): AppState {
  if (!STUDY_LINK) return s;
  const participant = LINK_PARTICIPANT || s.settings.study?.participant || '';
  return { ...s, settings: { ...s.settings, study: { participant, condition: STUDY_LINK } } };
}

/** First visit to the second study link: keep the routine and classes, start without tasks or plans. */
export function freshFrom(other: AppState, now: number): AppState {
  const s = lockVersion(createInitialState(now, { ...other.settings }));
  const events = other.events.filter((e) => e.kind !== 'study');
  return addChat(
    { ...s, events },
    { role: 'assistant', text: 'Hi! This is a fresh start: your classes and settings are here, but no tasks yet. Tell me about a deadline, like “Essay due Friday, about 4 h”, and I’ll plan it.' },
  );
}

function loadOther(now: number): AppState | null {
  if (!STUDY_LINK) return null;
  const raw = localStorage.getItem(studyKey(STUDY_LINK === 'A' ? 'B' : 'A'));
  const other = raw ? migrate(JSON.parse(raw)) : null;
  return other?.settings.onboarded && !other.settings.sample ? freshFrom(other, now) : null;
}

export function loadState(now: number): AppState {
  try {
    const raw = localStorage.getItem(KEY) ?? (STUDY_LINK ? null : localStorage.getItem(OLD_KEY));
    if (raw) {
      const s = migrate(JSON.parse(raw));
      if (s) return lockVersion({ ...s, now, toasts: [], outbox: [] });
    }
    const carried = loadOther(now);
    if (carried) return carried;
  } catch {
    // Corrupt or blocked storage: start fresh.
  }
  return createInitialState(now);
}

export function saveState(s: AppState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...s, toasts: [], outbox: [] }));
  } catch {
    // Storage full or blocked: the session still works, it just won't survive a reload.
  }
}

/** Check a backup file before restoring it. */
export function parseBackup(text: string): AppState | null {
  try {
    return migrate(JSON.parse(text));
  } catch {
    return null;
  }
}

export function download(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
