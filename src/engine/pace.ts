// "Learns your pace": the planning fallacy fix.
// People underestimate how long work takes (Buehler, Griffin & Ross, 1994). Each time a task is
// done, StudyBud asks how long it really took and keeps a smoothed ratio per kind of work.
// New tasks are then planned with the student's real pace instead of their optimistic guess.

import type { Learning, PaceStat, TaskKind } from '../types';
import { KIND_PLURAL } from './kinds';

const ALPHA = 0.35;
const MIN_RATIO = 0.5;
const MAX_RATIO = 2.5;
/** Samples needed before a kind's own pace is used (the overall pace needs a few more). */
const MIN_KIND = 2;
const MIN_ALL = 3;

const clamp = (x: number) => Math.min(MAX_RATIO, Math.max(MIN_RATIO, x));
const round5 = (n: number) => Math.max(5, Math.round(n / 5) * 5);

function update(stat: PaceStat | undefined, ratio: number): PaceStat {
  if (!stat || stat.n === 0) return { ratio: clamp(ratio), n: 1 };
  return { ratio: clamp(stat.ratio + ALPHA * (ratio - stat.ratio)), n: stat.n + 1 };
}

export function learnPace(learning: Learning, kind: TaskKind, estimateMin: number, actualMin: number): Learning {
  if (estimateMin <= 0 || actualMin <= 0) return learning;
  const ratio = clamp(actualMin / estimateMin);
  return {
    ...learning,
    pace: { ...learning.pace, [kind]: update(learning.pace[kind], ratio) },
    paceAll: update(learning.paceAll, ratio),
  };
}

export interface PaceInfo {
  ratio: number;
  n: number;
  /** Where the ratio comes from: this kind of work, all work, or nothing learned yet. */
  source: 'kind' | 'all' | 'none';
}

export function paceFor(learning: Learning, kind: TaskKind): PaceInfo {
  const k = learning.pace[kind];
  if (k && k.n >= MIN_KIND) return { ratio: k.ratio, n: k.n, source: 'kind' };
  if (learning.paceAll.n >= MIN_ALL) return { ratio: learning.paceAll.ratio, n: learning.paceAll.n, source: 'all' };
  return { ratio: 1, n: k?.n ?? 0, source: 'none' };
}

/** Planned time for an estimate. Small differences (under 10 %) are ignored. */
export function applyPace(estimateMin: number, ratio: number): number {
  if (Math.abs(ratio - 1) < 0.1) return round5(estimateMin);
  return round5(estimateMin * ratio);
}

export function fmtRatio(ratio: number): string {
  return `${(Math.round(ratio * 10) / 10).toFixed(1)}×`;
}

/** "Your essays and reports take about 1.4× your estimate." */
export function paceSentence(kind: TaskKind, info: PaceInfo): string | null {
  if (info.source === 'none' || Math.abs(info.ratio - 1) < 0.1) return null;
  const what = info.source === 'kind' ? `your ${KIND_PLURAL[kind]}` : 'your tasks';
  return info.ratio > 1
    ? `${what.charAt(0).toUpperCase()}${what.slice(1)} usually take about ${fmtRatio(info.ratio)} your estimate.`
    : `${what.charAt(0).toUpperCase()}${what.slice(1)} usually go faster than you expect (${fmtRatio(info.ratio)}).`;
}
