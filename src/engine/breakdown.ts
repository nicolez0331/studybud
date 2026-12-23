// Task breakdown: splits a task into steps the student can actually start ("Analyse the data",
// "Write the draft") instead of one big block. Built-in templates per kind of work, refined by
// words in the title; a connected AI model writes steps for the specific task (see llm.ts).

import type { TaskKind, TaskStep } from '../types';
import { uid } from './ids';

type Template = [string, number][];

/** Matched against the task title first (most specific wins). */
const BY_TITLE: [RegExp, Template][] = [
  [/\blab\b.*\breport\b|\blab report\b/i, [['Analyse the results', 0.3], ['Write methods and results', 0.4], ['Discussion and final check', 0.3]]],
  [/\b(slides|deck|presentation|pitch|talk)\b/i, [['Story and structure', 0.25], ['Build the slides', 0.5], ['Rehearse', 0.25]]],
  [/\bposter\b/i, [['Content and layout', 0.35], ['Make the poster', 0.45], ['Proofread and print', 0.2]]],
  [/\bproposal\b/i, [['Research and outline', 0.3], ['Write the draft', 0.45], ['Revise and submit', 0.25]]],
  [/\b(review|summary|summari[sz]e)\b/i, [['Read and mark key points', 0.5], ['Write the summary', 0.5]]],
  [/\b(report|memo)\b/i, [['Gather material and outline', 0.3], ['Write the draft', 0.45], ['Edit and submit', 0.25]]],
];

const BY_KIND: Partial<Record<TaskKind, Template>> = {
  essay: [['Outline and sources', 0.25], ['Write the first draft', 0.5], ['Revise and submit', 0.25]],
  exam: [['Review notes', 0.3], ['Practice problems', 0.45], ['Mock test, weak spots', 0.25]],
  presentation: [['Story and structure', 0.25], ['Build the slides', 0.5], ['Rehearse', 0.25]],
  project: [['Plan the work', 0.2], ['Build', 0.55], ['Test and polish', 0.25]],
};

const round5 = (n: number) => Math.max(5, Math.round(n / 5) * 5);
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function evenParts(total: number, n: number, label: (i: number, n: number) => string): TaskStep[] {
  if (n <= 1) return [{ id: uid('step'), title: 'Work session', minutes: total }];
  const base = round5(total / n);
  return Array.from({ length: n }, (_, i) => ({
    id: uid('step'),
    title: label(i, n),
    minutes: i === n - 1 ? Math.max(5, total - base * (n - 1)) : base,
  }));
}

function fromTemplate(template: Template, total: number): TaskStep[] {
  const steps = template.map(([name, share]) => ({ id: uid('step'), title: name, minutes: round5(total * share) }));
  const diff = total - steps.reduce((s, x) => s + x.minutes, 0);
  steps[steps.length - 1].minutes = Math.max(5, steps[steps.length - 1].minutes + diff);
  return steps;
}

export function breakdown(kind: TaskKind, effortMin: number, title = ''): TaskStep[] {
  const total = Math.max(15, Math.round(effortMin));
  if (total < 60) return [{ id: uid('step'), title: kind === 'reading' ? 'Read and take notes' : 'Work session', minutes: total }];

  const byTitle = kind !== 'exam' && kind !== 'reading' ? BY_TITLE.find(([re]) => re.test(title))?.[1] : undefined;
  if (byTitle) return fromTemplate(byTitle, total);
  if (kind === 'assignment') return evenParts(total, clamp(Math.round(total / 80), 1, 6), (i, n) => `Part ${i + 1} of ${n}`);
  if (kind === 'reading') {
    return total <= 90 ? [{ id: uid('step'), title: 'Read and take notes', minutes: total }] : evenParts(total, Math.ceil(total / 75), (i, n) => `Read part ${i + 1} of ${n}`);
  }
  const template = BY_KIND[kind];
  if (template) return fromTemplate(template, total);
  if (total <= 90) return [{ id: uid('step'), title: 'Work session', minutes: total }];
  return evenParts(total, clamp(Math.ceil(total / 90), 2, 6), (i, n) => `Session ${i + 1} of ${n}`);
}

/** Scale existing steps to a new total (keeps the step names). */
export function rescaleSteps(steps: TaskStep[], total: number): TaskStep[] {
  const sum = steps.reduce((s, x) => s + x.minutes, 0);
  if (!steps.length || sum <= 0) return steps;
  const scaled = steps.map((s) => ({ ...s, minutes: round5((s.minutes / sum) * total) }));
  const diff = total - scaled.reduce((s, x) => s + x.minutes, 0);
  scaled[scaled.length - 1].minutes = Math.max(5, scaled[scaled.length - 1].minutes + diff);
  return scaled;
}
