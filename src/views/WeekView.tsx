import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { dayLoads, forecastTasks, summarize } from '../engine/forecast';
import { isRestDay } from '../engine/nextAction';
import { isBusy } from '../engine/scheduler';
import { addDays, atMinutes, durMin, fmtHours, fmtTime, MIN, minutesOfDay, sameDay, startOfWeek, WEEKDAYS } from '../engine/time';
import { useMedia, useStore } from '../store/context';
import type { CalEvent } from '../types';
import { IconChevronLeft, IconChevronRight, IconPlus, IconSparkle } from '../components/Icons';
import { previewsFor } from '../components/Timeline';
import { useUI } from '../components/ui';

const HOUR_PX = 46;
const SNAP_MIN = 15;

interface DragState {
  id: string;
  mode: 'move' | 'resize';
  pointerId: number;
  x: number;
  y: number;
  dayIndex: number;
  start: number;
  end: number;
  colW: number;
  /** Touch has to be held a moment first, so a swipe still scrolls. */
  armed: boolean;
  moved: boolean;
  timer?: number;
}

/** What can be dragged: anything you own except days off, finished sessions and things already over. */
function movable(e: CalEvent, now: number): boolean {
  if (isRestDay(e)) return false;
  if (e.kind === 'study') return e.status !== 'done' && !e.rescheduledTo;
  return e.end > now;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dateLabel(t: number): string {
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** Keep "3 h 45" together when the text wraps. */
const nb = (text: string) => text.replace(/ /g, '\u00a0');

/** Side-by-side lanes for overlapping events in one day. */
function lanes(events: CalEvent[]): Map<string, { lane: number; of: number }> {
  const out = new Map<string, { lane: number; of: number }>();
  const sorted = [...events].sort((a, b) => a.start - b.start || b.end - a.end);
  let group: CalEvent[] = [];
  let groupEnd = 0;
  const flush = () => {
    const ends: number[] = [];
    const assigned: [CalEvent, number][] = [];
    for (const e of group) {
      let lane = ends.findIndex((end) => end <= e.start);
      if (lane === -1) {
        lane = ends.length;
        ends.push(e.end);
      } else ends[lane] = e.end;
      assigned.push([e, lane]);
    }
    for (const [e, lane] of assigned) out.set(e.id, { lane, of: ends.length });
    group = [];
  };
  for (const e of sorted) {
    if (group.length && e.start >= groupEnd) flush();
    group.push(e);
    groupEnd = Math.max(groupEnd, e.end);
  }
  flush();
  return out;
}

export function WeekView() {
  const { state, dispatch } = useStore();
  const ui = useUI();
  const mobile = useMedia('(max-width: 760px)');
  const [offset, setOffset] = useState(0);
  const now = state.now;
  const weekStart = addDays(startOfWeek(now), offset * 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const weekEnd = addDays(weekStart, 7);
  const loads = useMemo(() => dayLoads(state, weekStart, now), [state, weekStart, now]);
  const forecast = useMemo(() => forecastTasks(state, now), [state, now]);
  const sum = summarize(forecast);
  const events = state.events.filter((e) => e.end > weekStart && e.start < weekEnd && (isBusy(e) || e.kind === 'study'));
  const due = state.tasks.filter((t) => !t.completedAt && t.due >= weekStart && t.due < weekEnd);

  const startH = Math.max(6, Math.min(Math.floor(state.settings.dayStartMin / 60), ...events.map((e) => Math.floor(minutesOfDay(e.start) / 60))));
  const endH = Math.min(24, Math.max(Math.ceil(state.settings.dayEndMin / 60) + 1, ...events.map((e) => Math.ceil((minutesOfDay(e.end) || 1440) / 60))));
  const hours = Array.from({ length: endH - startH }, (_, i) => startH + i);
  const maxLoad = Math.max(240, ...loads.map((l) => l.studyMin + l.freeMin));
  const y = (t: number) => ((minutesOfDay(t) - startH * 60) / 60) * HOUR_PX;

  // ── Drag and drop: move to another time or day, or drag the bottom edge to resize ──
  const [preview, setPreview] = useState<{ id: string; start: number; end: number } | null>(null);
  const drag = useRef<DragState | null>(null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const justDragged = useRef(false);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointerId) return;
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (!d.armed) {
        if (Math.abs(dx) + Math.abs(dy) > 8) {
          window.clearTimeout(d.timer);
          drag.current = null;
        }
        return;
      }
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      e.preventDefault();
      const shift = Math.round(((dy / HOUR_PX) * 60) / SNAP_MIN) * SNAP_MIN;
      if (d.mode === 'resize') {
        setPreview({ id: d.id, start: d.start, end: Math.max(d.start + SNAP_MIN * MIN, d.end + shift * MIN) });
        return;
      }
      const days = Math.max(-d.dayIndex, Math.min(6 - d.dayIndex, Math.round(dx / d.colW)));
      const start = addDays(d.start, days) + shift * MIN;
      setPreview({ id: d.id, start, end: start + (d.end - d.start) });
    };
    const up = (e: PointerEvent) => {
      const d = drag.current;
      if (!d || e.pointerId !== d.pointerId) return;
      window.clearTimeout(d.timer);
      drag.current = null;
      const p = previewRef.current;
      if (d.moved) {
        // The click that follows a drop must not open an editor.
        justDragged.current = true;
        window.setTimeout(() => (justDragged.current = false), 350);
      }
      if (d.moved && p && (p.start !== d.start || p.end !== d.end)) dispatch({ type: 'event/move', id: d.id, start: p.start, end: p.end });
      document.body.classList.remove('dragging-event');
      setPreview(null);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [dispatch]);

  const startDrag = (e: ReactPointerEvent, ev: CalEvent, dayIndex: number, mode: 'move' | 'resize') => {
    if (e.button !== 0 || !movable(ev, now)) return;
    e.stopPropagation();
    const col = body.current?.querySelector('.grid-col');
    const touch = e.pointerType === 'touch';
    const d: DragState = { id: ev.id, mode, pointerId: e.pointerId, x: e.clientX, y: e.clientY, dayIndex, start: ev.start, end: ev.end, colW: col?.getBoundingClientRect().width ?? 120, armed: !touch, moved: false };
    if (touch)
      d.timer = window.setTimeout(() => {
        d.armed = true;
        navigator.vibrate?.(10);
        setPreview({ id: ev.id, start: ev.start, end: ev.end });
      }, 280);
    else document.body.classList.add('dragging-event');
    drag.current = d;
  };
  const shown = preview ? events.map((e) => (e.id === preview.id ? { ...e, start: preview.start, end: preview.end } : e)) : events;

  return (
    <div className="view week">
      <header className="page-head row">
        <div>
          <h1>
            Week of {dateLabel(weekStart)}
            {offset === 0 ? '' : offset === 1 ? ' (next week)' : offset === -1 ? ' (last week)' : ''}
          </h1>
          <p className="lead">
            {sum.unplannedMin >= 15 ? `${fmtHours(sum.unplannedMin)} of work still needs a time.` : 'All open work has time planned.'}
            {sum.overloaded ? ` ${sum.overloaded} deadline${sum.overloaded === 1 ? '' : 's'} won’t fit as things stand.` : ''}
          </p>
        </div>
        <div className="head-actions">
          <div className="pager">
            <button className="icon-btn" onClick={() => setOffset(offset - 1)} aria-label="Previous week">
              <IconChevronLeft />
            </button>
            <button className="btn small ghost" onClick={() => setOffset(0)} disabled={offset === 0}>
              This week
            </button>
            <button className="icon-btn" onClick={() => setOffset(offset + 1)} aria-label="Next week">
              <IconChevronRight />
            </button>
          </div>
          {sum.unplannedMin >= 15 ? (
            <button className="btn primary small" onClick={() => dispatch({ type: 'week/plan' })}>
              <IconSparkle size={13} /> Plan unplanned work
            </button>
          ) : null}
          <button className="btn small" onClick={() => ui.open({ type: 'event' })}>
            <IconPlus size={14} /> Event
          </button>
        </div>
      </header>

      <div className="loads" role="list" aria-label="Study load per day">
        {loads.map((l) => (
          <div key={l.day} role="listitem" className={`load ${sameDay(l.day, now) ? 'today' : ''}`}>
            <span className="load-day">
              {WEEKDAYS[new Date(l.day).getDay()]} <span className="muted">{new Date(l.day).getDate()}</span>
            </span>
            <span className="load-bar" aria-hidden="true">
              <span className="load-study" style={{ width: `${(l.studyMin / maxLoad) * 100}%` }} />
              <span className="load-free" style={{ width: `${(l.freeMin / maxLoad) * 100}%` }} />
            </span>
            <span className="load-text">
              {l.studyMin ? `${nb(fmtHours(l.studyMin))} study` : 'No study'}
              {l.freeMin >= 30 ? `, ${nb(fmtHours(l.freeMin))} free` : ''}
            </span>
            {l.dueCount ? <span className="load-due">{l.dueCount} due</span> : null}
          </div>
        ))}
      </div>

      {mobile ? (
        <div className="agenda">
          {days.map((d) => {
            const list = events.filter((e) => sameDay(e.start, d)).sort((a, b) => a.start - b.start);
            const dueToday = due.filter((t) => sameDay(t.due, d));
            if (!list.length && !dueToday.length) return null;
            return (
              <section key={d} className={`agenda-day ${sameDay(d, now) ? 'today' : ''}`}>
                <h2>
                  {WEEKDAYS[new Date(d).getDay()]} {dateLabel(d)}
                </h2>
                <ul>
                  {dueToday.map((t) => (
                    <li key={t.id} className="agenda-due">
                      Due {fmtTime(t.due)}: {t.title}
                    </li>
                  ))}
                  {list.map((e) => (
                    <li key={e.id}>
                      <button className={`agenda-item k-${e.kind} ${e.status ? `s-${e.status}` : ''}`} onClick={() => ui.open({ type: 'event', event: e })}>
                        <span className="agenda-time">
                          {fmtTime(e.start)}–{fmtTime(e.end)}
                        </span>
                        <span>{e.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="grid" style={{ ['--hours' as string]: hours.length }}>
          <div className="grid-head">
            <span />
            {days.map((d) => (
              <span key={d} className={sameDay(d, now) ? 'today' : ''}>
                {WEEKDAYS[new Date(d).getDay()]} <strong>{new Date(d).getDate()}</strong>
              </span>
            ))}
          </div>
          <div className="grid-body" style={{ height: hours.length * HOUR_PX }} ref={body}>
            <div className="grid-hours">
              {hours.map((h) => (
                <span key={h} style={{ top: (h - startH) * HOUR_PX }}>
                  {String(h).padStart(2, '0')}:00
                </span>
              ))}
            </div>
            {days.map((d, dayIndex) => {
              const dayEvents = shown.filter((e) => sameDay(e.start, d));
              // A day off is drawn behind everything else instead of taking a lane.
              const rest = dayEvents.filter(isRestDay);
              const list = dayEvents.filter((e) => !isRestDay(e));
              const lane = lanes(list);
              const previews = previewsFor(state.prompts, d);
              return (
                <div
                  key={d}
                  className={`grid-col ${sameDay(d, now) ? 'today' : ''}`}
                  onClick={(ev) => {
                    if (ev.target !== ev.currentTarget || justDragged.current) return;
                    const rect = ev.currentTarget.getBoundingClientRect();
                    const min = startH * 60 + Math.floor(((ev.clientY - rect.top) / HOUR_PX) * 2) * 30;
                    ui.open({ type: 'event', start: atMinutes(d, min) });
                  }}
                >
                  {hours.map((h) => (
                    <span key={h} className="grid-line" style={{ top: (h - startH) * HOUR_PX }} />
                  ))}
                  {rest.map((e) => (
                    <button
                      key={e.id}
                      className="gev-rest"
                      style={{ top: Math.max(0, y(e.start)), height: Math.max(20, (durMin(e.start, e.end) / 60) * HOUR_PX) }}
                      onClick={() => ui.open({ type: 'event', event: e })}
                    >
                      {e.title}
                    </button>
                  ))}
                  {list.map((e) => {
                    const dragging = preview?.id === e.id;
                    const l = dragging ? { lane: 0, of: 1 } : (lane.get(e.id) ?? { lane: 0, of: 1 });
                    const top = Math.max(0, y(e.start));
                    const height = Math.max(20, (durMin(e.start, e.end) / 60) * HOUR_PX - 2);
                    const canMove = movable(e, now);
                    return (
                      <button
                        key={e.id}
                        className={`gev k-${e.kind} ${e.status ? `s-${e.status}` : ''} ${e.end <= now && !dragging ? 'past' : ''} ${canMove ? 'movable' : ''} ${dragging ? 'dragging' : ''}`}
                        style={{ top, height, left: `calc(${(l.lane / l.of) * 100}% + 2px)`, width: `calc(${100 / l.of}% - 4px)` }}
                        onPointerDown={(pe) => startDrag(pe, events.find((x) => x.id === e.id) ?? e, dayIndex, 'move')}
                        onClick={() => {
                          if (justDragged.current) {
                            justDragged.current = false;
                            return;
                          }
                          ui.open({ type: 'event', event: e });
                        }}
                        title={canMove ? `${e.title}, ${fmtTime(e.start)}–${fmtTime(e.end)}. Drag to move, or drag the bottom edge to resize.` : `${e.title}, ${fmtTime(e.start)}–${fmtTime(e.end)}`}
                      >
                        <span className="gev-title">{e.title}</span>
                        {height > 34 || dragging ? (
                          <span className="gev-time">
                            {dragging ? `${WEEKDAYS[new Date(e.start).getDay()]} ` : ''}
                            {fmtTime(e.start)}–{fmtTime(e.end)}
                          </span>
                        ) : null}
                        {canMove ? <span className="gev-resize" aria-hidden="true" onPointerDown={(pe) => startDrag(pe, events.find((x) => x.id === e.id) ?? e, dayIndex, 'resize')} /> : null}
                      </button>
                    );
                  })}
                  {previews.map((p) => (
                    <span key={p.id} className="gev preview" style={{ top: y(p.start), height: Math.max(20, (durMin(p.start, p.end) / 60) * HOUR_PX - 2) }}>
                      <span className="gev-title">{p.title}</span>
                    </span>
                  ))}
                  {due
                    .filter((t) => sameDay(t.due, d))
                    .map((t) => (
                      <span key={t.id} className="due-flag" style={{ top: Math.min(y(t.due), hours.length * HOUR_PX - 22) }}>
                        Due: {t.title}
                      </span>
                    ))}
                  {sameDay(d, now) && minutesOfDay(now) >= startH * 60 && minutesOfDay(now) < endH * 60 ? <span className="grid-now" style={{ top: y(now) }} /> : null}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <p className="grid-hint">
        Drag a session or event to another time or day, or drag its bottom edge to make it longer or shorter. Click an empty spot to add an event. StudyBud itself only ever moves study sessions, and only after you accept.
      </p>
    </div>
  );
}

