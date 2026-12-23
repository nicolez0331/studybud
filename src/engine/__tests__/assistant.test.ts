import { describe, expect, it } from 'vitest';
import { acceptProposal } from '../actions';
import { handleMessage } from '../assistant';
import { understand } from '../intents';
import { createSampleState } from '../sample';
import { DEFAULT_SETTINGS } from '../state';
import type { AppState, ProposalPrompt } from '../../types';

// Monday 9 November 2026, 11:32 (just after the Ergonomics class in the sample week)
const NOW = new Date(2026, 10, 9, 11, 32).getTime();
const hhmm = (t: number) => {
  const d = new Date(t);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function chat(s: AppState, text: string): { s: AppState; reply: string; proposal?: ProposalPrompt } {
  const next = handleMessage(s, text, NOW);
  const last = next.chat[next.chat.length - 1];
  const p = last.promptId ? next.prompts.find((x) => x.id === last.promptId) : undefined;
  return { s: next, reply: last.text, proposal: p?.kind === 'proposal' ? p : undefined };
}

describe('understanding what the student says', () => {
  it('reads plain questions, curly apostrophes included', () => {
    expect(understand('How’s my week?', NOW).type).toBe('status');
    expect(understand('what should I do now', NOW).type).toBe('what_now');
    expect(understand('plan my week', NOW).type).toBe('plan_week');
  });

  it('knows a sick day from a day off', () => {
    const sick = understand('I’m sick today', NOW);
    expect(sick.type).toBe('day_off');
    if (sick.type === 'day_off') expect(sick.sick).toBe(true);
    const off = understand('taking tomorrow off', NOW);
    if (off.type === 'day_off') {
      expect(off.sick).toBe(false);
      expect(new Date(off.day).getDate()).toBe(10);
    } else throw new Error('expected a day off');
  });

  it('reads busy windows, including "from 19:00"', () => {
    const a = understand('busy tonight', NOW);
    if (a.type !== 'busy') throw new Error('expected busy');
    expect([hhmm(a.start), hhmm(a.end)]).toEqual(['18:00', '23:30']);
    const b = understand('busy tonight from 19:00', NOW);
    if (b.type !== 'busy') throw new Error('expected busy');
    expect(hhmm(b.start)).toBe('19:00');
    const c = understand('busy Friday 14-17', NOW);
    if (c.type !== 'busy') throw new Error('expected busy');
    expect([new Date(c.start).getDay(), hhmm(c.start), hhmm(c.end)]).toEqual([5, '14:00', '17:00']);
  });

  it('reads "needs 2 more hours" as more time', () => {
    const i = understand('The essay needs 2 more hours', NOW);
    expect(i.type).toBe('more_time');
    if (i.type === 'more_time') expect(i.minutes).toBe(120);
  });
});

describe('the assistant in a real week', () => {
  const base = createSampleState(NOW, DEFAULT_SETTINGS);

  it('plans a new deadline with the student’s own pace', () => {
    const { reply, proposal } = chat(base, 'Lab report due Friday 17:00, about 3 h');
    expect(reply).toContain('1.4×');
    expect(proposal).toBeDefined();
    const planned = proposal!.changes.filter((c) => c.type === 'add' && c.taskId).reduce((m, c) => m + (c.after!.end - c.after!.start) / 60_000, 0);
    expect(planned).toBe(255); // 3 h × 1.42, rounded to 5 min
    expect(proposal!.outcomes[0].ok).toBe(true);
  });

  it('clears a sick day, keeps it free and plans nothing new on it', () => {
    const sick = chat(base, 'I’m sick today');
    expect(sick.proposal).toBeDefined();
    expect(sick.proposal!.addEvent?.title).toBe('Sick day');
    const today = new Date(NOW).getDate();
    for (const c of sick.proposal!.changes.filter((x) => x.taskId && x.after)) expect(new Date(c.after!.start).getDate()).not.toBe(today);

    // Accept it, then add a deadline: nothing new lands on today.
    const accepted = acceptProposal(sick.s, sick.proposal!.id, NOW);
    expect(accepted.events.some((e) => e.title === 'Sick day')).toBe(true);
    const lab = chat(accepted, 'Lab report due Friday 17:00, about 3 h');
    for (const c of lab.proposal!.changes.filter((x) => x.after)) expect(new Date(c.after!.start).getDate()).not.toBe(today);
  });

  it('drafts an extension email that reads like a person wrote it', () => {
    const r = handleMessage(base, 'Can you write an extension email for the Ergonomics essay?', NOW);
    const email = r.chat[r.chat.length - 1].email;
    expect(email).toBeDefined();
    expect(email!.subject).toContain('Ergonomics essay');
    expect(email!.body).not.toContain('for Ergonomics,'); // the course is already in the title
    expect(email!.body).toContain('days before the deadline');
  });

  it('gives a useful status line', () => {
    const { reply } = chat(base, 'How’s my week?');
    expect(reply).toContain('Next deadline');
  });
});
