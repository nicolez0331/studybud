import { useMemo } from 'react';
import { forecastTasks } from '../engine/forecast';
import { freeToday } from '../engine/nextAction';
import { addDays, fmtDue, fmtHours, fmtLongDate, fmtRelative, greeting, startOfDay } from '../engine/time';
import { useMedia, useStore } from '../store/context';
import { HeldLine } from '../components/Assistant';
import { AssistantCards } from '../components/Cards';
import { IconChat, IconPlus } from '../components/Icons';
import { RouteTimeline, NowCard } from '../components/Timeline';
import { Empty, HealthChip, useUI } from '../components/ui';

export function SampleBanner() {
  const { dispatch } = useStore();
  return (
    <div className="banner">
      <span>You’re looking at sample data: a made-up student week, so you can see what StudyBud does.</span>
      <button className="btn small" onClick={() => dispatch({ type: 'reset' })}>
        Start with my own week
      </button>
    </div>
  );
}

export function TodayView() {
  const { state } = useStore();
  const ui = useUI();
  const compact = useMedia('(max-width: 1180px)');
  const now = state.now;
  const today = startOfDay(now);
  const forecast = useMemo(() => forecastTasks(state, now), [state, now]);
  const open = state.tasks.filter((t) => !t.completedAt && t.due > now).sort((a, b) => a.due - b.due);
  const left = state.events.filter((e) => e.kind === 'study' && e.status === 'planned' && e.end > now && e.start < addDays(today, 1));
  const free = freeToday(state, now);
  const risky = open.find((t) => {
    const h = forecast.get(t.id)?.health;
    return h === 'overloaded' || h === 'tight';
  });

  let summary: string;
  if (!state.events.length && !state.tasks.length) summary = 'Your week is empty so far. Add a deadline and StudyBud plans the work around your classes.';
  else {
    summary = left.length ? `${left.length} study session${left.length === 1 ? '' : 's'} left today` : 'No study sessions left today';
    summary += free >= 30 ? `, and ${fmtHours(free)} of free time.` : '.';
    if (risky) summary += ` ${risky.title} is ${forecast.get(risky.id)!.health === 'overloaded' ? 'short on time' : 'getting tight'}.`;
    else if (open.length) summary += ' Every deadline is on track.';
  }

  return (
    <div className="view today">
      {state.settings.sample ? <SampleBanner /> : null}
      <header className="page-head">
        <p className="page-date">{fmtLongDate(now)}</p>
        <h1>
          {greeting(now)}
          {state.settings.name ? `, ${state.settings.name}` : ''}
        </h1>
        <p className="lead">{summary}</p>
      </header>

      <NowCard />

      {compact ? (
        <>
          {state.prompts.some((p) => p.status === 'pending' && p.heldReason) ? <HeldLine className="held-line" /> : null}
          <AssistantCards />
          <button className="ask-inline" onClick={() => ui.openAssistant()}>
            <IconChat size={17} /> Tell StudyBud what’s going on…
          </button>
        </>
      ) : null}

      <section className="section">
        <div className="section-head">
          <h2>Today</h2>
          <button className="btn small ghost" onClick={() => ui.open({ type: 'event' })}>
            <IconPlus size={14} /> Event
          </button>
        </div>
        <RouteTimeline day={today} />
      </section>

      <section className="section">
        <div className="section-head">
          <h2>Deadlines ahead</h2>
          {open.length ? (
            <button className="link-btn" onClick={() => ui.setView('tasks')}>
              All tasks
            </button>
          ) : null}
        </div>
        {open.length ? (
          <ul className="deadlines">
            {open.slice(0, 4).map((t) => {
              const f = forecast.get(t.id)!;
              const done = Math.min(100, (t.doneMin / Math.max(1, t.effortMin)) * 100);
              const planned = Math.min(100 - done, (f.plannedMin / Math.max(1, t.effortMin)) * 100);
              return (
                <li key={t.id}>
                  <button className="deadline" onClick={() => ui.open({ type: 'task', task: t })}>
                    <span className="deadline-main">
                      <strong>{t.title}</strong>
                      <span className="muted">
                        Due {fmtDue(t.due, now)} ({fmtRelative(t.due, now)})
                      </span>
                    </span>
                    <span className="mini-bar" aria-hidden="true">
                      <span className="bar-done" style={{ width: `${done}%` }} />
                      <span className="bar-planned" style={{ width: `${planned}%` }} />
                    </span>
                    <HealthChip health={f.health} label={f.label} />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <Empty title="No deadlines yet">
            Type one in plain words, like “Essay due Friday, about 4 h”, or add it as a task.{' '}
            <button className="link-btn" onClick={() => ui.open({ type: 'task' })}>
              Add a task
            </button>
          </Empty>
        )}
      </section>
    </div>
  );
}
