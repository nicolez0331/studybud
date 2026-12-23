// Understanding what the student tells the assistant. Rule-based so it works offline; when a
// language model is connected (llm.ts) it fills the same Intent shape for free-form messages.
// Either way the engine, not the model, makes the plan, so every change stays explainable.

import { parseQuickAdd } from './parser';
import { addDays, atMinutes, minutesOfDay, startOfDay } from './time';

export type Intent =
  | { type: 'what_now' }
  | { type: 'status' }
  | { type: 'plan_week' }
  | { type: 'day_off'; day: number; reason: string; sick: boolean }
  | { type: 'busy'; start: number; end: number; label: string }
  | { type: 'free'; start: number; end: number }
  | { type: 'done'; query: string }
  | { type: 'more_time'; query: string; minutes: number }
  | { type: 'extension'; query: string }
  | { type: 'prefer'; peak: 'morning' | 'afternoon' | 'evening' }
  | { type: 'add'; text: string }
  | { type: 'help' };

const WD = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WD_RE = /\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|nesday|sday|rsday|urday)?\b/i;

function weekdayIn(text: string, now: number): number | undefined {
  const m = text.match(WD_RE);
  if (!m) return undefined;
  const target = WD.findIndex((d) => d.startsWith(m[1].toLowerCase().slice(0, 3)));
  if (target < 0) return undefined;
  const ahead = (target - new Date(now).getDay() + 7) % 7;
  return addDays(startOfDay(now), ahead);
}

function dayIn(text: string, now: number): number {
  if (/\btomorrow|tmrw|tmr\b/i.test(text)) return addDays(startOfDay(now), 1);
  return weekdayIn(text, now) ?? startOfDay(now);
}

function dayName(day: number, now: number): string {
  if (day === startOfDay(now)) return 'today';
  if (day === addDays(startOfDay(now), 1)) return 'tomorrow';
  return WD[new Date(day).getDay()].replace(/^./, (c) => c.toUpperCase());
}

function hm(h: string, m?: string, ampm?: string): number {
  let hh = Number(h);
  if (ampm?.toLowerCase() === 'pm' && hh < 12) hh += 12;
  if (ampm?.toLowerCase() === 'am' && hh === 12) hh = 0;
  return hh * 60 + Number(m ?? 0);
}

/** A busy window from words like "tonight", "this afternoon", "Friday evening" or "14-17". */
function windowIn(text: string, now: number): { start: number; end: number; what: string } | null {
  const day = dayIn(text, now);
  const range = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|to|until|till)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (range) {
    let a = hm(range[1], range[2], range[3] ?? range[6]);
    let b = hm(range[4], range[5], range[6]);
    if (!range[3] && !range[6] && a < 8 * 60) a += 12 * 60;
    if (!range[6] && b <= a) b += 12 * 60;
    if (b > a && b <= 24 * 60) return { start: atMinutes(day, a), end: atMinutes(day, Math.min(b, 24 * 60 - 1)), what: '' };
  }
  const name = dayName(day, now);
  let w: { start: number; end: number; what: string } | null = null;
  if (/\btonight\b|\bthis evening\b|\bevening\b|\bnight\b/i.test(text))
    w = { start: atMinutes(day, 18 * 60), end: atMinutes(day, 23 * 60 + 30), what: name === 'today' ? 'tonight' : `${name} evening` };
  else if (/\bafternoon\b/i.test(text)) w = { start: atMinutes(day, 12 * 60), end: atMinutes(day, 18 * 60), what: `${name} afternoon` };
  else if (/\bmorning\b/i.test(text)) w = { start: atMinutes(day, 7 * 60), end: atMinutes(day, 12 * 60), what: `${name} morning` };
  else if (/\ball day\b|\bwhole day\b/i.test(text)) w = { start: atMinutes(day, 7 * 60), end: atMinutes(day, 23 * 60 + 30), what: name };

  // "from 19:00", "after 8pm", "until 21:00" narrow the window (or make one).
  const from = text.match(/\b(?:from|after|starting(?: at)?)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  const until = text.match(/\b(?:until|till|before)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (from || until) {
    const clock = (m: RegExpMatchArray, after: number) => {
      let v = hm(m[1], m[2], m[3]);
      if (!m[3] && v < after) v += 12 * 60;
      return v;
    };
    const start = from ? atMinutes(day, clock(from, 8 * 60)) : (w?.start ?? Math.max(now, atMinutes(day, 7 * 60)));
    const end = until ? atMinutes(day, Math.min(clock(until, minutesOfDay(start) + 1), 24 * 60 - 1)) : (w?.end ?? atMinutes(day, 23 * 60 + 30));
    if (end > start) w = { start, end, what: w?.what ?? '' };
  }
  return w;
}

function minutesIn(text: string): number | undefined {
  const h = text.match(/(\d+(?:[.,]\d+)?)\s*(?:more\s+|extra\s+)?(h|hrs?|hours?)\b/i);
  if (h) return Math.round(parseFloat(h[1].replace(',', '.')) * 60);
  const m = text.match(/(\d+)\s*(?:more\s+|extra\s+)?(m|mins?|minutes?)\b/i);
  if (m) return Number(m[1]);
  if (/\ban hour\b|\bone hour\b/i.test(text)) return 60;
  if (/\bhalf an hour\b/i.test(text)) return 30;
  return undefined;
}

/** Strip filler so "I finished the stats problem set" → "stats problem set". */
function taskQuery(text: string): string {
  return text
    .replace(/\b(i('m| am)?|just|have|has|already|the|my|with|for|on|of|about|please|can you|could you|need|needs|more|time|finished|completed|submitted|done|did|handed in|draft|write|an?|email|extension|ask|prof(essor)?|teacher|lecturer|take|takes|taking|longer|will|it|to|me)\b/gi, ' ')
    .replace(/\d+(?:[.,]\d+)?\s*(h|hrs?|hours?|m|mins?|minutes?)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function understand(input: string, now: number): Intent {
  const text = input.trim().replace(/[’‘]/g, "'");
  const t = text.toLowerCase();
  if (!t || /^(help|\?|what can you do)/.test(t)) return { type: 'help' };

  if (/\b(what (should|can|do) i (do|work on|study)|what now|what'?s next|next task|where (do|should) i start)\b/.test(t)) return { type: 'what_now' };
  if (/\b(how('?s| is) my (week|day)|am i on track|how am i doing|overview|status|will i make it|is my week ok)\b/.test(t)) return { type: 'status' };
  if (/\b(plan my week|plan everything|plan (all|the rest)|make (me )?a plan)\b/.test(t)) return { type: 'plan_week' };

  if (/\b(extension|more time from|ask (my |the )?(prof|professor|teacher|lecturer|ta)|email (my |the )?(prof|professor|teacher|lecturer|ta))\b/.test(t)) return { type: 'extension', query: taskQuery(text) };

  if (/\b(sick|ill|unwell|not feeling well|feel(ing)? (bad|awful|terrible)|day off|tak(e|ing) (today|tomorrow|the day|(this |next )?[a-z]+day) off|can'?t (study|work) (today|tomorrow)|no study (today|tomorrow)|skip (today|tomorrow))\b/.test(t)) {
    const day = dayIn(t, now);
    const sick = /\b(sick|ill|unwell|not feeling well|bad|awful|terrible)\b/.test(t);
    return { type: 'day_off', day, reason: sick ? 'Get well soon.' : 'Enjoy the day off.', sick };
  }

  if (/\b(i (finished|completed|submitted|handed in|am done with|did)|(is|are) (done|finished|submitted))\b/.test(t)) return { type: 'done', query: taskQuery(text) };

  if (/\b(needs? (an? |\d+(?:[.,]\d+)? )?(more|extra) (time|hours?|hrs?|h|minutes?|mins?)|takes? longer|taking longer|harder than (i )?(thought|expected)|not enough time for)\b/.test(t)) {
    return { type: 'more_time', query: taskQuery(text), minutes: minutesIn(t) ?? 60 };
  }

  if (/\b(i (prefer|like|focus better|work better|study better)|i'?m (a )?(morning|night|evening) person)\b/.test(t)) {
    if (/morning/.test(t)) return { type: 'prefer', peak: 'morning' };
    if (/afternoon/.test(t)) return { type: 'prefer', peak: 'afternoon' };
    if (/evening|night/.test(t)) return { type: 'prefer', peak: 'evening' };
  }

  if (/\b(i'?m |i am )?(free|have (some )?(free )?time|got (some )?time|nothing to do|bored)\b/.test(t) && !/\bbusy\b/.test(t)) {
    if (!/\b(due|deadline|every)\b/.test(t)) {
      const w = windowIn(t, now);
      const minutes = minutesIn(t);
      if (w && w.end > now && !minutes) return { type: 'free', start: Math.max(w.start, now), end: w.end };
      return { type: 'free', start: now, end: now + (minutes ?? 90) * 60_000 };
    }
  }

  if (/\b(busy|not free|unavailable|going out|party|plans|occupied|away|travel(l?ing)?|can'?t study)\b/.test(t)) {
    const w = windowIn(t, now);
    if (w) {
      const what = w.what || 'that time';
      return { type: 'busy', start: w.start, end: w.end, label: /party/.test(t) ? 'Party' : /travel/.test(t) ? 'Travel' : `Busy${w.what ? ` (${what})` : ''}` };
    }
  }

  // Anything with a deadline, a time or a duration is something to add.
  const parsed = parseQuickAdd(text, now);
  if (parsed.confidence >= 0.5 || /\b(due|deadline|exam|midterm|quiz|every|at \d)\b/.test(t)) return { type: 'add', text };
  return { type: 'help' };
}

/** Find the task the student is talking about (best word overlap). */
export function matchTask<T extends { title: string; completedAt?: number }>(tasks: T[], query: string): T | undefined {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  if (!words.length) return undefined;
  let best: T | undefined;
  let bestScore = 0;
  for (const t of tasks) {
    const title = t.title.toLowerCase();
    let score = 0;
    for (const w of words) if (title.includes(w)) score += w.length;
    if (!t.completedAt) score += 0.5;
    if (score > bestScore) {
      best = t;
      bestScore = score;
    }
  }
  return bestScore >= 2 ? best : undefined;
}
