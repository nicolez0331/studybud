// "What should I do now?" The answer shown at the top of Today and in chat.

import type { AppState, CalEvent, Task } from '../types';
import { deficitMin } from './planner';
import { sortByPriority } from './priority';
import { freeSlots, isBusy } from './scheduler';
import { atMinutes, durMin, fmtDue, fmtTime, inMinuteWindow, MIN, minutesOfDay, startOfDay } from './time';

export type NowMode = 'focus' | 'quiet' | 'event' | 'break' | 'study' | 'free' | 'idle';

export interface NowInfo {
  mode: NowMode;
  title: string;
  detail: string;
  event?: CalEvent;
  next?: CalEvent;
  /** Suggested work for a free window. */
  task?: Task;
  /** A planned session that could be pulled forward into the free window. */
  pull?: CalEvent;
  minutes?: number;
  until?: number;
}

export function nextEvent(state: AppState, now: number): CalEvent | undefined {
  return state.events.filter((e) => isBusy(e) && e.start > now).sort((a, b) => a.start - b.start)[0];
}

/** A day the student took off ("I'm sick today"), kept free by an accepted plan. */
export function isRestDay(e: CalEvent): boolean {
  return e.kind === 'personal' && (e.title === 'Sick day' || e.title === 'Day off');
}

interface Window {
  label: string;
  start: number;
  end: number;
}

/** Meals and kept-free times on the day of `now` (never planned over, and the assistant stays quiet then). */
function breaksToday(state: AppState, now: number): Window[] {
  const day = startOfDay(now);
  const weekday = new Date(now).getDay();
  const out: Window[] = state.settings.protectedTimes.map((p) => ({ label: p.label, start: atMinutes(day, p.startMin), end: atMinutes(day, p.endMin) }));
  for (const b of state.settings.blockedTimes) if (b.days.includes(weekday)) out.push({ label: b.label, start: atMinutes(day, b.startMin), end: atMinutes(day, b.endMin) });
  return out;
}

export function nowInfo(state: AppState, now: number): NowInfo {
  const next = nextEvent(state, now);
  if (state.focus && now < state.focus.end) {
    return { mode: 'focus', title: state.focus.title, detail: `Focus until ${fmtTime(state.focus.end)}`, until: state.focus.end, next };
  }
  const { bedMin, wakeMin } = state.settings;
  if (inMinuteWindow(minutesOfDay(now), bedMin, wakeMin)) {
    return { mode: 'quiet', title: 'Time to rest', detail: next ? `Next: ${next.title} at ${fmtTime(next.start)}` : 'Nothing planned next', next };
  }
  const current = state.events.filter((e) => isBusy(e) && e.start <= now && now < e.end).sort((a, b) => (a.kind === 'study' ? 1 : 0) - (b.kind === 'study' ? 1 : 0))[0];
  if (current?.kind === 'study') {
    return { mode: 'study', title: current.title, detail: `Until ${fmtTime(current.end)}`, event: current, until: current.end, next };
  }
  if (current && isRestDay(current)) {
    return { mode: 'break', title: current.title, detail: 'Nothing is planned for the rest of the day. Rest well.', event: current, until: current.end };
  }
  if (current) {
    return { mode: 'event', title: current.title, detail: `Until ${fmtTime(current.end)}${current.location ? `, ${current.location}` : ''}`, event: current, until: current.end, next };
  }

  const breaks = breaksToday(state, now);
  const inBreak = breaks.find((b) => b.start <= now && now < b.end);
  if (inBreak) {
    return { mode: 'break', title: inBreak.label, detail: `Until ${fmtTime(inBreak.end)}. Nothing is planned for this time.${next ? ` Next: ${next.title} at ${fmtTime(next.start)}.` : ''}`, until: inBreak.end, next };
  }

  // Free right now: until the next class or session, meal, kept-free time or the end of the study day.
  const nextBreak = breaks.filter((b) => b.start > now).sort((a, b) => a.start - b.start)[0];
  const windowEnd = Math.min(next?.start ?? Infinity, nextBreak?.start ?? Infinity, atMinutes(now, state.settings.dayEndMin));
  const free = windowEnd > now ? durMin(now, windowEnd) : 0;
  const upTo = nextBreak && nextBreak.start === windowEnd ? ` until ${nextBreak.label.toLowerCase()}` : '';
  if (free >= 25) {
    const open = sortByPriority(
      state.tasks.filter((t) => !t.completedAt && t.due > now),
      now,
    );
    const minutes = Math.min(free - 5, state.settings.sessionMaxMin);
    const unplanned = open.find((t) => deficitMin(state.events, t) >= 15);
    if (unplanned) {
      return {
        mode: 'free',
        title: `${fmtFree(free)} free${upTo}`,
        detail: `Best use: ${unplanned.title}. It’s due ${fmtDue(unplanned.due, now)} and part of it has no time planned yet.`,
        task: unplanned,
        minutes: Math.min(minutes, deficitMin(state.events, unplanned)),
        until: windowEnd,
        next,
      };
    }
    for (const t of open) {
      const pull = state.events
        .filter((e) => e.kind === 'study' && e.taskId === t.id && e.status === 'planned' && e.start > windowEnd && !e.protected)
        .sort((a, b) => a.start - b.start)[0];
      if (pull && durMin(pull.start, pull.end) <= free - 5) {
        return {
          mode: 'free',
          title: `${fmtFree(free)} free${upTo}`,
          detail: `You could get ahead: ${pull.title} is planned for ${fmtTime(pull.start)} ${dayWord(pull.start, now)}.`,
          task: t,
          pull,
          minutes: durMin(pull.start, pull.end),
          until: windowEnd,
          next,
        };
      }
    }
    return { mode: 'free', title: `${fmtFree(free)} free${upTo}`, detail: open.length ? 'Everything is planned. Enjoy the break.' : 'No open tasks. Enjoy the free time.', until: windowEnd, next };
  }
  const soon = nextBreak && (!next || nextBreak.start < next.start) ? { title: nextBreak.label, start: nextBreak.start } : next;
  return { mode: 'idle', title: soon ? `Next: ${soon.title}` : 'Nothing else today', detail: soon ? `At ${fmtTime(soon.start)}` : 'Enjoy the rest of the day.', next };
}

function fmtFree(min: number): string {
  if (min >= 180) return `${Math.floor(min / 60)}+ hours`;
  if (min >= 60) return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
  return `${min} min`;
}

function dayWord(t: number, now: number): string {
  const d = Math.round((new Date(t).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  return ['on Sunday', 'on Monday', 'on Tuesday', 'on Wednesday', 'on Thursday', 'on Friday', 'on Saturday'][new Date(t).getDay()];
}

/** Free study minutes left today (for the greeting line). */
export function freeToday(state: AppState, now: number): number {
  return freeSlots(state.events, now, atMinutes(now, state.settings.dayEndMin), state.settings).reduce((s, x) => s + durMin(x.start, x.end), 0);
}

export function minutesUntil(t: number, now: number): number {
  return Math.max(0, Math.round((t - now) / MIN));
}
