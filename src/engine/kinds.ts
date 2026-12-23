// Kinds of work. The kind decides how a task is split into steps, which time of day suits it,
// and which "pace" the assistant has learned for it.

import type { TaskKind } from '../types';

export const TASK_KINDS: TaskKind[] = ['assignment', 'essay', 'reading', 'exam', 'project', 'presentation', 'other'];

export const KIND_LABEL: Record<TaskKind, string> = {
  assignment: 'Problem set / homework',
  essay: 'Essay / report',
  reading: 'Reading',
  exam: 'Exam prep',
  project: 'Project',
  presentation: 'Presentation',
  other: 'Other',
};

/** Plural used in sentences: "your essays take…" */
export const KIND_PLURAL: Record<TaskKind, string> = {
  assignment: 'problem sets',
  essay: 'essays and reports',
  reading: 'readings',
  exam: 'exam prep',
  project: 'projects',
  presentation: 'presentations',
  other: 'other tasks',
};

const PATTERNS: [TaskKind, RegExp][] = [
  ['exam', /\b(exam|midterm|final|test|quiz)\b/i],
  ['presentation', /\b(slides|presentation|pitch|poster|talk|deck)\b/i],
  ['essay', /\b(essay|report|paper|thesis|article|memo|proposal|write[- ]?up|writing|reflection)\b/i],
  ['assignment', /\b(ps\s?\d*|problem sets?|homework|hw\s?\d*|assignment|exercises?|worksheet|lab)\b/i],
  ['reading', /\b(read|reading|chapter|chapters|book|article review)\b/i],
  ['project', /\b(project|prototype|app|code|coding|build|group work)\b/i],
];

export function detectKind(title: string): TaskKind {
  for (const [kind, re] of PATTERNS) if (re.test(title)) return kind;
  return 'other';
}

/** Hard work goes into the student's best hours; light work fills the rest. */
export function isHard(kind: TaskKind): boolean {
  return kind === 'assignment' || kind === 'essay' || kind === 'exam' || kind === 'project';
}

/** A sensible default when the student gives no estimate. */
export const DEFAULT_ESTIMATE: Record<TaskKind, number> = {
  assignment: 180,
  essay: 240,
  reading: 60,
  exam: 360,
  project: 300,
  presentation: 180,
  other: 60,
};
