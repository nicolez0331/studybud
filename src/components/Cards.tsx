// The assistant's cards: suggestions, check-ins, overload options, morning summary, pace questions,
// patterns and the weekly review. Each one ends in a choice the student makes.

import { useMemo, useState } from 'react';
import { applyChanges } from '../engine/actions';
import { KIND_PLURAL } from '../engine/kinds';
import { suggestSteps } from '../engine/llm';
import { paceFor } from '../engine/pace';
import { durMin, fmtDue, fmtHours, fmtTime, fromInputDateTime, MIN, sameDay, toInputDateTime, WEEKDAYS } from '../engine/time';
import { useAIConnection, useStore } from '../store/context';
import type {
  AppState,
  BriefingPrompt,
  CalEvent,
  Change,
  CheckinPrompt,
  ConflictPrompt,
  InsightPrompt,
  OverloadOption,
  OverloadPrompt,
  PacePrompt,
  Prompt,
  ProposalPrompt,
  ReviewPrompt,
  Task,
  TriggerType,
} from '../types';
import { IconAlert, IconCheck, IconClock, IconFlag, IconGauge, IconList, IconLock, IconMail, IconPlus, IconRoute, IconSparkle, IconTrash, IconX } from './Icons';
import { Modal, useUI } from './ui';

const TRIGGER_TEXT: Record<TriggerType, string> = {
  missed: 'Missed session',
  overrun: 'Needs more time',
  conflict: 'Overlap',
  new_deadline: 'New deadline',
  deadline_risk: 'Unplanned work',
  freed_time: 'Free time',
  chat: 'You asked',
  plan_request: 'Plan',
};

function dayWord(t: number, now: number): string {
  if (sameDay(t, now)) return 'Today';
  if (sameDay(t, now - 86_400_000)) return 'Yesterday';
  if (sameDay(t, now + 86_400_000)) return 'Tomorrow';
  return WEEKDAYS[new Date(t).getDay()];
}

function when(t: number, now: number): string {
  return `${dayWord(t, now)} ${fmtTime(t)}`;
}

// ───────────────────────────── Suggestion (proposal) ─────────────────────────────

function ChangeRow({ c, now, editing, draft, onDraft }: { c: Change; now: number; editing: boolean; draft?: Change & { off?: boolean }; onDraft: (c: Change & { off?: boolean }) => void }) {
  const len = c.after ? durMin(c.after.start, c.after.end) : c.before ? durMin(c.before.start, c.before.end) : 0;
  const label = c.type === 'move' ? 'Moves' : c.type === 'add' ? (c.taskId ? 'New' : 'Kept free') : 'Removed';
  return (
    <li className={`change c-${c.type} ${draft?.off ? 'off' : ''}`}>
      {editing && c.type !== 'remove' && c.taskId ? (
        <input type="checkbox" checked={!draft?.off} onChange={(e) => draft && onDraft({ ...draft, off: !e.target.checked })} aria-label={`Include ${c.title}`} />
      ) : null}
      <div className="change-main">
        <span className="change-label">{label}</span>
        <span className="change-title">{c.title}</span>
        {c.note ? <span className="change-note">{c.note}</span> : null}
      </div>
      <div className="change-time">
        {editing && c.after && c.taskId && draft && !draft.off ? (
          <input
            type="datetime-local"
            value={toInputDateTime(draft.after!.start)}
            step={900}
            onChange={(e) => {
              const start = fromInputDateTime(e.target.value);
              if (!Number.isNaN(start)) onDraft({ ...draft, after: { start, end: start + len * MIN } });
            }}
            aria-label={`New time for ${c.title}`}
          />
        ) : (
          <>
            {c.before && c.type !== 'add' ? <s>{when(c.before.start, now)}</s> : null}
            {c.after ? <strong>{`${when(c.after.start, now)}–${fmtTime(c.after.end)}`}</strong> : null}
            <span className="change-len">{fmtHours(len)}</span>
          </>
        )}
      </div>
    </li>
  );
}

/** Session names after the plan is applied: parts are renumbered by time, so "Part 2" never comes after "Part 3". */
function futureTitles(state: AppState, p: ProposalPrompt): Map<string, string> {
  const after = applyChanges(state, p.changes, state.now, p.removeIds).events;
  const byId = new Map(after.map((e) => [e.id, e]));
  const out = new Map<string, string>();
  for (const c of p.changes) {
    if (!c.after || !c.taskId) continue;
    let ev: CalEvent | undefined;
    if (c.type === 'move' && c.eventId) {
      const moved = byId.get(c.eventId);
      ev = moved?.rescheduledTo ? byId.get(moved.rescheduledTo) : moved;
    } else if (c.type === 'add') {
      ev = after.find((e) => e.kind === 'study' && e.taskId === c.taskId && e.start === c.after!.start);
    }
    if (ev) out.set(c.id, ev.title);
  }
  return out;
}

// ───────────────────────────── Task breakdown ─────────────────────────────

/** "Lab report: Analyse the results" → "Analyse the results" (the card already names the task). */
function stepName(title: string, task?: Task): string {
  if (task && title.startsWith(`${task.title}: `)) return title.slice(task.title.length + 2);
  return title.replace(/ \(cont\.\)$/, '');
}

const STEP_MINUTES = [15, 30, 45, 60, 75, 90, 120, 150, 180, 240];

/** Rename, resize, add or remove steps; the plan is made again from them. */
export function StepsEditor({ task, onClose }: { task: Task; onClose: () => void }) {
  const { dispatch } = useStore();
  const { conn } = useAIConnection();
  const [rows, setRows] = useState(task.steps.map((x) => ({ title: x.title, minutes: Math.max(15, Math.round(x.minutes / 15) * 15) })));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const total = rows.reduce((m, r) => m + (r.title.trim() ? r.minutes : 0), 0);
  const set = (i: number, patch: Partial<{ title: string; minutes: number }>) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const ask = async () => {
    setBusy(true);
    setNote('');
    const steps = await suggestSteps(task.title, task.kind, Math.max(total, 30));
    setBusy(false);
    if (steps) setRows(steps.map((x) => ({ title: x.title, minutes: Math.max(15, Math.round(x.minutes / 15) * 15) })));
    else setNote('The AI model didn’t answer. Your steps are unchanged.');
  };
  return (
    <Modal
      title={`Steps for ${task.title}`}
      onClose={onClose}
      footer={
        <>
          <span className="muted">Total {fmtHours(total)}</span>
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!rows.some((r) => r.title.trim())}
            onClick={() => {
              dispatch({ type: 'task/steps', id: task.id, steps: rows.filter((r) => r.title.trim()), by: 'you' });
              onClose();
            }}
          >
            Plan these steps
          </button>
        </>
      }
    >
      <p className="field-hint">Steps run in this order. StudyBud spreads them over the days before the deadline, so nothing piles up on one day.</p>
      <ol className="steps-edit">
        {rows.map((r, i) => (
          <li key={i}>
            <input value={r.title} onChange={(e) => set(i, { title: e.target.value })} aria-label={`Step ${i + 1}`} placeholder="What to do" />
            <select value={r.minutes} onChange={(e) => set(i, { minutes: Number(e.target.value) })} aria-label={`Time for step ${i + 1}`}>
              {[...new Set([...STEP_MINUTES, r.minutes])]
                .sort((a, b) => a - b)
                .map((m) => (
                  <option key={m} value={m}>
                    {fmtHours(m)}
                  </option>
                ))}
            </select>
            <button className="icon-btn" onClick={() => setRows((xs) => xs.filter((_, j) => j !== i))} aria-label={`Remove step ${i + 1}`} disabled={rows.length <= 1}>
              <IconTrash size={15} />
            </button>
          </li>
        ))}
      </ol>
      <div className="btn-row">
        <button className="btn small ghost" onClick={() => setRows((xs) => [...xs, { title: '', minutes: 60 }])} disabled={rows.length >= 8}>
          <IconPlus size={13} /> Add a step
        </button>
        {conn ? (
          <button className="btn small ghost" onClick={() => void ask()} disabled={busy}>
            <IconSparkle size={13} /> {busy ? 'Asking the AI…' : 'Suggest steps with AI'}
          </button>
        ) : null}
      </div>
      {note ? <p className="note">{note}</p> : null}
    </Modal>
  );
}

function BreakdownCard({ p }: { p: ProposalPrompt }) {
  const { state, dispatch } = useStore();
  const [editSteps, setEditSteps] = useState(false);
  const [editTimes, setEditTimes] = useState(false);
  const info = p.breakdown!;
  const task = state.tasks.find((t) => t.id === info.taskId);
  const titles = useMemo(() => futureTitles(state, p), [state, p]);
  if (editTimes) return <PlanCard p={p} startEditing onDone={() => setEditTimes(false)} />;
  const sessions = p.changes.filter((c) => c.after && c.taskId === info.taskId && c.type === 'add');
  const others = p.changes.filter((c) => !sessions.includes(c) && c.type !== 'keep');
  // Consecutive sessions of the same step read as one step in two parts.
  const names = sessions.map((c) => stepName(titles.get(c.id) ?? c.title, task));
  const count = (i: number) => names.filter((n) => n === names[i]).length;
  const part = (i: number) => names.slice(0, i + 1).filter((n) => n === names[i]).length;
  return (
    <article className={`card proposal breakdown ${p.urgency === 'high' ? 'urgent' : ''}`} aria-label={p.title}>
      <header className="card-head">
        <span className="badge ai">
          <IconList size={11} /> Task breakdown
        </span>
        <span className="card-meta">
          {new Set(names).size} steps over {info.days} day{info.days === 1 ? '' : 's'}
          {info.aiSteps || task?.stepsBy === 'ai' ? ', steps by AI' : ''}
        </span>
      </header>
      <h3 className="card-title">
        {task?.title ?? p.title}
        {task ? <span className="card-title-sub">, due {fmtDue(task.due, state.now)}</span> : null}
      </h3>
      <ol className="bd-steps">
        {sessions.map((c, i) => (
          <li key={c.id}>
            <span className="bd-name">
              {names[i]}
              {count(i) > 1 ? <span className="muted"> ({part(i)}/{count(i)})</span> : null}
            </span>
            <span className="bd-when">
              {when(c.after!.start, state.now)}–{fmtTime(c.after!.end)}
            </span>
            <span className="bd-len">{fmtHours(durMin(c.after!.start, c.after!.end))}</span>
          </li>
        ))}
      </ol>
      {others.length ? (
        <p className="kept">
          <IconRoute size={12} /> Also: {others.map((c) => `${c.title} moves to ${c.after ? when(c.after.start, state.now) : 'another time'}`).join('; ')}
        </p>
      ) : null}
      {p.outcomes.map((o) => (
        <p key={o.taskId} className={`bd-outcome ${o.ok ? 'ok' : 'short'}`}>
          {o.ok ? <IconCheck size={14} /> : <IconAlert size={14} />} {o.text}
        </p>
      ))}
      <p className="why">
        <span>Why</span> {p.why}
      </p>
      <div className="card-actions">
        <button className="btn primary" onClick={() => dispatch({ type: 'proposal/accept', id: p.id })}>
          Add to calendar
        </button>
        {task ? (
          <button className="btn" onClick={() => setEditSteps(true)}>
            Edit steps
          </button>
        ) : null}
        <button className="btn ghost" onClick={() => setEditTimes(true)}>
          Change times
        </button>
        <button className="btn ghost" onClick={() => dispatch({ type: 'prompt/dismiss', id: p.id })}>
          Not now
        </button>
      </div>
      {editSteps && task ? <StepsEditor task={task} onClose={() => setEditSteps(false)} /> : null}
    </article>
  );
}

export function ProposalCard({ p, startEditing, onDone }: { p: ProposalPrompt; startEditing?: boolean; onDone?: () => void }) {
  if (p.breakdown && !startEditing) return <BreakdownCard p={p} />;
  return <PlanCard p={p} startEditing={startEditing} onDone={onDone} />;
}

function PlanCard({ p, startEditing, onDone }: { p: ProposalPrompt; startEditing?: boolean; onDone?: () => void }) {
  const { state, dispatch } = useStore();
  const titles = useMemo(() => futureTitles(state, p), [state, p]);
  const [editing, setEditing] = useState(Boolean(startEditing));
  const [draft, setDraft] = useState<(Change & { off?: boolean })[]>(() => (startEditing ? p.changes.map((c) => ({ ...c })) : []));
  const actionable = p.changes.filter((c) => c.type !== 'keep');
  const kept = p.changes.filter((c) => c.type === 'keep');
  const editable = actionable.some((c) => c.after && c.taskId);
  const startEdit = () => {
    setDraft(p.changes.map((c) => ({ ...c })));
    setEditing(true);
  };
  const save = () => dispatch({ type: 'proposal/edit', id: p.id, changes: draft.filter((c) => !c.off).map(({ off: _off, ...c }) => c) });
  return (
    <article className={`card proposal ${p.urgency === 'high' ? 'urgent' : ''}`} aria-label={p.title}>
      <header className="card-head">
        <span className="badge ai">
          <IconSparkle size={11} /> {p.userInitiated ? 'Plan' : 'Suggestion'}
        </span>
        <span className="card-meta">{TRIGGER_TEXT[p.trigger]}</span>
        {!p.userInitiated ? (
          <button className="icon-btn" onClick={() => dispatch({ type: 'prompt/dismiss', id: p.id })} aria-label="Dismiss suggestion">
            <IconX size={16} />
          </button>
        ) : null}
      </header>
      <h3 className="card-title">{p.title}</h3>
      <ul className="changes">
        {actionable.map((c) => (
          <ChangeRow
            key={c.id}
            c={titles.has(c.id) ? { ...c, title: titles.get(c.id)! } : c}
            now={state.now}
            editing={editing}
            draft={draft.find((d) => d.id === c.id)}
            onDraft={(n) => setDraft((xs) => xs.map((x) => (x.id === n.id ? n : x)))}
          />
        ))}
      </ul>
      {kept.length ? (
        <p className="kept">
          <IconLock size={12} /> Stays as it is: {kept.map((k) => k.title).join('; ')}
        </p>
      ) : null}
      {p.outcomes.length ? (
        <ul className="outcomes">
          {p.outcomes.map((o) => (
            <li key={o.taskId} className={o.ok ? 'ok' : 'short'}>
              {o.ok ? <IconCheck size={14} /> : <IconAlert size={14} />} {o.text}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="why">
        <span>Why</span> {p.why}
      </p>
      <div className="card-actions">
        {editing ? (
          <>
            <button className="btn primary" onClick={save}>
              Save my version
            </button>
            <button
              className="btn ghost"
              onClick={() => {
                setEditing(false);
                onDone?.();
              }}
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            <button className="btn primary" onClick={() => dispatch({ type: 'proposal/accept', id: p.id })}>
              {p.userInitiated ? 'Add to calendar' : 'Accept'}
            </button>
            {editable ? (
              <button className="btn" onClick={startEdit}>
                Edit
              </button>
            ) : null}
            {p.userInitiated ? (
              <button className="btn ghost" onClick={() => dispatch({ type: 'prompt/dismiss', id: p.id })}>
                Not now
              </button>
            ) : (
              <button className="btn ghost" onClick={() => dispatch({ type: 'prompt/snooze', id: p.id })}>
                Ask me later
              </button>
            )}
          </>
        )}
      </div>
    </article>
  );
}

// ───────────────────────────── Check-ins ─────────────────────────────

export function CheckinButtons({ blockId, compact }: { blockId: string; compact?: boolean }) {
  const { dispatch } = useStore();
  const [partly, setPartly] = useState(false);
  if (partly) {
    return (
      <div className="checkin-btns" role="group" aria-label="How much got done?">
        {[25, 50, 75].map((pct) => (
          <button key={pct} className="pill" onClick={() => dispatch({ type: 'block/answer', blockId, answer: 'partial', fraction: pct / 100 })}>
            {pct} %
          </button>
        ))}
        <button className="pill ghost" onClick={() => setPartly(false)} aria-label="Back">
          <IconX size={12} />
        </button>
      </div>
    );
  }
  return (
    <div className={`checkin-btns ${compact ? 'compact' : ''}`} role="group" aria-label="How did it go?">
      <button className="pill go" onClick={() => dispatch({ type: 'block/answer', blockId, answer: 'done' })}>
        <IconCheck size={13} /> Done
      </button>
      <button className="pill" onClick={() => setPartly(true)}>
        Partly
      </button>
      <button className="pill" onClick={() => dispatch({ type: 'block/answer', blockId, answer: 'skipped' })}>
        Didn’t happen
      </button>
    </div>
  );
}

export function CheckinCard({ p }: { p: CheckinPrompt }) {
  const { state, dispatch } = useStore();
  const blocks = p.blockIds.map((id) => state.events.find((e) => e.id === id)).filter((e): e is CalEvent => Boolean(e));
  if (!blocks.length) return null;
  return (
    <article className="card checkin" aria-label="Check-in">
      <header className="card-head">
        <span className="badge">
          <IconClock size={11} /> Check-in
        </span>
        <span className="card-meta">
          {blocks.length} session{blocks.length === 1 ? '' : 's'}
        </span>
      </header>
      <h3 className="card-title">How did {blocks.length === 1 ? 'your session' : 'these sessions'} go?</h3>
      <p className="card-sub">One tap each. If something didn’t happen, StudyBud finds a new time for it.</p>
      <ul className="checkin-list">
        {blocks.map((b) => (
          <li key={b.id}>
            <div>
              <strong>{b.title}</strong>
              <span>
                {dayWord(b.start, state.now)} {fmtTime(b.start)}–{fmtTime(b.end)}
              </span>
            </div>
            <CheckinButtons blockId={b.id} />
          </li>
        ))}
      </ul>
      <div className="card-actions">
        <button className="btn ghost" onClick={() => dispatch({ type: 'prompt/snooze', id: p.id })}>
          Later
        </button>
      </div>
    </article>
  );
}

// ───────────────────────────── Overlaps between fixed events ─────────────────────────────

export function ConflictCard({ p }: { p: ConflictPrompt }) {
  const { dispatch } = useStore();
  const ui = useUI();
  return (
    <article className="card conflict" aria-label={p.title}>
      <header className="card-head">
        <span className="badge warn">
          <IconAlert size={11} /> Overlap
        </span>
      </header>
      <h3 className="card-title">{p.title}</h3>
      <p className="card-sub">{p.detail}</p>
      <div className="card-actions">
        <button className="btn" onClick={() => ui.setView('week')}>
          Open the week
        </button>
        <button className="btn ghost" onClick={() => dispatch({ type: 'prompt/dismiss', id: p.id })}>
          It’s fine
        </button>
      </div>
    </article>
  );
}

// ───────────────────────────── A deadline that won't fit ─────────────────────────────

const OPTION_TEXT: Record<OverloadOption, { title: string; sub: string; icon: typeof IconRoute }> = {
  stretch: { title: 'Use longer days', sub: 'Start an hour earlier or end an hour later, only until the deadline', icon: IconClock },
  scope: { title: 'Plan only what fits', sub: 'Keep the time that fits and decide what to leave out', icon: IconGauge },
  email: { title: 'Ask for more time', sub: 'StudyBud drafts a polite extension email for you', icon: IconMail },
};

export function OverloadCard({ p }: { p: OverloadPrompt }) {
  const { dispatch } = useStore();
  const ui = useUI();
  return (
    <article className="card overload" aria-label={p.title}>
      <header className="card-head">
        <span className="badge danger">
          <IconFlag size={11} /> Won’t fit
        </span>
        <button className="icon-btn" onClick={() => dispatch({ type: 'prompt/dismiss', id: p.id })} aria-label="Dismiss warning">
          <IconX size={16} />
        </button>
      </header>
      <h3 className="card-title">{p.title}</h3>
      <p className="card-sub">{p.detail} Better to decide now than the night before.</p>
      <div className="options">
        {p.options.map((o) => {
          const t = OPTION_TEXT[o];
          const Icon = t.icon;
          return (
            <button
              key={o}
              className="option"
              onClick={() => {
                dispatch({ type: 'overload/option', id: p.id, option: o });
                if (o === 'email') ui.openAssistant();
              }}
            >
              <Icon size={16} />
              <span>
                <strong>{t.title}</strong>
                <span>{t.sub}</span>
              </span>
            </button>
          );
        })}
      </div>
    </article>
  );
}

// ───────────────────────────── Morning summary ─────────────────────────────

export function BriefingCard({ p }: { p: BriefingPrompt }) {
  const { dispatch } = useStore();
  return (
    <article className="card briefing" aria-label={p.title}>
      <header className="card-head">
        <span className="badge">Morning summary</span>
      </header>
      <h3 className="card-title">{p.title}</h3>
      <ul className="brief-lines">
        {p.lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <div className="card-actions">
        <button className="btn" onClick={() => dispatch({ type: 'prompt/dismiss', id: p.id })}>
          Looks good
        </button>
      </div>
    </article>
  );
}

// ───────────────────────────── Learning your pace ─────────────────────────────

export function paceChoices(estimate: number, tracked: number): number[] {
  const round = (m: number) => Math.max(15, Math.round(m / 15) * 15);
  const xs = [0.75, 1, 1.25, 1.5, 2].map((f) => round(estimate * f));
  if (tracked >= 15) xs.push(round(tracked));
  return [...new Set(xs)].sort((a, b) => a - b);
}

export function PaceCard({ p }: { p: PacePrompt }) {
  const { state, dispatch } = useStore();
  const task = state.tasks.find((t) => t.id === p.taskId);
  if (!task) return null;
  const pace = paceFor(state.learning, task.kind);
  return (
    <article className="card pace" aria-label={`How long did ${task.title} take?`}>
      <header className="card-head">
        <span className="badge ai">
          <IconSparkle size={11} /> Learning your pace
        </span>
      </header>
      <h3 className="card-title">{task.title} is done. How long did it take in total?</h3>
      <p className="card-sub">
        You estimated {fmtHours(task.estimateMin)}
        {p.trackedMin >= 15 ? ` and checked in ${fmtHours(p.trackedMin)} of sessions` : ''}. Your answer makes the next plan for {KIND_PLURAL[task.kind]} more realistic
        {pace.n ? ` (${pace.n} answer${pace.n === 1 ? '' : 's'} so far)` : ''}.
      </p>
      <div className="choice-row">
        {paceChoices(task.estimateMin, p.trackedMin).map((m) => (
          <button key={m} className={`pill ${m === task.estimateMin ? 'mark' : ''}`} onClick={() => dispatch({ type: 'pace/answer', taskId: task.id, minutes: m, promptId: p.id })}>
            {fmtHours(m)}
          </button>
        ))}
        <button className="pill ghost" onClick={() => dispatch({ type: 'pace/answer', taskId: task.id, minutes: null, promptId: p.id })}>
          Skip
        </button>
      </div>
    </article>
  );
}

// ───────────────────────────── Patterns ─────────────────────────────

export function InsightCard({ p }: { p: InsightPrompt }) {
  const { dispatch } = useStore();
  return (
    <article className="card insight" aria-label={p.title}>
      <header className="card-head">
        <span className="badge ai">
          <IconSparkle size={11} /> Pattern noticed
        </span>
      </header>
      <h3 className="card-title">{p.title}</h3>
      <p className="card-sub">{p.detail}</p>
      <div className="card-actions">
        {p.action ? (
          <button className="btn primary" onClick={() => dispatch({ type: 'insight/accept', id: p.id })}>
            {p.actionLabel ?? 'Apply'}
          </button>
        ) : null}
        <button className="btn ghost" onClick={() => dispatch({ type: 'prompt/dismiss', id: p.id })}>
          {p.action ? 'No thanks' : 'Got it'}
        </button>
      </div>
    </article>
  );
}

// ───────────────────────────── Weekly review ─────────────────────────────

export function ReviewCard({ p }: { p: ReviewPrompt }) {
  const { dispatch } = useStore();
  const ui = useUI();
  return (
    <article className="card review" aria-label={p.title}>
      <header className="card-head">
        <span className="badge">Weekly review</span>
      </header>
      <h3 className="card-title">{p.title}</h3>
      <ul className="brief-lines">
        {p.lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      <p className="card-sub">How did the week feel?</p>
      <div className="choice-row">
        {(['rough', 'okay', 'good'] as const).map((m) => (
          <button key={m} className="pill" onClick={() => dispatch({ type: 'review/answer', id: p.id, mood: m })}>
            {m === 'rough' ? 'Rough' : m === 'okay' ? 'Okay' : 'Good'}
          </button>
        ))}
        <button className="pill ghost" onClick={() => ui.setView('insights')}>
          See insights
        </button>
      </div>
    </article>
  );
}

// ───────────────────────────── Dispatcher and quiet hints ─────────────────────────────

function promptTitle(p: Prompt): string {
  switch (p.kind) {
    case 'checkin':
      return 'How did your sessions go?';
    case 'pace':
      return 'How long did your last task take?';
    default:
      return p.title;
  }
}

export function PromptCard({ p }: { p: Prompt }) {
  const [open, setOpen] = useState(false);
  if (p.channel === 'hint' && !open) {
    return (
      <button className="hint" onClick={() => setOpen(true)}>
        <IconSparkle size={12} />
        <span>{promptTitle(p)}</span>
        <span className="hint-open">Show</span>
      </button>
    );
  }
  switch (p.kind) {
    case 'proposal':
      return <ProposalCard p={p} />;
    case 'checkin':
      return <CheckinCard p={p} />;
    case 'conflict':
      return <ConflictCard p={p} />;
    case 'overload':
      return <OverloadCard p={p} />;
    case 'briefing':
      return <BriefingCard p={p} />;
    case 'pace':
      return <PaceCard p={p} />;
    case 'insight':
      return <InsightCard p={p} />;
    case 'review':
      return <ReviewCard p={p} />;
  }
}

const ORDER: Record<Prompt['kind'], number> = { proposal: 1, overload: 2, checkin: 3, conflict: 4, briefing: 0, pace: 5, insight: 6, review: 7 };

export function visiblePrompts(prompts: Prompt[]): Prompt[] {
  return prompts
    .filter((p) => p.status === 'shown')
    .sort((a, b) => (a.urgency === 'high' ? -1 : 0) - (b.urgency === 'high' ? -1 : 0) || ORDER[a.kind] - ORDER[b.kind] || b.createdAt - a.createdAt);
}

export function AssistantCards({ exclude }: { exclude?: Set<string> }) {
  const { state } = useStore();
  const list = visiblePrompts(state.prompts).filter((p) => !exclude?.has(p.id));
  if (!list.length) return null;
  return (
    <div className="cards">
      {list.map((p) => (
        <PromptCard key={p.id} p={p} />
      ))}
    </div>
  );
}
