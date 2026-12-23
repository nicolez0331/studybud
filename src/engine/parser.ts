// Text-to-schedule: turns a typed line into a task or an event.
// Rule-based so it works offline; src/engine/llm.ts can refine it with a language model.
//
//   "Essay draft due Fri, ~3 h"            → task, due Friday 23:59, 3 h of work
//   "Lab report due tomorrow 17:00 worth 20%" → task with a higher weight
//   "Team meeting Wed 15:30-16:30"         → event
//   "Gym every Mon, Wed, Fri 17:30 1h"     → weekly event
//   "Stats midterm Fri 10:00"              → exam event (the assistant adds a review plan)

import type { EventKind, TaskKind } from '../types';
import { detectKind } from './kinds';
import { addDays, atMinutes, MIN, startOfDay, startOfWeek } from './time';

export interface ParseResult {
  kind: 'task' | 'event';
  title: string;
  weight: number;
  /** Tasks */
  due?: number;
  effortMin?: number;
  /** True when the student gave no estimate (the kind's default is used). */
  effortGuessed?: boolean;
  taskKind?: TaskKind;
  /** Events */
  start?: number;
  end?: number;
  eventKind?: EventKind;
  repeatDays?: number[];
  /** Things the parser had to guess, shown to the student before saving. */
  assumptions: string[];
  confidence: number;
}

const WD = '(mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)';
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WD_INDEX: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MONTH_INDEX: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

const KIND_WORDS: [EventKind, RegExp][] = [
  ['exam', /\b(exam|midterm|final exam|finals|quiz|test)\b/i],
  ['class', /\b(lecture|class|seminar|tutorial|course|recitation|lab session)\b/i],
  ['meeting', /\b(meeting|meet|call|sync|interview|office hours|appointment|consultation)\b/i],
  ['personal', /\b(gym|workout|run|running|yoga|swim|swimming|football|basketball|badminton|dinner|lunch|breakfast|party|movie|concert|date|club|church|family|friends?|game)\b/i],
];
const TASK_WORDS = /\b(essay|report|homework|hw\d*|assignment|problem set|ps\s?\d+|project|paper|thesis|slides|presentation|reading|read|review|study|prepare|prep)\b/i;

function wdIndex(word: string): number {
  return WD_INDEX[word.slice(0, 3).toLowerCase()];
}

function toMinutes(h: number, m: number, ampm?: string): number | null {
  let hh = h;
  if (ampm) {
    const a = ampm.toLowerCase();
    if (a === 'pm' && hh < 12) hh += 12;
    if (a === 'am' && hh === 12) hh = 0;
  }
  if (hh === 24 && m === 0) return 23 * 60 + 59;
  if (hh > 23 || m > 59) return null;
  return hh * 60 + m;
}

export function parseQuickAdd(input: string, now: number): ParseResult {
  let text = ` ${input.trim()} `;
  const assumptions: string[] = [];
  let confidence = 1;

  // Remove the first match of re from the text (only if it passes the check).
  const take = (re: RegExp, ok: (m: RegExpMatchArray) => boolean = () => true): RegExpMatchArray | null => {
    const m = text.match(re);
    if (!m || m.index === undefined || !ok(m)) return null;
    text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
    return m;
  };

  // Weight from "worth 20%", "(15%)" or "important"
  let weight = 3;
  const pct = take(/\(?\s*(?:worth\s+)?(\d{1,3})\s*%\s*\)?/i);
  if (pct) {
    const p = Number(pct[1]);
    weight = p >= 30 ? 5 : p >= 20 ? 4 : p >= 10 ? 3 : p >= 5 ? 2 : 1;
  }
  if (take(/\b(very important|urgent)\b|!!+/i)) weight = 5;
  else if (take(/\bimportant\b|!/i)) weight = Math.max(weight, 4);

  // Weekly repetition: "every Mon, Wed and Fri", "every weekday"
  let repeatDays: number[] | undefined;
  const everyAt = text.search(/\bevery\b/i);
  if (everyAt >= 0) {
    let rest = text.slice(everyAt + 'every'.length);
    const token = new RegExp(`^\\s*(?:,|and|&|/|\\+)?\\s*${WD}s?\\b`, 'i');
    const days: number[] = [];
    let consumed = 0;
    for (let m = rest.match(token); m; m = rest.match(token)) {
      days.push(wdIndex(m[1]));
      consumed += m[0].length;
      rest = rest.slice(m[0].length);
    }
    if (!days.length) {
      const m = rest.match(/^\s*(day|weekday)s?\b/i);
      if (m) {
        days.push(...(m[1].toLowerCase() === 'day' ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5]));
        consumed = m[0].length;
      }
    }
    if (days.length) {
      repeatDays = [...new Set(days)].sort((a, b) => a - b);
      text = `${text.slice(0, everyAt)} ${text.slice(everyAt + 'every'.length + consumed)}`;
    }
  }

  // Time range: "15:30-16:30", "9:50 – 11:25", "2-4pm"
  let startMin: number | undefined;
  let endMin: number | undefined;
  const range = take(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|—|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i,
    (m) => Boolean(m[2] || m[5] || m[3] || m[6]),
  );
  if (range) {
    const startAmPm = range[3] || (range[6] && Number(range[1]) <= Number(range[4]) ? range[6] : undefined);
    startMin = toMinutes(Number(range[1]), Number(range[2] ?? 0), startAmPm) ?? undefined;
    endMin = toMinutes(Number(range[4]), Number(range[5] ?? 0), range[6]) ?? undefined;
  }

  // Duration: "~3 h", "90 min", "1.5h", "1h30"
  let effortMin: number | undefined;
  const hm = take(/(?:~|about|approx\.?|for)?\s*\b(\d+)\s*h(?:ours?|rs?)?\s*(\d{1,2})\s*m(?:in(?:utes?)?)?\b/i);
  if (hm) effortMin = Number(hm[1]) * 60 + Number(hm[2]);
  else {
    const d = take(/(?:~|about|approx\.?|for)?\s*\b(\d+(?:[.,]\d+)?)\s*(h|hrs?|hours?|mins?|minutes?|m)\b/i);
    if (d) {
      const v = parseFloat(d[1].replace(',', '.'));
      effortMin = /^h/i.test(d[2]) ? Math.round(v * 60) : Math.round(v);
    }
  }

  // Single time: "17:00", "5pm", "at 9:50", "noon"
  if (startMin === undefined) {
    const t = take(/\b(?:at\s+)?(\d{1,2}):(\d{2})\s*(am|pm)?\b|\b(?:at\s+)?(\d{1,2})\s*(am|pm)\b/i);
    if (t) startMin = (t[1] ? toMinutes(Number(t[1]), Number(t[2]), t[3]) : toMinutes(Number(t[4]), 0, t[5])) ?? undefined;
    else if (take(/\bnoon\b/i)) startMin = 12 * 60;
    else if (take(/\bmidnight\b/i)) startMin = 23 * 60 + 59;
  }

  // Date
  let date: number | undefined;
  let weekdayBased = false;
  const rel = take(/\b(today|tonight|tomorrow|tmrw|tmr)\b/i);
  if (rel) {
    const w = rel[1].toLowerCase();
    date = w === 'today' || w === 'tonight' ? startOfDay(now) : addDays(startOfDay(now), 1);
    if (w === 'tonight' && startMin === undefined) startMin = 20 * 60;
  }
  if (date === undefined) {
    // "in 3 days", "in two weeks", "in a week"
    const N: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10 };
    const d = take(/\bin\s+(\d{1,2}|an?|one|two|three|four|five|six|seven|ten)\s+(days?|weeks?)\b/i);
    if (d) date = addDays(startOfDay(now), (N[d[1].toLowerCase()] ?? Number(d[1])) * (/^w/i.test(d[2]) ? 7 : 1));
  }
  if (date === undefined) {
    const wd = take(new RegExp(`\\b(next\\s+|this\\s+)?${WD}\\b`, 'i'));
    if (wd) {
      const target = wdIndex(wd[2]);
      if (wd[1] && /next/i.test(wd[1])) {
        date = addDays(startOfWeek(now), 7 + ((target + 6) % 7));
      } else {
        const ahead = (target - new Date(now).getDay() + 7) % 7;
        date = addDays(startOfDay(now), ahead);
        weekdayBased = true;
      }
    }
  }
  if (date === undefined) {
    const md = take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}\\b|\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'i'));
    if (md) {
      const day = Number(md[1] ?? md[4]);
      const month = MONTH_INDEX[(md[2] ?? md[3]).slice(0, 3).toLowerCase()];
      const year = new Date(now).getFullYear();
      let t = new Date(year, month, day).getTime();
      if (t < startOfDay(now) - 60 * 24 * 60 * MIN) t = new Date(year + 1, month, day).getTime();
      date = t;
    }
  }
  if (date === undefined) {
    const iso = take(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
    if (iso) date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])).getTime();
  }
  if (date === undefined) {
    const eu = take(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})?/);
    if (eu) {
      const year = eu[3] ? Number(eu[3]) : new Date(now).getFullYear();
      date = new Date(year, Number(eu[2]) - 1, Number(eu[1])).getTime();
    }
  }

  // Task or event?
  const isDue = /\b(due|deadline|submit|hand in|by)\b/i.test(input);
  let eventKind: EventKind | undefined;
  for (const [kind, re] of KIND_WORDS) {
    if (re.test(input)) {
      eventKind = kind;
      break;
    }
  }
  let kind: 'task' | 'event';
  if (isDue) kind = 'task';
  else if (startMin !== undefined || repeatDays) kind = eventKind || !TASK_WORDS.test(input) || range ? 'event' : 'task';
  else kind = 'task';
  if (eventKind === 'exam' && !isDue && startMin !== undefined) kind = 'event';

  // Title = whatever is left
  while (take(/\b(due|deadline|submit by|submit|hand in|by|every|next|at|on|from|for|about|approx\.?)\b(?=\s*[,.;]?\s*$|\s+[,.;]|\s*$)/i)) {
    // strip trailing connector words
  }
  take(/\b(due|deadline|submit by|hand in)\b/i);
  let title = text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/^[\s,.;:–—~-]+|[\s,.;:–—~-]+$/g, '')
    .replace(/\s+(by|at|on|for|from|every|~)$/i, '')
    .replace(/^(at|on|by)\s+/i, '')
    .replace(/^(?:i\s+have|i['’]ve\s+got|i\s+got|there\s+is|there['’]s)\s+(?:(?:an?|my|the)\s+)?/i, '')
    .trim();
  if (!title) title = kind === 'task' ? 'New task' : 'New event';
  title = title.charAt(0).toUpperCase() + title.slice(1);

  if (kind === 'task') {
    let dueDay = date;
    if (dueDay === undefined) {
      dueDay = addDays(startOfDay(now), 7);
      assumptions.push('No due date found: set to one week from today');
      confidence -= 0.3;
    }
    let due = atMinutes(dueDay, startMin ?? 23 * 60 + 59);
    if (due <= now && weekdayBased) due = addDays(due, 7);
    const taskKind = detectKind(title);
    let effortGuessed = false;
    if (effortMin === undefined) {
      effortGuessed = true;
      confidence -= 0.2;
    }
    return { kind, title, due, effortMin, effortGuessed, taskKind, weight, assumptions, confidence: Math.max(0, confidence) };
  }

  let day = date;
  if (day === undefined && repeatDays) {
    const today = new Date(now).getDay();
    const ahead = Math.min(...repeatDays.map((d) => (d - today + 7) % 7));
    day = addDays(startOfDay(now), ahead);
  }
  if (day === undefined) {
    day = startOfDay(now);
    assumptions.push('No date: set to today');
    confidence -= 0.2;
  }
  if (startMin === undefined) {
    startMin = 9 * 60;
    assumptions.push('No time: set to 09:00');
    confidence -= 0.3;
  }
  const start = atMinutes(day, startMin);
  let end = endMin !== undefined ? atMinutes(day, endMin) : start + (effortMin ?? (eventKind === 'exam' ? 120 : 60)) * MIN;
  if (end <= start) end = start + 60 * MIN;
  return {
    kind,
    title,
    weight,
    start,
    end,
    eventKind: eventKind ?? 'other',
    repeatDays,
    assumptions,
    confidence: Math.max(0, confidence),
  };
}
