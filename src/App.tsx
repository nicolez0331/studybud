import { useCallback, useMemo, useState } from 'react';
import { AssistantPanel } from './components/Assistant';
import { visiblePrompts } from './components/Cards';
import { CompleteDialog, EventEditor, TaskEditor } from './components/Editors';
import { IconChart, IconChat, IconGear, IconTasks, IconToday, IconWeek, Logo } from './components/Icons';
import { Onboarding } from './components/Onboarding';
import { FocusOverlay, Toasts } from './components/Overlays';
import { UIContext, type Editor, type UI, type View } from './components/ui';
import { forecastTasks } from './engine/forecast';
import { useMedia, useStore } from './store/context';
import { InsightsView } from './views/InsightsView';
import { SettingsView } from './views/SettingsView';
import { TasksView } from './views/TasksView';
import { TodayView } from './views/TodayView';
import { WeekView } from './views/WeekView';

const NAV: { view: View; label: string; Icon: typeof IconToday }[] = [
  { view: 'today', label: 'Today', Icon: IconToday },
  { view: 'week', label: 'Week', Icon: IconWeek },
  { view: 'tasks', label: 'Tasks', Icon: IconTasks },
  { view: 'insights', label: 'Insights', Icon: IconChart },
  { view: 'settings', label: 'Settings', Icon: IconGear },
];

export function App() {
  const { state } = useStore();
  const [view, setView] = useState<View>('today');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [sheet, setSheet] = useState<{ prefill?: string } | null>(null);
  const [prefill, setPrefill] = useState<string | undefined>();
  const wide = !useMedia('(max-width: 1180px)');

  const openAssistant = useCallback(
    (text?: string) => {
      if (wide) {
        if (text !== undefined) setPrefill(text);
        document.querySelector<HTMLTextAreaElement>('.assistant .ask textarea')?.focus();
      } else setSheet({ prefill: text });
    },
    [wide],
  );
  const ui: UI = useMemo(() => ({ view, setView, open: setEditor, openAssistant }), [view, openAssistant]);

  const cardCount = visiblePrompts(state.prompts).length;
  const atRisk = useMemo(() => [...forecastTasks(state, state.now).values()].filter((f) => f.health === 'overloaded' || f.health === 'tight').length, [state]);

  if (!state.settings.onboarded) return <Onboarding />;

  const badge = (v: View) => (v === 'today' && !wide && cardCount ? cardCount : v === 'tasks' && atRisk ? atRisk : 0);

  return (
    <UIContext.Provider value={ui}>
      <div className="app">
        <nav className="sidebar" aria-label="Main">
          <div className="brand">
            <Logo size={30} />
            <span>StudyBud</span>
          </div>
          {NAV.map(({ view: v, label, Icon }) => (
            <button key={v} className={`nav ${view === v ? 'on' : ''}`} onClick={() => setView(v)} aria-current={view === v ? 'page' : undefined} title={wide ? undefined : label}>
              <Icon size={19} />
              <span className="nav-label">{label}</span>
              {badge(v) ? <span className="nav-badge">{badge(v)}</span> : null}
            </button>
          ))}
        </nav>

        <main className="main">
          <div className="main-inner">
            {view === 'today' ? <TodayView /> : null}
            {view === 'week' ? <WeekView /> : null}
            {view === 'tasks' ? <TasksView /> : null}
            {view === 'insights' ? <InsightsView /> : null}
            {view === 'settings' ? <SettingsView /> : null}
          </div>
        </main>

        {wide ? <AssistantPanel prefill={prefill} /> : null}

        <nav className="tabbar" aria-label="Main">
          {NAV.map(({ view: v, label, Icon }) => (
            <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)} aria-current={view === v ? 'page' : undefined}>
              <Icon size={21} />
              <span>{label}</span>
              {badge(v) ? <span className="nav-badge">{badge(v)}</span> : null}
            </button>
          ))}
        </nav>

        {!wide ? (
          <button className="fab" onClick={() => setSheet({})} aria-label="Open assistant">
            <IconChat size={22} />
            {cardCount ? <span className="nav-badge">{cardCount}</span> : null}
          </button>
        ) : null}
      </div>

      {sheet && !wide ? (
        <div className="sheet" role="dialog" aria-modal="true" aria-label="Assistant">
          <AssistantPanel onClose={() => setSheet(null)} prefill={sheet.prefill} />
        </div>
      ) : null}

      {editor?.type === 'event' ? <EventEditor editor={editor} onClose={() => setEditor(null)} /> : null}
      {editor?.type === 'task' ? <TaskEditor task={editor.task} onClose={() => setEditor(null)} /> : null}
      {editor?.type === 'complete' ? <CompleteDialog task={editor.task} onClose={() => setEditor(null)} /> : null}
      <FocusOverlay />
      <Toasts />
    </UIContext.Provider>
  );
}
