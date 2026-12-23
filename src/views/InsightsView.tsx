import { useMemo, useState } from 'react';
import { findInsights, fmtRate, paceRows, partRows, weekStats } from '../engine/insights';
import { fmtRatio } from '../engine/pace';
import { busyState } from '../engine/proactive';
import { DAILY_CAP } from '../engine/state';
import { DAY, dayKey, fmtHours, fmtTime, sameDay, startOfDay, WEEKDAYS } from '../engine/time';
import { useStore } from '../store/context';
import { STUDY_LINK } from '../study';
import type { Decision } from '../types';
import { IconBell, IconCheck, IconClock, IconSparkle } from '../components/Icons';
import { Empty } from '../components/ui';

const PROACTIVITY_LABEL = { quiet: 'Rarely', balanced: 'Balanced', active: 'Often' } as const;

const SCALE_MIN = 0.5;
const SCALE_MAX = 2;
const pos = (r: number) => ((Math.min(SCALE_MAX, Math.max(SCALE_MIN, r)) - SCALE_MIN) / (SCALE_MAX - SCALE_MIN)) * 100;

const TONE: Record<Decision['tone'], { label: string; Icon: typeof IconCheck }> = {
  held: { label: 'Waited', Icon: IconClock },
  shown: { label: 'Spoke up', Icon: IconBell },
  learned: { label: 'Learned', Icon: IconSparkle },
  info: { label: 'Note', Icon: IconCheck },
};

function dayTitle(t: number, now: number): string {
  if (sameDay(t, now)) return 'Today';
  if (sameDay(t, now - DAY)) return 'Yesterday';
  const d = new Date(t);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()}`;
}

export function InsightsView() {
  const { state, dispatch } = useStore();
  const [allDecisions, setAllDecisions] = useState(false);
  const now = state.now;
  // A rolling window, so the numbers mean something on a Monday morning too.
  const week = useMemo(() => weekStats(state, now - 7 * DAY, now), [state, now]);
  const last = useMemo(() => weekStats(state, now - 14 * DAY, now - 7 * DAY), [state, now]);
  const pace = paceRows(state.learning);
  const parts = partRows(state.learning);
  const best = parts.filter((p) => p.n >= 3).sort((a, b) => b.rate - a.rate)[0];
  const insights = findInsights(state);
  const answered = week.done + week.partial + week.skipped;
  const busy = busyState(state, now);
  const cap = DAILY_CAP[state.settings.proactivity];
  const usedToday = Math.min(cap, state.promptsShown[dayKey(now)] ?? 0);

  // What the assistant did in the last 7 days, from the activity log.
  const since = now - 7 * DAY;
  const recent = state.log.filter((l) => l.t >= since);
  const suggested = recent.filter((l) => l.type === 'prompt_shown' && (l.data.kind === 'proposal' || l.data.kind === 'overload')).length;
  const accepted = recent.filter((l) => l.type === 'proposal_accepted' || l.type === 'proposal_edited').length;
  const waited = state.decisions.filter((d) => d.t >= since && d.tone === 'held').length;

  const decisions = state.decisions.slice(0, allDecisions ? 30 : 6);
  const groups: { day: number; items: Decision[] }[] = [];
  for (const d of decisions) {
    const day = startOfDay(d.t);
    const g = groups[groups.length - 1];
    if (g && g.day === day) g.items.push(d);
    else groups.push({ day, items: [d] });
  }

  return (
    <div className="view insights">
      <header className="page-head">
        <h1>Insights</h1>
        <p className="lead">What StudyBud has learned about how you work, and what it did because of it.</p>
      </header>

      <section className="section">
        <h2>Last 7 days</h2>
        <div className="stats three">
          <div className="stat">
            <span className="stat-value">{fmtHours(week.studiedMin)}</span>
            <span className="stat-label">studied{last.studiedMin ? `, ${fmtHours(last.studiedMin)} the week before` : ''}</span>
          </div>
          <div className="stat">
            <span className="stat-value">
              {week.done + week.partial}
              <small> of {answered}</small>
            </span>
            <span className="stat-label">planned sessions happened</span>
          </div>
          <div className="stat">
            <span className="stat-value">{week.tasksDone}</span>
            <span className="stat-label">tasks finished</span>
          </div>
        </div>
        {week.open ? <p className="muted small">{week.open} past session{week.open === 1 ? '' : 's'} still waiting for a check-in.</p> : null}
      </section>

      <section className="section">
        <h2>Your pace</h2>
        <p className="section-lead">How long work really takes you compared with your own estimate. New tasks are planned with this, so your week stays realistic.</p>
        {pace.length ? (
          <div className="pace">
            <div className="pace-scale" aria-hidden="true">
              <span style={{ left: `${pos(0.5)}%` }}>0.5×</span>
              <span style={{ left: `${pos(1)}%` }}>your estimate</span>
              <span style={{ left: `${pos(1.5)}%` }}>1.5×</span>
              <span style={{ left: `${pos(2)}%` }}>2×</span>
            </div>
            {pace.map((r) => (
              <div key={r.kind} className="pace-row">
                <span className="pace-label">{r.label}</span>
                <span className="pace-track" role="img" aria-label={`${r.label}: ${fmtRatio(r.ratio)} your estimate`}>
                  <span className="pace-one" style={{ left: `${pos(1)}%` }} />
                  <span className={`pace-fill ${r.ratio >= 1 ? 'slow' : 'fast'}`} style={{ left: `${Math.min(pos(1), pos(r.ratio))}%`, width: `${Math.abs(pos(r.ratio) - pos(1))}%` }} />
                  <span className="pace-dot" style={{ left: `${pos(r.ratio)}%` }} />
                </span>
                <span className="pace-value">
                  {fmtRatio(r.ratio)} <small>{r.n} task{r.n === 1 ? '' : 's'}</small>
                </span>
              </div>
            ))}
          </div>
        ) : (
          <Empty title="Nothing learned yet">When you finish a task, StudyBud asks how long it really took. After two answers for a kind of work, it plans with your real pace.</Empty>
        )}
      </section>

      <section className="section">
        <h2>When your sessions really happen</h2>
        {parts.some((p) => p.n) ? (
          <>
            {best ? (
              <p className="section-lead">
                {best.label} work best for you: {fmtRate(best.rate)} of planned sessions happen.
              </p>
            ) : null}
            <div className="parts">
              {parts.map((p) => (
                <div key={p.part} className="part-row">
                  <span className="pace-label">{p.label}</span>
                  <span className="part-track">
                    <span className="part-fill" style={{ width: `${p.n ? p.rate * 100 : 0}%` }} />
                  </span>
                  <span className="pace-value">
                    {p.n ? fmtRate(p.rate) : '–'} <small>{p.n} session{p.n === 1 ? '' : 's'}</small>
                  </span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <Empty title="No check-ins yet">After each session, one tap tells StudyBud whether it happened. Patterns show up here.</Empty>
        )}
      </section>

      <section className="section">
        <h2>Patterns</h2>
        {insights.length ? (
          <ul className="patterns">
            {insights.map((i) => (
              <li key={i.id}>
                <IconSparkle size={13} />
                <div>
                  <strong>{i.title}</strong>
                  <p>{i.detail}</p>
                </div>
                {i.action ? (
                  <button className="btn small" onClick={() => dispatch({ type: 'insight/apply', insight: i })}>
                    {i.actionLabel}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No patterns yet. They appear after a few weeks of check-ins.</p>
        )}
      </section>

      <section className="section">
        <h2>Recent decisions</h2>
        <p className="section-lead">
          {STUDY_LINK
            ? 'What StudyBud did and learned, newest first.'
            : suggested || waited
            ? `In the last 7 days StudyBud brought up ${suggested} suggestion${suggested === 1 ? '' : 's'} (you accepted ${accepted}) and waited ${waited} time${waited === 1 ? '' : 's'} for a better moment.`
            : 'When StudyBud speaks up, waits for a better moment or learns something, it notes why here.'}
        </p>
        {groups.length ? (
          <div className="decisions">
            {groups.map((g) => (
              <div key={g.day} className="decision-day">
                <h3>{dayTitle(g.day, now)}</h3>
                <ul>
                  {g.items.map((d, i) => {
                    const { Icon, label } = TONE[d.tone];
                    return (
                      <li key={`${d.t}-${i}`} className={`d-${d.tone}`}>
                        <span className="d-icon" title={label}>
                          <Icon size={13} />
                        </span>
                        <span className="d-time">{fmtTime(d.t)}</span>
                        <span className="d-text">{d.text}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {state.decisions.length > 6 ? (
              <button className="link-btn" onClick={() => setAllDecisions(!allDecisions)}>
                {allDecisions ? 'Show fewer' : `Show more (${Math.min(30, state.decisions.length)})`}
              </button>
            ) : null}
          </div>
        ) : (
          <p className="muted">Nothing yet.</p>
        )}
      </section>

      {STUDY_LINK ? null : (
      <details className="section rules-box">
        <summary>
          <h2>How StudyBud decides when to speak up</h2>
        </summary>
        <dl className="rules">
          <div>
            <dt>When</dt>
            <dd>
              Never during a class, an exam, a focus session or the night, unless a deadline is less than a day away. What it holds back waits for your next break.{' '}
              <span className="rule-now">Right now: {busy.busy ? `${busy.reason}, so it waits` : 'you’re free, so updates can come through'}.</span>
            </dd>
          </div>
          <div>
            <dt>How often</dt>
            <dd>
              {PROACTIVITY_LABEL[state.settings.proactivity]}: up to {cap} suggestion{cap === 1 ? '' : 's'} a day, never more than two at once.{' '}
              <span className="rule-now">
                Today: {usedToday} of {cap} used.
              </span>
            </dd>
          </div>
          <div>
            <dt>Reminders</dt>
            <dd>{state.settings.sessionReminderMin ? `${state.settings.sessionReminderMin} minutes before each planned study session, on time, but never at night or during a focus session.` : 'Off.'}</dd>
          </div>
          <div>
            <dt>How</dt>
            <dd>Urgent problems as a notification, normal ones as a card, small tips as a one-line hint. Dismiss the same kind twice and it gets quieter.</dd>
          </div>
          <div>
            <dt>Who decides</dt>
            <dd>You. Nothing in your calendar changes until you accept, and every change can be edited, put off or undone.</dd>
          </div>
        </dl>
      </details>
      )}
    </div>
  );
}
