// "How should StudyBud speak up?": the same controls in the first-run setup and in Settings,
// plus a notifications switch that always says what happened.

import { useState } from 'react';
import { DAILY_CAP } from '../engine/state';
import { STUDY_LINK } from '../study';
import type { Delivery, Proactivity, Settings } from '../types';
import { IconBell, IconCheck } from './Icons';
import { Field, Segmented } from './ui';

const REMINDER_OPTIONS = [
  { value: '0', label: 'Off', hint: 'No reminders before study sessions.' },
  { value: '5', label: '5 min before', hint: 'A heads-up 5 minutes before each planned study session.' },
  { value: '10', label: '10 min before', hint: 'A heads-up 10 minutes before each planned study session.' },
  { value: '15', label: '15 min before', hint: 'A heads-up 15 minutes before each planned study session.' },
];

const HOW_OFTEN: Record<Proactivity, { label: string; hint: string }> = {
  quiet: { label: 'Rarely', hint: `At most ${DAILY_CAP.quiet} suggestion a day: only what really matters, like a deadline at risk.` },
  balanced: { label: 'Balanced', hint: `Up to ${DAILY_CAP.balanced} suggestions a day, for missed sessions, new deadlines and overlaps.` },
  active: { label: 'Often', hint: `Up to ${DAILY_CAP.active} a day, small tips included (free time you could use, patterns it noticed).` },
};

const WHEN: Record<Delivery, { label: string; hint: string }> = {
  breaks: { label: 'At natural breaks', hint: 'Right after a class or a focus session ends. Never during class, focus time or at night.' },
  digest: { label: 'Morning and evening', hint: 'Saved up and shown together twice a day, after you get up and in the evening.' },
};

export function SpeakUpFields({ s, set }: { s: Settings; set: (patch: Partial<Settings>) => void }) {
  return (
    <>
      <Field label="Reminders before study sessions">
        <Segmented label="Reminders before study sessions" value={String(s.sessionReminderMin)} options={REMINDER_OPTIONS} onChange={(v) => set({ sessionReminderMin: Number(v) })} />
      </Field>
      <p className="field-hint explain">
        {s.sessionReminderMin
          ? `Like “In ${s.sessionReminderMin} min: Stats PS3, part 2 (1 h)”. Reminders come on time, so they don’t wait for a break, but they stay quiet at night and while your focus timer runs.`
          : 'No reminders. You can still see what’s next on the Today page.'}
      </p>

      {/* Both study versions hide these, so the settings don't reveal which version it is. */}
      {STUDY_LINK ? null : (
        <>
      <Field label="Suggestions to fix your plan">
        <Segmented<Proactivity>
          label="How many suggestions a day"
          value={s.proactivity}
          options={(Object.keys(HOW_OFTEN) as Proactivity[]).map((k) => ({ value: k, label: HOW_OFTEN[k].label, hint: HOW_OFTEN[k].hint }))}
          onChange={(proactivity) => set({ proactivity })}
        />
      </Field>
      <p className="field-hint explain">
        {HOW_OFTEN[s.proactivity].hint} Changes come bundled into one suggestion, and a deadline less than a day away always gets through.
      </p>

      <Field label="When suggestions arrive">
        <Segmented<Delivery>
          label="When suggestions arrive"
          value={s.delivery}
          options={(Object.keys(WHEN) as Delivery[]).map((k) => ({ value: k, label: WHEN[k].label, hint: WHEN[k].hint }))}
          onChange={(delivery) => set({ delivery })}
        />
      </Field>
      <p className="field-hint explain">{WHEN[s.delivery].hint}</p>
        </>
      )}
    </>
  );
}

// ───────────────────────────── Notifications ─────────────────────────────

type Permission = 'unsupported' | 'insecure' | NotificationPermission;

function permission(): Permission {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  if (!window.isSecureContext) return 'insecure';
  return Notification.permission;
}

const BLOCKED = 'Notifications are blocked for this site. Click the icon left of the address bar, set Notifications to Allow, then press the button again.';

async function sendTest(): Promise<void> {
  const body = 'Notifications work. Reminders and urgent warnings will look like this.';
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (reg) await reg.showNotification('StudyBud', { body, icon: '/icon-192.png', tag: 'studybud-test' });
    else new Notification('StudyBud', { body, icon: '/icon-192.png', tag: 'studybud-test' });
  } catch {
    new Notification('StudyBud', { body });
  }
}

export function NotificationControl({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [perm, setPerm] = useState<Permission>(permission);
  const [msg, setMsg] = useState('');
  const enabled = on && perm === 'granted';

  const turnOn = async () => {
    const p = permission();
    setPerm(p);
    if (p === 'unsupported') return setMsg('This browser can’t show notifications. Open StudyBud in Chrome or Edge.');
    if (p === 'insecure') return setMsg('Notifications only work at http://localhost or on https. Open StudyBud at http://localhost:5173 on this computer.');
    if (p === 'denied') return setMsg(BLOCKED);
    const res = p === 'granted' ? 'granted' : await Notification.requestPermission();
    setPerm(res);
    if (res === 'granted') {
      onChange(true);
      await sendTest();
      setMsg('Notifications are on, and a test one was just sent. If it didn’t appear, your computer may be blocking notifications from the browser (on Windows: Settings, System, Notifications).');
    } else if (res === 'denied') setMsg(BLOCKED);
    else setMsg('The browser didn’t ask, or the question was closed. Click the bell or lock icon in the address bar, allow notifications, then press the button again.');
  };

  return (
    <div className="notify">
      {enabled ? (
        <div className="notify-row">
          <span className="notify-on">
            <IconCheck size={14} /> Notifications are on
          </span>
          <button type="button" className="btn small ghost" onClick={() => void sendTest().then(() => setMsg('Test notification sent.'))}>
            Send a test
          </button>
          <button
            type="button"
            className="btn small ghost"
            onClick={() => {
              onChange(false);
              setMsg('Notifications are off. Reminders still show inside the app.');
            }}
          >
            Turn off
          </button>
        </div>
      ) : (
        <div className="notify-row">
          <button type="button" className="btn" onClick={() => void turnOn()}>
            <IconBell size={15} /> Turn on notifications
          </button>
          <span className="field-hint">For reminders, urgent warnings and when your focus timer ends, while StudyBud is open in a tab or as an app.</span>
        </div>
      )}
      {msg ? (
        <p className="notify-msg" role="status">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
