// Today as a route: stops (classes, sessions), free stretches you can use, and where you are now.

import { Fragment } from 'react';
import { nowInfo } from '../engine/nextAction';
import { freeSlots, isBusy } from '../engine/scheduler';
import { addDays, atMinutes, durMin, fmtHours, fmtTime, sameDay, startOfDay, WEEKDAYS } from '../engine/time';
import { useStore } from '../store/context';
import type { CalEvent, Prompt } from '../types';
import { CheckinButtons } from './Cards';
import { IconCheck, IconLock, IconPlay, IconRepeat, IconSparkle, IconTarget } from './Icons';
import { useUI } from './ui';

const KIND_LABEL: Record<CalEvent['kind'], string> = { class: 'Class', meeting: 'Meeting', personal: 'Personal', exam: 'Exam', study: 'Study', other: 'Event' };

function studyMeta(e: CalEvent, all: CalEvent[]): string {
  const len = fmtHours(durMin(e.start, e.end));
  if (e.status === 'done') return `Done, ${len}`;
  if (e.status === 'skipped') {
    const to = e.rescheduledTo ? all.find((x) => x.id === e.rescheduledTo) : undefined;
    return to ? `Didn’t happen, moved to ${WEEKDAYS[new Date(to.start).getDay()]} ${fmtTime(to.start)}` : 'Didn’t happen';
  }
  if (e.status === 'partial') return `Partly done (${Math.round((e.doneFraction ?? 0) * 100)} %)`;
  return `${len}${e.source === 'ai' ? ', planned by StudyBud' : ''}`;
}

interface Preview {
  id: string;
  title: string;
  start: number;
  end: number;
}

/** Sessions a waiting suggestion would add on this day (drawn dashed). */
export function previewsFor(prompts: Prompt[], day: number): Preview[] {
  const out: Preview[] = [];
  for (const p of prompts) {
    if (p.kind !== 'proposal' || p.status !== 'shown') continue;
    for (const c of p.changes) {
      if (c.after && c.taskId && (c.type === 'add' || c.type === 'move') && sameDay(c.after.start, day)) out.push({ id: `${p.id}:${c.id}`, title: c.title, start: c.after.start, end: c.after.end });
    }
  }
  return out;
}

type Row =
  | { kind: 'event'; at: number; e: CalEvent }
  | { kind: 'preview'; at: number; p: Preview }
  | { kind: 'free'; at: number; end: number }
  | { kind: 'break'; at: number; end: number; label: string }
  | { kind: 'now'; at: number };

export function RouteTimeline({ day }: { day: number }) {
  const { state, dispatch } = useStore();
  const ui = useUI();
  const now = state.now;
  const isToday = sameDay(day, now);
  const dayEnd = addDays(startOfDay(day), 1);
  const events = state.events.filter((e) => e.start < dayEnd && e.end > startOfDay(day) && (isBusy(e) || e.kind === 'study')).sort((a, b) => a.start - b.start);
  const rows: Row[] = events.map((e) => ({ kind: 'event' as const, at: e.start, e }));
  const previews = previewsFor(state.prompts, day);
  for (const p of previews) rows.push({ kind: 'preview', at: p.start, p });
  const from = Math.max(now, atMinutes(day, state.settings.dayStartMin));
  for (const s of freeSlots(state.events, from, atMinutes(day, state.settings.dayEndMin), state.settings, undefined, previews)) {
    if (durMin(s.start, s.end) >= 45) rows.push({ kind: 'free', at: s.start, end: s.end });
  }
  // Meals and kept-free times, so it's clear why nothing is planned there.
  const weekday = new Date(day).getDay();
  const breaks = [
    ...state.settings.protectedTimes,
    ...state.settings.blockedTimes.filter((b) => b.days.includes(weekday)),
  ].map((b) => ({ label: b.label, start: atMinutes(day, b.startMin), end: atMinutes(day, b.endMin) }));
  for (const b of breaks) {
    if (b.end > (isToday ? now : 0) && !events.some((e) => e.start < b.end && e.end > b.start)) rows.push({ kind: 'break', at: b.start, end: b.end, label: b.label });
  }
  rows.sort((a, b) => a.at - b.at || (a.kind === 'free' ? 1 : 0) - (b.kind === 'free' ? 1 : 0));
  // "You are here": inside a running class or session the stop itself is highlighted; otherwise a line
  // goes before the first thing that hasn't started yet.
  if (isToday && !events.some((e) => e.start <= now && now < e.end) && !breaks.some((b) => b.start <= now && now < b.end)) {
    const idx = rows.findIndex((r) => r.at >= now);
    rows.splice(idx === -1 ? rows.length : idx, 0, { kind: 'now', at: now });
  }
  if (!events.length && !rows.some((r) => r.kind === 'free' || r.kind === 'preview')) {
    return <p className="quiet-line">Nothing planned{isToday ? ' for the rest of today' : ''}.</p>;
  }

  return (
    <ol className="route" aria-label={`Schedule for ${isToday ? 'today' : WEEKDAYS[new Date(day).getDay()]}`}>
      {rows.map((r, i) => {
        if (r.kind === 'now') {
          return (
            <li key="now" className="route-now" aria-label={`Now, ${fmtTime(now)}`}>
              <span className="route-now-time">{fmtTime(now)}</span>
              <span className="route-now-dot" />
              <span className="route-now-line" />
            </li>
          );
        }
        if (r.kind === 'break') {
          return (
            <li key={`break-${r.at}`} className={`stop break ${isToday && r.at <= now && now < r.end ? 'live' : ''}`}>
              <span className="stop-time">{fmtTime(r.at)}</span>
              <span className="stop-rail" />
              <div className="stop-body">
                <span className="break-label">
                  {r.label}, until {fmtTime(r.end)}
                </span>
              </div>
            </li>
          );
        }
        if (r.kind === 'free') {
          const len = durMin(r.at, r.end);
          return (
            <li key={`free-${r.at}`} className="stop free">
              <span className="stop-time">{fmtTime(r.at)}</span>
              <span className="stop-rail" />
              <div className="stop-body">
                <span className="free-label">{fmtHours(len)} free until {fmtTime(r.end)}</span>
                <button className="link-btn" onClick={() => dispatch({ type: 'window/plan', start: r.at, end: r.end })}>
                  Use this time
                </button>
              </div>
            </li>
          );
        }
        if (r.kind === 'preview') {
          return (
            <li key={`p-${r.p.id}-${i}`} className="stop preview">
              <span className="stop-time">{fmtTime(r.p.start)}</span>
              <span className="stop-rail" />
              <div className="stop-body">
                <span className="stop-title">{r.p.title}</span>
                <span className="stop-meta">
                  <IconSparkle size={11} /> Suggested, waiting for your OK
                </span>
              </div>
            </li>
          );
        }
        const e = r.e;
        const past = e.end <= now;
        const live = e.start <= now && now < e.end;
        const unconfirmed = e.kind === 'study' && e.status === 'planned' && past;
        const canFocus = e.kind === 'study' && e.status === 'planned' && !past && e.start - now < 2 * 3_600_000 && !state.focus;
        return (
          <Fragment key={e.id}>
            <li className={`stop k-${e.kind} ${e.status ? `s-${e.status}` : ''} ${past ? 'past' : ''} ${live ? 'live' : ''}`}>
              <span className="stop-time">
                {fmtTime(e.start)}
                <small>{fmtTime(e.end)}</small>
              </span>
              <span className="stop-rail" />
              <div className="stop-body">
                <button className="stop-main" onClick={() => ui.open({ type: 'event', event: e })}>
                  <span className="stop-title">
                    {e.status === 'done' ? <IconCheck size={14} /> : null}
                    {e.title}
                    {live ? <span className="live-tag">Now</span> : null}
                  </span>
                  <span className="stop-meta">
                    {e.seriesId ? <IconRepeat size={11} /> : null}
                    {e.protected ? <IconLock size={11} /> : null}
                    {e.kind === 'study' ? studyMeta(e, state.events) : [KIND_LABEL[e.kind], e.location].filter(Boolean).join(', ')}
                  </span>
                </button>
                {unconfirmed ? <CheckinButtons blockId={e.id} compact /> : null}
                {canFocus ? (
                  <button className="pill go" onClick={() => dispatch({ type: 'focus/start', title: e.title, minutes: Math.max(5, durMin(Math.max(now, e.start), e.end)), blockId: e.id, taskId: e.taskId })}>
                    <IconTarget size={13} /> Start focus
                  </button>
                ) : null}
                {e.kind === 'study' && e.status === 'planned' && !past ? (
                  <button className="pill" onClick={() => dispatch({ type: 'block/answer', blockId: e.id, answer: 'skipped' })}>
                    Skip
                  </button>
                ) : null}
              </div>
            </li>
          </Fragment>
        );
      })}
    </ol>
  );
}

/** The whole day as one line, with "you are here". */
export function DayStrip({ day }: { day: number }) {
  const { state } = useStore();
  const from = Math.min(state.settings.dayStartMin, 8 * 60) - 30;
  const to = Math.max(state.settings.dayEndMin, 22 * 60) + 30;
  const start = atMinutes(day, from);
  const end = atMinutes(day, to);
  const pct = (t: number) => `${Math.max(0, Math.min(100, ((t - start) / (end - start)) * 100))}%`;
  const events = state.events.filter((e) => e.end > start && e.start < end && (isBusy(e) || e.status === 'done' || e.status === 'partial'));
  const ticks: number[] = [];
  for (let h = Math.ceil(from / 60); h * 60 <= to; h += 3) ticks.push(h);
  const nowIn = state.now > start && state.now < end && sameDay(state.now, day);
  return (
    <div className="daystrip" aria-hidden="true">
      <div className="daystrip-track">
        {events.map((e) => (
          <span key={e.id} className={`strip-seg k-${e.kind} ${e.status ? `s-${e.status}` : ''}`} style={{ left: pct(e.start), width: `calc(${pct(e.end)} - ${pct(e.start)})` }} />
        ))}
        {nowIn ? <span className="here" style={{ left: pct(state.now) }} /> : null}
      </div>
      <div className="daystrip-ticks">
        {ticks.map((h) => (
          <span key={h} style={{ left: pct(atMinutes(day, h * 60)) }}>
            {String(h).padStart(2, '0')}
          </span>
        ))}
      </div>
    </div>
  );
}

export function NowCard() {
  const { state, dispatch } = useStore();
  const ui = useUI();
  const n = nowInfo(state, state.now);
  const today = startOfDay(state.now);
  return (
    <section className={`now now-${n.mode}`} aria-label="Right now">
      <div className="now-top">
        <span className="now-clock">{fmtTime(state.now)}</span>
        <span className="now-mode">
          {n.mode === 'event' ? 'In progress' : n.mode === 'break' ? 'Break' : n.mode === 'study' ? 'Study session now' : n.mode === 'free' ? 'Free right now' : n.mode === 'quiet' ? 'Night' : n.mode === 'focus' ? 'Focusing' : 'Up next'}
        </span>
      </div>
      <h2 className="now-title">{n.title}</h2>
      <p className="now-detail">{n.detail}</p>
      <div className="now-actions">
        {n.mode === 'study' && n.event ? (
          <>
            <button className="btn primary" onClick={() => dispatch({ type: 'focus/start', title: n.event!.title, minutes: Math.max(5, durMin(state.now, n.event!.end)), blockId: n.event!.id, taskId: n.event!.taskId })}>
              <IconPlay size={14} /> Start focus
            </button>
            <button className="btn ghost" onClick={() => dispatch({ type: 'block/answer', blockId: n.event!.id, answer: 'skipped' })}>
              Can’t do it now
            </button>
          </>
        ) : null}
        {n.mode === 'free' && n.task && n.minutes ? (
          <>
            <button className="btn primary" onClick={() => dispatch({ type: 'focus/now', taskId: n.task!.id, minutes: n.minutes!, pullId: n.pull?.id })}>
              <IconPlay size={14} /> Start timer, {fmtHours(n.minutes)}
            </button>
            <button className="btn ghost" onClick={() => ui.openAssistant()}>
              Something else
            </button>
          </>
        ) : null}
      </div>
      <DayStrip day={today} />
    </section>
  );
}
