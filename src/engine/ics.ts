// Calendar files (.ics): import a timetable from the university system, Google or Outlook, and
// export StudyBud's plan so it shows up in the student's normal calendar app.
// Supports the common subset: single events, all-day events (skipped), and weekly or daily RRULEs.

import type { CalEvent, EventKind } from '../types';
import { uid } from './ids';
import { addDays, DAY, MIN, startOfWeek } from './time';

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

function unescape(v: string): string {
  return v.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim();
}

/** Parse DTSTART/DTEND values. UTC ("…Z") is converted; TZID and floating times are read as local time. */
function parseDate(value: string): { t: number; allDay: boolean } | null {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss, z] = m;
  if (!hh) return { t: new Date(Number(y), Number(mo) - 1, Number(d)).getTime(), allDay: true };
  const args = [Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss ?? 0)] as const;
  return { t: z ? Date.UTC(...args) : new Date(...args).getTime(), allDay: false };
}

function parseDuration(v: string): number {
  const m = v.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
  if (!m) return 60 * MIN;
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * MIN;
}

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export function kindFromTitle(title: string): EventKind {
  if (/\b(exam|midterm|final|quiz|test)\b/i.test(title)) return 'exam';
  if (/\b(meeting|meet|call|sync|office hours|appointment|interview)\b/i.test(title)) return 'meeting';
  if (/\b(gym|workout|run|yoga|swim|football|basketball|badminton|dinner|lunch|party|club|church|family|friends)\b/i.test(title)) return 'personal';
  return 'class';
}

export interface IcsResult {
  events: CalEvent[];
  skipped: number;
}

/** Read events from .ics text, expanding repeats from `from` up to `until`. */
export function parseIcs(text: string, from: number, until: number): IcsResult {
  const lines = unfold(text);
  const events: CalEvent[] = [];
  let skipped = 0;
  let cur: Record<string, { value: string; params: string }> | null = null;
  const exdates = new Set<number>();

  const flush = () => {
    if (!cur) return;
    const summary = unescape(cur.SUMMARY?.value ?? 'Untitled');
    const start = cur.DTSTART ? parseDate(cur.DTSTART.value) : null;
    if (!start || start.allDay) {
      skipped++;
      return;
    }
    let end = cur.DTEND ? parseDate(cur.DTEND.value)?.t : undefined;
    if (end === undefined) end = start.t + (cur.DURATION ? parseDuration(cur.DURATION.value) : 60 * MIN);
    const length = Math.max(15 * MIN, end - start.t);
    const location = cur.LOCATION ? unescape(cur.LOCATION.value) : undefined;
    const kind = kindFromTitle(summary);
    const rrule = cur.RRULE?.value;
    const base = { title: summary, kind, location: location || undefined, source: 'import' as const };

    if (!rrule) {
      if (start.t + length > from && start.t < until) events.push({ id: uid('ev'), ...base, start: start.t, end: start.t + length });
      return;
    }
    const rule = Object.fromEntries(rrule.split(';').map((kv) => kv.split('=') as [string, string]));
    const freq = rule.FREQ;
    if (freq !== 'WEEKLY' && freq !== 'DAILY') {
      skipped++;
      return;
    }
    const interval = Math.max(1, Number(rule.INTERVAL ?? 1));
    const ruleUntil = rule.UNTIL ? (parseDate(rule.UNTIL)?.t ?? until) : until;
    const last = Math.min(until, ruleUntil);
    const count = rule.COUNT ? Number(rule.COUNT) : Infinity;
    const startDate = new Date(start.t);
    const occurrences: number[] = [];
    let days: number[] | undefined;
    if (freq === 'DAILY') {
      for (let s = start.t, i = 0; s <= last && i < count; s = addDays(s, interval), i++) occurrences.push(s);
    } else {
      days = rule.BYDAY ? rule.BYDAY.split(',').map((c) => DAY_CODES.indexOf(c.slice(-2))).filter((d) => d >= 0) : [startDate.getDay()];
      const ordered = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      const weekStart = startOfWeek(start.t);
      let made = 0;
      for (let w = 0; made < count; w += interval) {
        const wStart = addDays(weekStart, w * 7);
        if (wStart > last) break;
        for (const d of ordered) {
          const s = new Date(addDays(wStart, (d + 6) % 7)).setHours(startDate.getHours(), startDate.getMinutes(), 0, 0);
          if (s < start.t) continue;
          if (s > last || made >= count) break;
          made++;
          occurrences.push(s);
        }
      }
    }
    const seriesId = uid('ser');
    for (const s of occurrences) {
      if (exdates.has(s) || s + length <= from || s >= until) continue;
      events.push({ id: uid('ev'), ...base, start: s, end: s + length, seriesId, repeatDays: days });
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line === 'BEGIN:VEVENT') {
      cur = {};
      exdates.clear();
      continue;
    }
    if (line === 'END:VEVENT') {
      flush();
      cur = null;
      continue;
    }
    if (!cur) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const head = line.slice(0, colon);
    const value = line.slice(colon + 1);
    const [name, ...params] = head.split(';');
    if (name === 'EXDATE') {
      for (const v of value.split(',')) {
        const d = parseDate(v);
        if (d) exdates.add(d.t);
      }
      continue;
    }
    cur[name.toUpperCase()] = { value, params: params.join(';') };
  }
  return { events: dedupe(events), skipped };
}

function dedupe(events: CalEvent[]): CalEvent[] {
  const seen = new Set<string>();
  return events.filter((e) => {
    const k = `${e.title}|${e.start}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function stamp(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}00Z`;
}

function escape(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

/** Planned study sessions (and optionally everything else) as an .ics file. */
export function exportIcs(events: CalEvent[], now: number, includeAll: boolean): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//StudyBud//Study plan//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:StudyBud'];
  for (const e of events) {
    if (e.end < now - 7 * DAY) continue;
    if (e.kind === 'study' ? e.status !== 'planned' && e.status !== 'done' : !includeAll) continue;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${e.id}@studybud`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(e.start)}`,
      `DTEND:${stamp(e.end)}`,
      `SUMMARY:${escape(e.kind === 'study' ? `Study: ${e.title}` : e.title)}`,
      ...(e.location ? [`LOCATION:${escape(e.location)}`] : []),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}
