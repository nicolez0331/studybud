import { useMemo, useState } from 'react';
import { forecastTasks, type TaskForecast } from '../engine/forecast';
import { KIND_LABEL, KIND_PLURAL } from '../engine/kinds';
import { fmtRatio } from '../engine/pace';
import { remainingMin } from '../engine/priority';
import { DAY, fmtDue, fmtHours, fmtRelative, startOfWeek } from '../engine/time';
import { useStore } from '../store/context';
import type { Task } from '../types';
import { StepsEditor } from '../components/Cards';
import { IconCheck, IconClock, IconList, IconPencil, IconPlay, IconPlus, IconSparkle } from '../components/Icons';
import { openFocusTimer } from '../components/Overlays';
import { Empty, HealthChip, useUI } from '../components/ui';

function TaskCard({ task, f }: { task: Task; f: TaskForecast }) {
  const { state, dispatch } = useStore();
  const ui = useUI();
  const [more, setMore] = useState(false);
  const [editSteps, setEditSteps] = useState(false);
  const now = state.now;
  const running = state.focus?.taskId === task.id;
  const total = Math.max(1, task.effortMin);
  const done = Math.min(task.doneMin, total);
  const planned = Math.min(f.plannedMin, total - done);
  const open = Math.max(0, total - done - planned);
  let acc = 0;
  const steps = task.steps.map((s) => {
    const from = acc;
    acc += s.minutes;
    return { ...s, done: task.doneMin >= acc - 1, started: task.doneMin > from };
  });
  const left = remainingMin(task);
  return (
    <article className="task" aria-label={task.title}>
      <div className="task-top">
        <div>
          <h3>{task.title}</h3>
          <p className="task-sub">
            {[task.course, KIND_LABEL[task.kind]].filter(Boolean).join(', ')}. Due {fmtDue(task.due, now)} ({fmtRelative(task.due, now)})
          </p>
        </div>
        <HealthChip health={f.health} label={f.label} />
      </div>
      <div className="bar" role="img" aria-label={`${fmtHours(done)} done, ${fmtHours(planned)} planned, ${fmtHours(open)} without a time`}>
        <span className="bar-done" style={{ width: `${(done / total) * 100}%` }} />
        <span className="bar-planned" style={{ width: `${(planned / total) * 100}%` }} />
        <span className="bar-open" style={{ width: `${(open / total) * 100}%` }} />
      </div>
      <p className="task-numbers">
        <span className="key k-done" /> {fmtHours(done)} done <span className="key k-planned" /> {fmtHours(planned)} planned
        {open >= 5 ? (
          <>
            <span className="key k-open" /> {fmtHours(open)} without a time
          </>
        ) : null}
      </p>
      {f.health === 'overloaded' || f.health === 'tight' ? <p className="task-warn">{f.detail}.</p> : null}
      {Math.abs(task.paceRatio - 1) >= 0.1 ? (
        <p className="task-pace">
          <IconSparkle size={12} /> You estimated {fmtHours(task.estimateMin)}; StudyBud plans {fmtHours(task.effortMin)} because your {KIND_PLURAL[task.kind]} usually take {fmtRatio(task.paceRatio)} your estimate.
        </p>
      ) : null}
      {steps.length > 1 ? (
        <div className="steps-head">
          <span>
            <IconList size={12} /> Steps{task.stepsBy === 'ai' ? ', suggested by AI' : task.stepsBy === 'you' ? ', your own' : ''}
          </span>
          <button className="link-btn" onClick={() => setEditSteps(true)}>
            Edit steps
          </button>
        </div>
      ) : null}
      {steps.length > 1 ? (
        <ol className="steps">
          {steps.map((s) => (
            <li key={s.id} className={s.done ? 'done' : s.started ? 'started' : ''}>
              {s.done ? <IconCheck size={12} /> : <span className="step-dot" />}
              <span>{s.title.charAt(0).toUpperCase() + s.title.slice(1)}</span>
              <span className="muted">{fmtHours(s.minutes)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      <div className="task-actions">
        {f.unplannedMin >= 15 ? (
          <button className="btn primary small" onClick={() => dispatch({ type: 'task/plan', id: task.id })}>
            <IconSparkle size={13} /> Plan it
          </button>
        ) : null}
        {running ? (
          <button className="btn small running" onClick={openFocusTimer}>
            <IconClock size={13} /> Timer running, open it
          </button>
        ) : left > 0 && !state.focus ? (
          <button
            className="btn small"
            onClick={() => dispatch({ type: 'focus/now', taskId: task.id, minutes: Math.min(60, Math.max(25, left)) })}
            title="Starts a focus timer for this task. Suggestions wait until it ends."
          >
            <IconPlay size={12} /> Start timer
          </button>
        ) : null}
        {more ? (
          <span className="choice-row inline">
            {[30, 60, 120].map((m) => (
              <button
                key={m}
                className="pill"
                onClick={() => {
                  dispatch({ type: 'task/more', id: task.id, minutes: m });
                  setMore(false);
                }}
              >
                +{fmtHours(m)}
              </button>
            ))}
          </span>
        ) : (
          <button className="btn small ghost" onClick={() => setMore(true)}>
            Needs more time
          </button>
        )}
        <button className="btn small ghost" onClick={() => ui.open({ type: 'complete', task })}>
          <IconCheck size={13} /> Mark done
        </button>
        <span className="grow" />
        <button className="icon-btn" onClick={() => ui.open({ type: 'task', task })} aria-label={`Edit ${task.title}`}>
          <IconPencil size={16} />
        </button>
      </div>
      {editSteps ? <StepsEditor task={task} onClose={() => setEditSteps(false)} /> : null}
    </article>
  );
}

export function TasksView() {
  const { state, dispatch } = useStore();
  const ui = useUI();
  const [showDone, setShowDone] = useState(false);
  const now = state.now;
  const forecast = useMemo(() => forecastTasks(state, now), [state, now]);
  const open = state.tasks.filter((t) => !t.completedAt).sort((a, b) => a.due - b.due);
  const weekEnd = startOfWeek(now) + 7 * DAY;
  const thisWeek = open.filter((t) => t.due < weekEnd);
  const later = open.filter((t) => t.due >= weekEnd);
  const done = state.tasks.filter((t) => t.completedAt).sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0));
  const unplanned = [...forecast.values()].reduce((s, f) => s + (f.health === 'done' || f.health === 'overdue' ? 0 : f.unplannedMin), 0);

  return (
    <div className="view tasks">
      <header className="page-head row">
        <div>
          <h1>Tasks</h1>
          <p className="lead">{open.length ? `${open.length} open. ${unplanned >= 15 ? `${fmtHours(unplanned)} of work still needs a time.` : 'Everything has time planned.'}` : 'Deadlines, readings, exams: anything with work behind it.'}</p>
        </div>
        <div className="head-actions">
          {unplanned >= 15 ? (
            <button className="btn small" onClick={() => dispatch({ type: 'week/plan' })}>
              <IconSparkle size={13} /> Plan all
            </button>
          ) : null}
          <button className="btn primary small" onClick={() => ui.open({ type: 'task' })}>
            <IconPlus size={14} /> Add task
          </button>
        </div>
      </header>

      {!open.length ? (
        <Empty title="No open tasks" action={<button className="btn primary" onClick={() => ui.open({ type: 'task' })}>Add your first task</button>}>
          You can also just tell the assistant, for example “Lab report due Thursday, 3 h”.
        </Empty>
      ) : null}

      {thisWeek.length ? (
        <section className="section">
          <h2>Due this week</h2>
          <div className="task-list">
            {thisWeek.map((t) => (
              <TaskCard key={t.id} task={t} f={forecast.get(t.id)!} />
            ))}
          </div>
        </section>
      ) : null}
      {later.length ? (
        <section className="section">
          <h2>Later</h2>
          <div className="task-list">
            {later.map((t) => (
              <TaskCard key={t.id} task={t} f={forecast.get(t.id)!} />
            ))}
          </div>
        </section>
      ) : null}
      {done.length ? (
        <section className="section">
          <button className="section-toggle" onClick={() => setShowDone(!showDone)} aria-expanded={showDone}>
            <h2>Done ({done.length})</h2>
          </button>
          {showDone ? (
            <ul className="done-list">
              {done.map((t) => (
                <li key={t.id}>
                  <IconCheck size={14} />
                  <span className="done-title">{t.title}</span>
                  <span className="muted">
                    {t.actualMin ? `Took ${fmtHours(t.actualMin)}, estimated ${fmtHours(t.estimateMin)}` : `Estimated ${fmtHours(t.estimateMin)}`}
                  </span>
                  <button className="link-btn" onClick={() => dispatch({ type: 'task/reopen', id: t.id })}>
                    Reopen
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
