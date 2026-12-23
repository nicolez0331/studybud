// "Ask for more time": a polite, specific extension request the student can edit and send.
// Asking early, with a concrete new date and proof of progress, works better than asking late.

import type { EmailDraft, Task } from '../types';
import { addDays, fmtDuration, fmtLongDate, fmtTime } from './time';

export function extensionEmail(task: Task, name: string, shortMin: number, now: number): EmailDraft {
  const newDate = addDays(task.due, 2);
  const sign = name.trim() || '[Your name]';
  const course = task.course && !task.title.toLowerCase().includes(task.course.toLowerCase()) ? ` for ${task.course}` : '';
  const days = Math.max(1, Math.round((task.due - now) / 86_400_000));
  const reason =
    task.doneMin > 0
      ? `I’ve already put about ${fmtDuration(task.doneMin)} into it, but with my other deadlines this week I won’t be able to finish it to a good standard in time.`
      : 'With my other deadlines this week, I won’t be able to finish it to a good standard in time.';
  return {
    subject: `Request for a short extension: ${task.title}`,
    body: [
      'Dear Professor [Name],',
      '',
      `I’m writing about my ${task.title}${course}, which is due on ${fmtLongDate(task.due)} at ${fmtTime(task.due)}. ${reason}${shortMin > 0 ? ` By my plan I’m about ${fmtDuration(shortMin)} short.` : ''}`,
      '',
      `Would it be possible to submit it by ${fmtLongDate(newDate)} instead? I’m asking now, ${days === 1 ? 'a day' : `${days} days`} before the deadline, so I can plan the remaining work properly.`,
      '',
      'Thank you for considering my request.',
      '',
      'Kind regards,',
      sign,
    ].join('\n'),
  };
}

export function mailtoLink(d: EmailDraft): string {
  return `mailto:${encodeURIComponent(d.to ?? '')}?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`;
}
