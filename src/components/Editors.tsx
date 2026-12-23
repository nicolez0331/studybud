// Editors: events (classes, meetings, study sessions), tasks, and "how long did it take?".

import { useMemo, useState } from 'react';
import { breakdown, rescaleSteps } from '../engine/breakdown';
import { suggestSteps } from '../engine/llm';
import { DEFAULT_ESTIMATE, detectKind, KIND_LABEL, KIND_PLURAL, TASK_KINDS } from '../engine/kinds';
import { applyPace, fmtRatio, paceFor } from '../engine/pace';
import { IMPORTANCE } from '../engine/priority';
import { addDays, atMinutes, ceilTo, fmtHours, fromInputDateTime, MIN, minutesOfDay, startOfDay, toInputDate, toInputTime } from '../engine/time';
import { useAIConnection, useStore } from '../store/context';
import type { EventKind, Task, TaskKind } from '../types';
import { CheckinButtons, paceChoices } from './Cards';
import { IconSparkle } from './Icons';
import { DayPicker, Field, Modal, Segmented, type Editor } from './ui';

const EVENT_KINDS: { value: Exclude<EventKind, 'study'>; label: string }[] = [
  { value: 'class', label: 'Class' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'personal', label: 'Personal' },
  { value: 'exam', label: 'Exam' },
  { value: 'other', label: 'Other' },
];

function dateTime(date: string, time: string): number {
  return fromInputDateTime(`${date}T${time}`);
}

// ───────────────────────────── Events ─────────────────────────────

export function EventEditor({ editor, onClose }: { editor: Extract<Editor, { type: 'event' }>; onClose: () => void }) {
  const { state, dispatch } = useStore();
  const ev = editor.event;
  const startT = ev?.start ?? editor.start ?? ceilTo(state.now + 30 * MIN, 30);
  const [title, setTitle] = useState(ev?.title ?? '');
  const [kind, setKind] = useState<EventKind>(ev?.kind ?? 'class');
  const [date, setDate] = useState(toInputDate(startT));
  const [from, setFrom] = useState(toInputTime(minutesOfDay(startT)));
  const [to, setTo] = useState(toInputTime(minutesOfDay(ev?.end ?? startT + 90 * MIN)));
  const [location, setLocation] = useState(ev?.location ?? '');
  const [repeat, setRepeat] = useState(Boolean(editor.repeat));
  const [days, setDays] = useState<number[]>([new Date(startT).getDay()]);
  const [weeks, setWeeks] = useState(16);
  const [scope, setScope] = useState<'one' | 'series'>('one');
  const [pinned, setPinned] = useState(Boolean(ev?.protected));
  const isStudy = ev?.kind === 'study';
  const task = ev?.taskId ? state.tasks.find((t) => t.id === ev.taskId) : undefined;

  const start = dateTime(date, from);
  let end = dateTime(date, to);
  if (end <= start) end = start + 60 * MIN;
  const valid = (title.trim() || isStudy) && !Number.isNaN(start) && !Number.isNaN(end);

  const save = () => {
    if (!valid) return;
    if (ev) dispatch({ type: 'event/update', id: ev.id, patch: { title: title.trim() || ev.title, kind, start, end, location, protected: isStudy ? pinned : undefined }, scope });
    else dispatch({ type: 'event/add', input: { title, kind, start, end, location, repeatDays: repeat ? days : undefined, weeks: repeat ? weeks : 1 } });
    onClose();
  };
  const remove = () => {
    if (!ev) return;
    dispatch({ type: 'event/delete', id: ev.id, scope });
    onClose();
  };

  return (
    <Modal
      title={ev ? (isStudy ? 'Study session' : 'Edit event') : 'New event'}
      onClose={onClose}
      footer={
        <>
          {ev ? (
            <button className="btn ghost danger" onClick={remove}>
              Delete{ev.seriesId && scope === 'series' ? ' all following' : ''}
            </button>
          ) : null}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={save} disabled={!valid}>
            {ev ? 'Save changes' : 'Add event'}
          </button>
        </>
      }
    >
      {isStudy ? (
        <div className="study-info">
          <p className="study-title">{ev!.title}</p>
          {task ? <p className="field-hint">Part of {task.title}. Change the time below, or drag it in Week. StudyBud learns which hours you like.</p> : null}
          {ev!.status === 'planned' && ev!.end <= state.now ? (
            <div className="field">
              <span className="field-label">How did it go?</span>
              <CheckinButtons blockId={ev!.id} />
            </div>
          ) : null}
          {ev!.status === 'planned' && ev!.end > state.now ? (
            <button
              className="btn ghost"
              onClick={() => {
                dispatch({ type: 'block/answer', blockId: ev!.id, answer: 'skipped' });
                onClose();
              }}
            >
              Skip this session
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <Field label="Title">
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Statistics lecture" />
          </Field>
          <Field label="Type">
            <Segmented label="Event type" value={kind as Exclude<EventKind, 'study'>} options={EVENT_KINDS} onChange={(v) => setKind(v)} />
          </Field>
        </>
      )}
      <div className="row3">
        <Field label="Date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="From">
          <input type="time" value={from} step={300} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To">
          <input type="time" value={to} step={300} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      {!isStudy ? (
        <Field label="Location (optional)">
          <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="e.g. Room 3-104" />
        </Field>
      ) : (
        <label className="check">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          <span>Keep this session where it is (StudyBud won’t move it)</span>
        </label>
      )}
      {!ev ? (
        <>
          <label className="check">
            <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />
            <span>Repeats every week</span>
          </label>
          {repeat ? (
            <div className="row2">
              <Field label="On">
                <DayPicker value={days} onChange={setDays} />
              </Field>
              <Field label="For">
                <select value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
                  {[4, 8, 12, 16, 20].map((w) => (
                    <option key={w} value={w}>
                      {w} weeks
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          ) : null}
        </>
      ) : ev.seriesId ? (
        <Field label="Apply to">
          <Segmented
            label="Apply changes to"
            value={scope}
            options={[
              { value: 'one', label: 'Only this one' },
              { value: 'series', label: 'This and following' },
            ]}
            onChange={setScope}
          />
        </Field>
      ) : null}
    </Modal>
  );
}

// ───────────────────────────── Tasks ─────────────────────────────

const ESTIMATES = [30, 60, 120, 180, 240, 360];

export function TaskEditor({ task, onClose }: { task?: Task; onClose: () => void }) {
  const { state, dispatch } = useStore();
  const defaultDue = atMinutes(addDays(startOfDay(state.now), 7), 23 * 60 + 59);
  const [title, setTitle] = useState(task?.title ?? '');
  const [course, setCourse] = useState(task?.course ?? '');
  const [kind, setKind] = useState<TaskKind>(task?.kind ?? 'other');
  const [kindTouched, setKindTouched] = useState(Boolean(task));
  const [date, setDate] = useState(toInputDate(task?.due ?? defaultDue));
  const [time, setTime] = useState(toInputTime(minutesOfDay(task?.due ?? defaultDue)));
  const [estimate, setEstimate] = useState<number>(task?.estimateMin ?? 0);
  const [weight, setWeight] = useState(task?.weight ?? 3);
  const [usePace, setUsePace] = useState(task ? task.paceRatio !== 1 || paceFor(state.learning, task.kind).source === 'none' : true);
  const [spaced, setSpaced] = useState(task?.spaced ?? true);
  const [aiSteps, setAiSteps] = useState<{ title: string; minutes: number }[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [aiNote, setAiNote] = useState('');
  const { conn } = useAIConnection();

  const effectiveKind = kindTouched ? kind : detectKind(title);
  const est = estimate || DEFAULT_ESTIMATE[effectiveKind];
  const pace = paceFor(state.learning, effectiveKind);
  const planned = usePace ? applyPace(est, pace.ratio) : est;
  const auto = useMemo(() => breakdown(effectiveKind, planned, title), [effectiveKind, planned, title]);
  // AI steps keep their names and shares when the estimate changes.
  const steps = aiSteps ? rescaleSteps(aiSteps.map((x, i) => ({ id: `ai${i}`, ...x })), planned) : auto;
  const askAI = async () => {
    setAsking(true);
    setAiNote('');
    const got = await suggestSteps(title.trim(), effectiveKind, planned);
    setAsking(false);
    if (got) setAiSteps(got);
    else setAiNote('The AI model didn’t answer, so the built-in steps stay.');
  };
  const due = dateTime(date, time);
  const valid = title.trim().length > 0 && !Number.isNaN(due);

  const save = (plan: boolean) => {
    if (!valid) return;
    const input = { title, course, kind: effectiveKind, due, estimateMin: est, weight, usePace, spaced, ...(aiSteps && !task ? { steps: aiSteps, stepsBy: 'ai' as const } : {}) };
    if (task) dispatch({ type: 'task/update', id: task.id, patch: input });
    else dispatch({ type: 'task/add', input, plan });
    onClose();
  };

  return (
    <Modal
      title={task ? 'Edit task' : 'New task'}
      onClose={onClose}
      footer={
        <>
          {task ? (
            <button
              className="btn ghost danger"
              onClick={() => {
                dispatch({ type: 'task/delete', id: task.id });
                onClose();
              }}
            >
              Delete
            </button>
          ) : null}
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          {task ? (
            <button className="btn primary" onClick={() => save(false)} disabled={!valid}>
              Save changes
            </button>
          ) : (
            <>
              <button className="btn" onClick={() => save(false)} disabled={!valid}>
                Save only
              </button>
              <button className="btn primary" onClick={() => save(true)} disabled={!valid}>
                Save and plan
              </button>
            </>
          )}
        </>
      }
    >
      <Field label="What do you need to do?">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Statistics problem set 4" />
      </Field>
      <div className="row2">
        <Field label="Course (optional)">
          <input value={course} onChange={(e) => setCourse(e.target.value)} placeholder="e.g. Statistics" />
        </Field>
        <Field label="Kind of work">
          <select
            value={effectiveKind}
            onChange={(e) => {
              setKind(e.target.value as TaskKind);
              setKindTouched(true);
            }}
          >
            {TASK_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="row2">
        <Field label="Due date">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Time">
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </Field>
      </div>
      <Field label="How long do you think it takes?" hint={estimate ? undefined : `Not sure? StudyBud assumes ${fmtHours(DEFAULT_ESTIMATE[effectiveKind])} for ${KIND_PLURAL[effectiveKind]}.`}>
        <div className="choice-row">
          {ESTIMATES.map((m) => (
            <button key={m} type="button" className={`pill ${estimate === m ? 'on' : ''}`} onClick={() => setEstimate(m)} aria-pressed={estimate === m}>
              {fmtHours(m)}
            </button>
          ))}
          <input
            className="mini"
            type="number"
            min={0.25}
            max={40}
            step={0.25}
            value={estimate && !ESTIMATES.includes(estimate) ? estimate / 60 : ''}
            placeholder="h"
            aria-label="Other estimate in hours"
            onChange={(e) => setEstimate(Math.round(Number(e.target.value) * 60) || 0)}
          />
        </div>
      </Field>
      {pace.source !== 'none' && Math.abs(pace.ratio - 1) >= 0.1 ? (
        <label className="check pace-check">
          <input type="checkbox" checked={usePace} onChange={(e) => setUsePace(e.target.checked)} />
          <span>
            Plan with my real pace: <strong>{fmtHours(applyPace(est, pace.ratio))}</strong> instead of {fmtHours(est)}.{' '}
            <span className="muted">
              {pace.source === 'kind' ? `Your ${KIND_PLURAL[effectiveKind]}` : 'Your tasks'} usually take {fmtRatio(pace.ratio)} your estimate ({pace.n} finished).
            </span>
          </span>
        </label>
      ) : null}
      <Field label="How important is it?">
        <Segmented
          label="Importance"
          value={String(weight >= 5 ? 5 : weight <= 2 ? 2 : 3)}
          options={IMPORTANCE.map((i) => ({ value: String(i.weight), label: i.label }))}
          onChange={(v) => setWeight(Number(v))}
        />
      </Field>
      {effectiveKind === 'exam' ? (
        <label className="check">
          <input type="checkbox" checked={spaced} onChange={(e) => setSpaced(e.target.checked)} />
          <span>Spread the review over several days (you remember more than when cramming)</span>
        </label>
      ) : null}
      {!task ? (
        <div className="steps-preview">
          <div className="steps-preview-head">
            <span className="field-label">{aiSteps ? 'Steps suggested by AI' : 'Steps StudyBud will plan'}</span>
            {conn && title.trim() ? (
              <button type="button" className="link-btn" onClick={() => void askAI()} disabled={asking}>
                <IconSparkle size={12} /> {asking ? 'Asking the AI…' : aiSteps ? 'Suggest again' : 'Suggest steps for this task'}
              </button>
            ) : null}
            {aiSteps ? (
              <button type="button" className="link-btn" onClick={() => setAiSteps(null)}>
                Use the built-in steps
              </button>
            ) : null}
          </div>
          <ol>
            {steps.map((s) => (
              <li key={s.id}>
                <span>{s.title.charAt(0).toUpperCase() + s.title.slice(1)}</span>
                <span className="muted">{fmtHours(s.minutes)}</span>
              </li>
            ))}
          </ol>
          <p className="field-hint">Spread over the days before the deadline, one step a day where possible. You can rename steps after saving.</p>
          {aiNote ? <p className="note">{aiNote}</p> : null}
        </div>
      ) : null}
    </Modal>
  );
}

// ───────────────────────────── Done: how long did it take? ─────────────────────────────

export function CompleteDialog({ task, onClose }: { task: Task; onClose: () => void }) {
  const { dispatch } = useStore();
  const [custom, setCustom] = useState('');
  const finish = (minutes?: number) => {
    dispatch({ type: 'task/complete', id: task.id, actualMin: minutes });
    onClose();
  };
  return (
    <Modal title={`${task.title} is done`} onClose={onClose}>
      <p>How long did it take in total? You estimated {fmtHours(task.estimateMin)}. This teaches StudyBud how long work like this really takes you.</p>
      <div className="choice-row">
        {paceChoices(task.estimateMin, task.doneMin).map((m) => (
          <button key={m} className={`pill ${m === task.estimateMin ? 'mark' : ''}`} onClick={() => finish(m)}>
            {fmtHours(m)}
          </button>
        ))}
      </div>
      <div className="row2 tight">
        <Field label="Or type it (hours)">
          <input type="number" min={0.25} step={0.25} value={custom} onChange={(e) => setCustom(e.target.value)} />
        </Field>
        <div className="field end">
          <button className="btn" disabled={!Number(custom)} onClick={() => finish(Math.round(Number(custom) * 60))}>
            Save
          </button>
        </div>
      </div>
      <button className="link-btn" onClick={() => finish(undefined)}>
        I don’t know, just mark it done
      </button>
    </Modal>
  );
}
