// First run: five short steps, then the student starts with a real (empty) week.

import { useRef, useState } from 'react';
import type { EventInput } from '../engine/actions';
import { parseIcs } from '../engine/ics';
import { DEFAULT_SETTINGS } from '../engine/state';
import { addDays, atMinutes, fromInputTime, startOfWeek, toInputTime, WEEKDAYS } from '../engine/time';
import { useStore } from '../store/context';
import { STUDY_LINK } from '../study';
import type { CalEvent, Peak, Settings } from '../types';
import { AIConnect } from './AIConnect';
import { IconPlus, IconTrash, IconUpload, Logo } from './Icons';
import { NotificationControl, SpeakUpFields } from './SpeakUp';
import { DayPicker, Field, Segmented } from './ui';

interface ClassRow {
  title: string;
  days: number[];
  from: string;
  to: string;
  location: string;
}

const STEPS = ['Welcome', 'Your day', 'Your classes', 'How you study', 'Speaking up', 'AI assistant'];

export function Onboarding() {
  const { dispatch } = useStore();
  const [step, setStep] = useState(0);
  const [s, setS] = useState<Settings>({ ...DEFAULT_SETTINGS });
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [row, setRow] = useState<ClassRow>({ title: '', days: [1], from: '09:50', to: '11:25', location: '' });
  const [imported, setImported] = useState<CalEvent[]>([]);
  const [importNote, setImportNote] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<Settings>) => setS((x) => ({ ...x, ...patch }));
  const lunch = s.protectedTimes[0];
  const dinner = s.protectedTimes[1];

  const finish = () => {
    const monday = startOfWeek(Date.now());
    const inputs: EventInput[] = classes.map((c) => {
      const first = [...c.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))[0];
      const day = addDays(monday, (first + 6) % 7);
      return { title: c.title, kind: 'class', start: atMinutes(day, fromInputTime(c.from)), end: atMinutes(day, fromInputTime(c.to)), location: c.location, repeatDays: c.days, weeks: 16 };
    });
    dispatch({ type: 'onboard', settings: s, classes: inputs, imported });
  };

  const addRow = () => {
    if (!row.title.trim() || !row.days.length) return;
    setClasses((xs) => [...xs, { ...row, title: row.title.trim() }]);
    setRow({ ...row, title: '', location: '' });
  };

  const onFile = async (f: File) => {
    const text = await f.text();
    const now = Date.now();
    const res = parseIcs(text, startOfWeek(now), now + 140 * 86_400_000);
    setImported(res.events);
    setImportNote(res.events.length ? `Found ${res.events.length} events in ${f.name}.` : `No timed events found in ${f.name}.`);
  };

  return (
    <div className="onboarding">
      <div className="ob-card">
        <div className="ob-progress" aria-label={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}>
          {STEPS.map((name, i) => (
            <span key={name} className={i <= step ? 'on' : ''} />
          ))}
        </div>

        {step === 0 ? (
          <section className="ob-step">
            <div className="ob-brand">
              <Logo size={40} />
              <span>StudyBud</span>
            </div>
            <h1>A study buddy that keeps your week realistic</h1>
            <p className="ob-lead">
              {STUDY_LINK ? 'StudyBud breaks each deadline into steps over several days and plans them around your classes. Nothing changes without your OK.' : 'StudyBud breaks each deadline into steps over several days, notices when your week changes, and suggests a fix at a moment that suits you. Nothing changes without your OK.'}
            </p>
            <ul className="ob-points">
              <li>
                <strong>Breaks work down.</strong> “Lab report due Friday” becomes three steps on three days, finished a day early.
              </li>
              <li>
                <strong>Learns your real pace.</strong> If essays take you longer than you think, new essays get that time.
              </li>
              <li>
                <strong>Talk to it.</strong> {STUDY_LINK ? 'Tell it about a deadline in your own words, like “Essay due Friday, about 4 h”.' : '“I’m sick today” or “busy tonight from 7” gives you a new plan to approve.'}
              </li>
            </ul>
            <Field label="What should we call you? (optional)">
              <input value={s.name} onChange={(e) => set({ name: e.target.value })} placeholder="Your first name" />
            </Field>
            <div className="ob-actions">
              {STUDY_LINK ? (
                <span />
              ) : (
                <button className="link-btn" onClick={() => dispatch({ type: 'sample', settings: { ...s } })}>
                  Explore with sample data first
                </button>
              )}
              <button className="btn primary" onClick={() => setStep(1)}>
                Set up my week
              </button>
            </div>
          </section>
        ) : null}

        {step === 1 ? (
          <section className="ob-step">
            <h1>Your day</h1>
            <p className="ob-lead">StudyBud never plans study during meals or at night, and it doesn’t message you at night.</p>
            <div className="row2">
              <Field label="You usually get up at">
                <input type="time" value={toInputTime(s.wakeMin)} onChange={(e) => set({ wakeMin: fromInputTime(e.target.value), dayStartMin: Math.max(fromInputTime(e.target.value) + 60, 7 * 60) })} />
              </Field>
              <Field label="You go to bed at">
                <input type="time" value={toInputTime(s.bedMin)} onChange={(e) => set({ bedMin: fromInputTime(e.target.value), dayEndMin: Math.min(Math.max(fromInputTime(e.target.value) - 90, 20 * 60), 23 * 60) })} />
              </Field>
            </div>
            <div className="row2">
              <Field label="Lunch">
                <div className="range">
                  <input type="time" value={toInputTime(lunch.startMin)} onChange={(e) => set({ protectedTimes: [{ ...lunch, startMin: fromInputTime(e.target.value) }, dinner] })} aria-label="Lunch starts" />
                  <span>to</span>
                  <input type="time" value={toInputTime(lunch.endMin)} onChange={(e) => set({ protectedTimes: [{ ...lunch, endMin: fromInputTime(e.target.value) }, dinner] })} aria-label="Lunch ends" />
                </div>
              </Field>
              <Field label="Dinner">
                <div className="range">
                  <input type="time" value={toInputTime(dinner.startMin)} onChange={(e) => set({ protectedTimes: [lunch, { ...dinner, startMin: fromInputTime(e.target.value) }] })} aria-label="Dinner starts" />
                  <span>to</span>
                  <input type="time" value={toInputTime(dinner.endMin)} onChange={(e) => set({ protectedTimes: [lunch, { ...dinner, endMin: fromInputTime(e.target.value) }] })} aria-label="Dinner ends" />
                </div>
              </Field>
            </div>
            <Nav back={() => setStep(0)} next={() => setStep(2)} />
          </section>
        ) : null}

        {step === 2 ? (
          <section className="ob-step">
            <h1>Your classes</h1>
            <p className="ob-lead">Add your weekly timetable so StudyBud plans around it. You can also import a calendar file (.ics) from your university system, Google or Outlook.</p>
            {classes.length ? (
              <ul className="ob-classes">
                {classes.map((c, i) => (
                  <li key={`${c.title}-${i}`}>
                    <span>
                      <strong>{c.title}</strong> {c.days.map((d) => WEEKDAYS[d]).join(', ')}, {c.from}–{c.to}
                      {c.location ? `, ${c.location}` : ''}
                    </span>
                    <button className="icon-btn" onClick={() => setClasses((xs) => xs.filter((_, j) => j !== i))} aria-label={`Remove ${c.title}`}>
                      <IconTrash size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="ob-class-form">
              <Field label="Class">
                <input value={row.title} onChange={(e) => setRow({ ...row, title: e.target.value })} placeholder="e.g. Statistics" onKeyDown={(e) => e.key === 'Enter' && addRow()} />
              </Field>
              <Field label="Days">
                <DayPicker value={row.days} onChange={(days) => setRow({ ...row, days })} />
              </Field>
              <div className="row3">
                <Field label="From">
                  <input type="time" value={row.from} onChange={(e) => setRow({ ...row, from: e.target.value })} />
                </Field>
                <Field label="To">
                  <input type="time" value={row.to} onChange={(e) => setRow({ ...row, to: e.target.value })} />
                </Field>
                <Field label="Room">
                  <input value={row.location} onChange={(e) => setRow({ ...row, location: e.target.value })} placeholder="optional" />
                </Field>
              </div>
              <button className="btn" onClick={addRow} disabled={!row.title.trim() || !row.days.length}>
                <IconPlus size={15} /> Add class
              </button>
            </div>
            <div className="ob-import">
              <button className="btn ghost" onClick={() => file.current?.click()}>
                <IconUpload size={15} /> Import a calendar file
              </button>
              <input ref={file} type="file" accept=".ics,text/calendar" hidden onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} />
              {importNote ? <span className="muted">{importNote}</span> : null}
            </div>
            <Nav back={() => setStep(1)} next={() => setStep(3)} nextLabel={classes.length || imported.length ? 'Next' : 'Skip for now'} />
          </section>
        ) : null}

        {step === 3 ? (
          <section className="ob-step">
            <h1>How you study</h1>
            <p className="ob-lead">StudyBud puts hard work like problem sets and essays into your best hours, and lighter work like reading around it.</p>
            <Field label="When do you focus best?">
              <Segmented<Peak>
                label="Best time to focus"
                value={s.peak}
                options={[
                  { value: 'morning', label: 'Morning' },
                  { value: 'afternoon', label: 'Afternoon' },
                  { value: 'evening', label: 'Evening' },
                  { value: 'any', label: 'No preference' },
                ]}
                onChange={(peak) => set({ peak })}
              />
            </Field>
            <Field label="How long are your study sessions?">
              <Segmented
                label="Session length"
                value={`${s.sessionMinMin}-${s.sessionMaxMin}`}
                options={[
                  { value: '25-45', label: 'Short (25–45 min)' },
                  { value: '30-90', label: 'Standard (30–90 min)' },
                  { value: '60-120', label: 'Long (1–2 h)' },
                ]}
                onChange={(v) => {
                  const [a, b] = v.split('-').map(Number);
                  set({ sessionMinMin: a, sessionMaxMin: b });
                }}
              />
            </Field>
            <div className="row2">
              <Field label="At most this much study a day">
                <select value={s.maxStudyPerDayMin} onChange={(e) => set({ maxStudyPerDayMin: Number(e.target.value) })}>
                  {[120, 180, 240, 300, 360, 420].map((m) => (
                    <option key={m} value={m}>
                      {m / 60} hours
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Study between">
                <div className="range">
                  <input type="time" value={toInputTime(s.dayStartMin)} onChange={(e) => set({ dayStartMin: fromInputTime(e.target.value) })} aria-label="Earliest study time" />
                  <span>and</span>
                  <input type="time" value={toInputTime(s.dayEndMin)} onChange={(e) => set({ dayEndMin: fromInputTime(e.target.value) })} aria-label="Latest study time" />
                </div>
              </Field>
            </div>
            <Nav back={() => setStep(2)} next={() => setStep(4)} />
          </section>
        ) : null}

        {step === 4 ? (
          <section className="ob-step">
            <h1>How should StudyBud speak up?</h1>
            <p className="ob-lead">{STUDY_LINK ? 'Choose when you get a short reminder before each study session.' : 'Two kinds of messages: short reminders before your study sessions, and suggestions when your plan needs fixing. Hover over an option to see what it does.'}</p>
            <SpeakUpFields s={s} set={set} />
            <NotificationControl on={s.notifications} onChange={(notifications) => set({ notifications })} />
            <Nav back={() => setStep(3)} next={() => setStep(5)} />
          </section>
        ) : null}

        {step === 5 ? (
          <section className="ob-step">
            <h1>Your AI assistant</h1>
            <p className="ob-lead">
              Connect an AI model and you can tell StudyBud anything in your own words, several things at once, in any language. It answers questions about your week and names the steps of each task. Optional: you can do this later in Settings.
            </p>
            <AIConnect />
            <div className="ob-actions">
              <button className="btn ghost" onClick={() => setStep(4)}>
                Back
              </button>
              <button className="btn primary" onClick={finish}>
                Start planning
              </button>
            </div>
          </section>
        ) : null}

      </div>
    </div>
  );
}

function Nav({ back, next, nextLabel = 'Next' }: { back: () => void; next: () => void; nextLabel?: string }) {
  return (
    <div className="ob-actions">
      <button className="btn ghost" onClick={back}>
        Back
      </button>
      <button className="btn primary" onClick={next}>
        {nextLabel}
      </button>
    </div>
  );
}
