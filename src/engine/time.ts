// Small date/time helpers (local time). No external date library needed.

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function startOfDay(t: number): number {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function addDays(t: number, n: number): number {
  const d = new Date(t);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/** Monday 00:00 of the week containing t. */
export function startOfWeek(t: number): number {
  const d = new Date(startOfDay(t));
  const offset = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - offset);
  return d.getTime();
}

/** The given day at hh:mm, where minutes = hh * 60 + mm. */
export function atMinutes(day: number, minutes: number): number {
  const d = new Date(startOfDay(day));
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d.getTime();
}

export function minutesOfDay(t: number): number {
  const d = new Date(t);
  return d.getHours() * 60 + d.getMinutes();
}

export function sameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

export function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export function durMin(start: number, end: number): number {
  return Math.round((end - start) / MIN);
}

/** Round up to the next multiple of stepMin minutes. */
export function ceilTo(t: number, stepMin: number): number {
  const step = stepMin * MIN;
  return Math.ceil(t / step) * step;
}

/** True when a minute-of-day falls inside a window that may wrap past midnight. */
export function inMinuteWindow(minute: number, start: number, end: number): boolean {
  return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export function fmtTime(t: number): string {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtWeekday(t: number): string {
  return WEEKDAYS[new Date(t).getDay()];
}

export function fmtDate(t: number): string {
  const d = new Date(t);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export function fmtLongDate(t: number): string {
  const d = new Date(t);
  return `${WEEKDAYS_LONG[d.getDay()]}, ${d.getDate()} ${MONTHS_LONG[d.getMonth()]}`;
}

export function fmtDayTime(t: number): string {
  return `${fmtWeekday(t)} ${fmtTime(t)}`;
}

/** "today 17:00", "tomorrow 09:00", "Fri 23:59" or "Mon 9 Nov 23:59". */
export function fmtDue(due: number, now: number): string {
  const days = Math.round((startOfDay(due) - startOfDay(now)) / DAY);
  const time = fmtTime(due);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `tomorrow ${time}`;
  if (days > 1 && days < 7) return `${fmtWeekday(due)} ${time}`;
  return `${fmtDate(due)} ${time}`;
}

/** "in 3 h", "in 2 days", "3 h ago". */
export function fmtRelative(t: number, now: number): string {
  const diff = t - now;
  const abs = Math.abs(diff);
  const unit = abs < HOUR ? `${Math.max(1, Math.round(abs / MIN))} min` : abs < 2 * DAY ? `${Math.round(abs / HOUR)} h` : `${Math.round(abs / DAY)} days`;
  return diff >= 0 ? `in ${unit}` : `${unit} ago`;
}

export function fmtDuration(min: number): string {
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

export function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function toInputDateTime(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromInputDateTime(value: string): number {
  const [date, time = '00:00'] = value.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm).getTime();
}

export function toInputDate(t: number): string {
  return toInputDateTime(t).slice(0, 10);
}

export function toInputTime(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function fromInputTime(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + (m || 0);
}

export type DayPart = 'morning' | 'afternoon' | 'evening' | 'late';

/** Morning before 12:00, afternoon until 17:00, evening until 21:00, then late. */
export function partOfDay(t: number): DayPart {
  const h = new Date(t).getHours();
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  if (h < 21) return 'evening';
  return 'late';
}

export const PART_RANGE: Record<DayPart, [number, number]> = {
  morning: [6 * 60, 12 * 60],
  afternoon: [12 * 60, 17 * 60],
  evening: [17 * 60, 21 * 60],
  late: [21 * 60, 24 * 60],
};

/** Monday's day key of the week containing t, e.g. "2026-11-02". */
export function weekKey(t: number): string {
  return dayKey(startOfWeek(t));
}

/** "Good morning" etc. */
export function greeting(t: number): string {
  const h = new Date(t).getHours();
  if (h < 5) return 'Good night';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

/** "1 h 30" style used in tight places. */
export function fmtHours(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${pad(rest)}` : `${h} h`;
}
