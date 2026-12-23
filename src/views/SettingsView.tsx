import { useRef, useState } from 'react';
import { exportIcs, parseIcs } from '../engine/ics';
import { logToCsv } from '../engine/log';
import { fmtTime, fromInputTime, startOfWeek, toInputTime, WEEKDAYS } from '../engine/time';
import { download, parseBackup } from '../store/persist';
import { useStore } from '../store/context';
import { STUDY_LINK } from '../study';
import type { CalEvent, Peak, StudyCondition } from '../types';
import { AIConnect } from '../components/AIConnect';
import { IconDownload, IconPlus, IconTrash, IconUpload } from '../components/Icons';
import { NotificationControl, SpeakUpFields } from '../components/SpeakUp';
import { DayPicker, Field, Segmented, useUI } from '../components/ui';

function stamp(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function SettingsView() {
  const { state, dispatch } = useStore();
  const ui = useUI();
  const s = state.settings;
  const set = (patch: Partial<typeof s>) => dispatch({ type: 'settings', patch });
  const ics = useRef<HTMLInputElement>(null);
  const backup = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState('');
  const [block, setBlock] = useState({ label: '', days: [5], from: '18:00', to: '23:00' });
  const lunch = s.protectedTimes[0];
  const dinner = s.protectedTimes[1];

  // Recurring classes and events: one row per series.
  const series = new Map<string, CalEvent>();
  for (const e of state.events) if (e.seriesId && e.end > state.now && !series.has(e.seriesId)) series.set(e.seriesId, e);

  const onIcs = async (f: File) => {
    const res = parseIcs(await f.text(), startOfWeek(state.now), state.now + 140 * 86_400_000);
    if (res.events.length) dispatch({ type: 'events/import', events: res.events });
    setNote(res.events.length ? `Imported events from ${f.name}.` : `No timed events found in ${f.name}.`);
  };
  const onBackup = async (f: File) => {
    const restored = parseBackup(await f.text());
    if (restored) dispatch({ type: 'restore', state: restored });
    setNote(restored ? 'Backup restored.' : 'That file is not a StudyBud backup.');
  };

  return (
    <div className="view settings">
      <header className="page-head">
        <h1>Settings</h1>
        <p className="lead">Everything StudyBud knows about your routine. All of it stays in this browser.</p>
      </header>

      <section className="section panel">
        <h2>You</h2>
        <div className="row2">
          <Field label="Name">
            <input value={s.name} onChange={(e) => set({ name: e.target.value })} placeholder="Your first name" />
          </Field>
          <span />
        </div>
        <div className="row2">
          <Field label="You get up at">
            <input type="time" value={toInputTime(s.wakeMin)} onChange={(e) => set({ wakeMin: fromInputTime(e.target.value) })} />
          </Field>
          <Field label="You go to bed at">
            <input type="time" value={toInputTime(s.bedMin)} onChange={(e) => set({ bedMin: fromInputTime(e.target.value) })} />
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
      </section>

      <section className="section panel">
        <h2>How you study</h2>
        <Field label="Best time to focus" hint="Hard work (problem sets, essays, exam prep) goes here first.">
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
        <div className="row2">
          <Field label="Study between">
            <div className="range">
              <input type="time" value={toInputTime(s.dayStartMin)} onChange={(e) => set({ dayStartMin: fromInputTime(e.target.value) })} aria-label="Earliest study time" />
              <span>and</span>
              <input type="time" value={toInputTime(s.dayEndMin)} onChange={(e) => set({ dayEndMin: fromInputTime(e.target.value) })} aria-label="Latest study time" />
            </div>
          </Field>
          <Field label="At most this much study a day">
            <select value={s.maxStudyPerDayMin} onChange={(e) => set({ maxStudyPerDayMin: Number(e.target.value) })}>
              {[120, 180, 240, 300, 360, 420, 480].map((m) => (
                <option key={m} value={m}>
                  {m / 60} hours
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="row2">
          <Field label="Sessions last">
            <select
              value={`${s.sessionMinMin}-${s.sessionMaxMin}`}
              onChange={(e) => {
                const [a, b] = e.target.value.split('-').map(Number);
                set({ sessionMinMin: a, sessionMaxMin: b });
              }}
            >
              <option value="25-45">25 to 45 minutes</option>
              <option value="30-60">30 to 60 minutes</option>
              <option value="30-90">30 to 90 minutes</option>
              <option value="60-120">1 to 2 hours</option>
            </select>
          </Field>
          <Field label="Break around classes and events">
            <select value={s.bufferMin} onChange={(e) => set({ bufferMin: Number(e.target.value) })}>
              {[0, 10, 15, 30].map((m) => (
                <option key={m} value={m}>
                  {m ? `${m} minutes` : 'None'}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </section>

      <section className="section panel">
        <h2>Times to keep free</h2>
        <p className="section-lead">StudyBud never plans study in these times. Patterns you confirm in Insights end up here too.</p>
        {s.blockedTimes.length ? (
          <ul className="rows">
            {s.blockedTimes.map((b) => (
              <li key={b.id}>
                <span>
                  <strong>{b.label}</strong> {b.days.map((d) => WEEKDAYS[d]).join(', ')}, {toInputTime(b.startMin)}–{toInputTime(Math.min(b.endMin, 1439))}
                </span>
                <button className="icon-btn" onClick={() => set({ blockedTimes: s.blockedTimes.filter((x) => x.id !== b.id) })} aria-label={`Remove ${b.label}`}>
                  <IconTrash size={15} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="inline-form">
          <Field label="Name">
            <input value={block.label} onChange={(e) => setBlock({ ...block, label: e.target.value })} placeholder="e.g. Friday evenings" />
          </Field>
          <Field label="Days">
            <DayPicker value={block.days} onChange={(days) => setBlock({ ...block, days })} />
          </Field>
          <Field label="From">
            <input type="time" value={block.from} onChange={(e) => setBlock({ ...block, from: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="time" value={block.to} onChange={(e) => setBlock({ ...block, to: e.target.value })} />
          </Field>
          <button
            className="btn"
            disabled={!block.days.length}
            onClick={() => {
              set({ blockedTimes: [...s.blockedTimes, { id: `bt${Date.now()}`, label: block.label.trim() || 'Free time', days: block.days, startMin: fromInputTime(block.from), endMin: fromInputTime(block.to) }] });
              setBlock({ ...block, label: '' });
            }}
          >
            <IconPlus size={14} /> Add
          </button>
        </div>
      </section>

      <section className="section panel">
        <h2>Classes and calendar</h2>
        {series.size ? (
          <ul className="rows">
            {[...series.values()].map((e) => (
              <li key={e.seriesId}>
                <span>
                  <strong>{e.title}</strong> {(e.repeatDays ?? [new Date(e.start).getDay()]).map((d) => WEEKDAYS[d]).join(', ')}, {fmtTime(e.start)}–{fmtTime(e.end)}
                  {e.location ? `, ${e.location}` : ''}
                </span>
                <button className="icon-btn" onClick={() => dispatch({ type: 'event/delete', id: e.id, scope: 'series' })} aria-label={`Remove ${e.title}`}>
                  <IconTrash size={15} />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No weekly classes yet.</p>
        )}
        <div className="btn-row">
          <button className="btn" onClick={() => ui.open({ type: 'event', repeat: true })}>
            <IconPlus size={14} /> Add a weekly class
          </button>
          <button className="btn ghost" onClick={() => ics.current?.click()}>
            <IconUpload size={14} /> Import calendar (.ics)
          </button>
          <button className="btn ghost" onClick={() => download(`studybud-plan-${stamp(state.now)}.ics`, exportIcs(state.events, state.now, false), 'text/calendar')}>
            <IconDownload size={14} /> Export study plan (.ics)
          </button>
          <input ref={ics} type="file" accept=".ics,text/calendar" hidden onChange={(e) => e.target.files?.[0] && void onIcs(e.target.files[0])} />
        </div>
        <p className="field-hint">Export puts your planned study sessions into Google Calendar, Outlook or Apple Calendar.</p>
      </section>

      <section className="section panel" id="speak-up">
        <h2>Reminders and suggestions</h2>
        <SpeakUpFields s={s} set={set} />
        <NotificationControl on={s.notifications} onChange={(notifications) => set({ notifications })} />
      </section>

      <section className="section panel" id="ai">
        <h2>AI assistant</h2>
        <p className="section-lead">The AI model understands what you write in your own words and answers questions about your week. The planning engine still makes every plan, so the AI can’t book over a class or change anything without your OK.</p>
        <AIConnect />
        <label className="check">
          <input type="checkbox" checked={s.useLLM} onChange={(e) => set({ useLLM: e.target.checked })} />
          <span>Use the AI model in the chat (turn off to compare with the built-in planner)</span>
        </label>
      </section>

      {STUDY_LINK ? (
        <section className="section panel" id="study">
          <h2>Usability test</h2>
          <Field label="Your code" hint="The study team gives you this.">
            <input value={s.study.participant} onChange={(e) => set({ study: { ...s.study, participant: e.target.value.slice(0, 20) } })} placeholder="e.g. P1" />
          </Field>
        </section>
      ) : (
        <>
      <section className="section panel" id="study">
        <details className="study" open={s.study.condition === 'B' || Boolean(s.study.participant)}>
          <summary>
            <h2>Research study</h2>
          </summary>
          <p className="section-lead">For the usability test only. Change these when the study team asks you to.</p>
          <div className="row2">
            <Field label="Participant code">
              <input value={s.study.participant} onChange={(e) => set({ study: { ...s.study, participant: e.target.value.slice(0, 20) } })} placeholder="e.g. P03" />
            </Field>
            <Field label="Version">
              <Segmented<StudyCondition>
                label="Study version"
                value={s.study.condition}
                options={[
                  { value: 'A', label: 'A: with Plan Recovery', hint: 'The full assistant: it fixes your plan when your week changes.' },
                  { value: 'B', label: 'B: plan only', hint: 'Plans new tasks and sends reminders, but doesn’t fix the plan when things change.' },
                ]}
                onChange={(condition) => set({ study: { ...s.study, condition } })}
              />
            </Field>
          </div>
          <p className="field-hint explain">
            {s.study.condition === 'A'
              ? 'Version A: everything is on. Missed sessions, new deadlines and overlaps get a plan fix at a good moment.'
              : 'Version B: StudyBud plans new tasks and reminds you before sessions, but when a session is missed or the week changes, you re-plan yourself (drag sessions in Week). Reminders work the same in both versions.'}
          </p>
        </details>
      </section>
        </>
      )}

      <section className="section panel">
        <h2>Your data</h2>
        <div className="btn-row">
          <button className="btn ghost" onClick={() => download(`studybud-activity-${s.study.participant || 'me'}-${s.study.condition}-${stamp(state.now)}.csv`, logToCsv(state.log, s.study.participant), 'text/csv')}>
            <IconDownload size={14} /> Activity log (CSV)
          </button>
          <button className="btn ghost" onClick={() => download(`studybud-backup-${stamp(state.now)}.json`, JSON.stringify(state), 'application/json')}>
            <IconDownload size={14} /> Back up everything
          </button>
          <button className="btn ghost" onClick={() => backup.current?.click()}>
            <IconUpload size={14} /> Restore a backup
          </button>
          <input ref={backup} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && void onBackup(e.target.files[0])} />
        </div>
        <p className="field-hint">{STUDY_LINK ? 'The activity log lists what you and the app did, with times. Send it to the study team when they ask.' : 'The activity log lists every suggestion, reminder and answer with times, the study version and the participant code. Backups don’t include your AI key.'}</p>
        <button
          className="btn ghost danger"
          onClick={() => {
            if (window.confirm('Delete all tasks, events and what StudyBud has learned? This cannot be undone.')) dispatch({ type: 'reset' });
          }}
        >
          <IconTrash size={14} /> Delete everything and start over
        </button>
        {note ? <p className="note" role="status">{note}</p> : null}
      </section>
    </div>
  );
}
