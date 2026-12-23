// Prioritization: ranks open tasks by deadline, importance and remaining work.

import type { Task } from '../types';
import { DAY } from './time';

export function remainingMin(task: Task): number {
  return Math.max(0, task.effortMin - task.doneMin);
}

/** Higher = more urgent. Close deadlines dominate, then importance, then remaining work. */
export function priorityScore(task: Task, now: number): number {
  const daysLeft = Math.max(0, (task.due - now) / DAY);
  const hoursLeftOfWork = remainingMin(task) / 60;
  return 40 / (daysLeft + 1) + task.weight * 6 + Math.min(hoursLeftOfWork, 10) * 1.5;
}

export function sortByPriority(tasks: Task[], now: number): Task[] {
  return [...tasks].sort((a, b) => priorityScore(b, now) - priorityScore(a, now));
}

export const IMPORTANCE: { label: string; weight: number }[] = [
  { label: 'Low', weight: 2 },
  { label: 'Normal', weight: 3 },
  { label: 'High', weight: 5 },
];

export function importanceLabel(weight: number): string {
  return weight >= 5 ? 'High' : weight <= 2 ? 'Low' : 'Normal';
}
