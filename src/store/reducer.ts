import * as act from '../engine/actions';
import type { EventInput, EventPatch, TaskInput } from '../engine/actions';
import { applyAgentReply, describeActions, type AgentReply } from '../engine/agent';
import { handleMessage } from '../engine/assistant';
import type { Insight } from '../engine/insights';
import { addLog } from '../engine/log';
import { planWindow } from '../engine/planner';
import { engineTick, releaseHeld } from '../engine/proactive';
import { createSampleState } from '../engine/sample';
import { createInitialState } from '../engine/state';
import { lockVersion } from './persist';
import type { AppState, CalEvent, Change, OverloadOption, Reflection, Settings } from '../types';

export type Action =
  | { type: 'tick'; now: number }
  | { type: 'onboard'; settings: Settings; classes: EventInput[]; imported: CalEvent[] }
  | { type: 'sample'; settings: Settings }
  | { type: 'reset' }
  | { type: 'restore'; state: AppState }
  | { type: 'proposal/accept'; id: string }
  | { type: 'proposal/edit'; id: string; changes: Change[] }
  | { type: 'prompt/dismiss'; id: string }
  | { type: 'prompt/snooze'; id: string }
  | { type: 'prompts/release' }
  | { type: 'block/answer'; blockId: string; answer: 'done' | 'partial' | 'skipped'; fraction?: number }
  | { type: 'pace/answer'; taskId: string; minutes: number | null; promptId?: string }
  | { type: 'overload/option'; id: string; option: OverloadOption }
  | { type: 'insight/accept'; id: string }
  | { type: 'insight/apply'; insight: Insight }
  | { type: 'review/answer'; id: string; mood: Reflection['mood'] }
  | { type: 'task/add'; input: TaskInput; plan: boolean }
  | { type: 'task/update'; id: string; patch: Partial<TaskInput> }
  | { type: 'task/delete'; id: string }
  | { type: 'task/complete'; id: string; actualMin?: number }
  | { type: 'task/reopen'; id: string }
  | { type: 'task/plan'; id: string }
  | { type: 'task/more'; id: string; minutes: number }
  | { type: 'week/plan' }
  | { type: 'window/plan'; start: number; end: number }
  | { type: 'event/add'; input: EventInput }
  | { type: 'event/update'; id: string; patch: EventPatch; scope: 'one' | 'series' }
  | { type: 'event/delete'; id: string; scope: 'one' | 'series' }
  | { type: 'events/import'; events: CalEvent[] }
  | { type: 'focus/start'; title: string; minutes: number; blockId?: string; taskId?: string }
  | { type: 'focus/now'; taskId: string; minutes: number; pullId?: string }
  | { type: 'focus/stop' }
  | { type: 'focus/extend'; minutes: number }
  | { type: 'focus/pause' }
  | { type: 'focus/resume' }
  | { type: 'focus/finish'; answer: 'done' | 'partial'; fraction?: number }
  | { type: 'event/move'; id: string; start: number; end: number }
  | { type: 'task/steps'; id: string; steps: { title: string; minutes: number }[]; by?: 'ai' | 'you' }
  | { type: 'settings'; patch: Partial<Settings> }
  /** The student's message appears right away; the answer follows (from the AI model or the rules). */
  | { type: 'chat/user'; text: string }
  | { type: 'chat/rules'; text: string; note?: string }
  | { type: 'chat/ai'; reply: AgentReply }
  | { type: 'chat/send'; text: string }
  | { type: 'chat/clear' }
  | { type: 'toast/dismiss'; id: string }
  | { type: 'outbox/clear' }
  | { type: 'why/set'; id: string; why: string; replaces: string }
  | { type: 'undo' };

export function reducer(s: AppState, a: Action): AppState {
  // Every change runs the assistant once, so suggestions react immediately.
  const now = Math.max(s.now, Date.now());
  const run = (next: AppState) => engineTick(next, now);

  switch (a.type) {
    case 'tick':
      return engineTick(s, a.now);

    case 'onboard': {
      let next: AppState = { ...createInitialState(now, { ...a.settings, onboarded: true }), chat: [] };
      for (const c of a.classes) next = act.addEvent(next, c, now);
      if (a.imported.length) next = act.importEvents(next, a.imported, now);
      next = { ...next, toasts: [], undo: [] };
      next = act.addChat(next, {
        role: 'assistant',
        text: `Hi${a.settings.name ? ` ${a.settings.name}` : ''}! Tell me about your next deadline in your own words, like “Essay due Friday, about 4 h”, and I’ll plan the work around your classes.`,
        suggestions: ['What can you do?'],
      });
      return run(addLog(next, 'onboarded', { classes: a.classes.length, imported: a.imported.length }));
    }
    case 'sample':
      return run(createSampleState(now, a.settings));
    case 'reset':
      return createInitialState(now, { ...s.settings, onboarded: false, sample: false });
    case 'restore':
      return run(lockVersion({ ...a.state, toasts: [], outbox: [] }));

    case 'proposal/accept':
      return run(act.acceptProposal(s, a.id, now));
    case 'proposal/edit':
      return run(act.acceptProposal(s, a.id, now, a.changes));
    case 'prompt/dismiss':
      return run(act.dismissPrompt(s, a.id, now));
    case 'prompt/snooze':
      return run(act.snoozePrompt(s, a.id, now));
    case 'prompts/release':
      return run(releaseHeld(s, now));
    case 'block/answer':
      return run(act.answerBlock(s, a.blockId, a.answer, a.fraction ?? 0, now));
    case 'pace/answer':
      return run(act.answerPace(s, a.taskId, a.minutes, now, a.promptId));
    case 'overload/option':
      return run(act.overloadAction(s, a.id, a.option, now));
    case 'insight/accept':
      return run(act.acceptInsight(s, a.id, now));
    case 'insight/apply':
      return run(act.applyInsight(s, a.insight, now));
    case 'review/answer':
      return run(act.answerReview(s, a.id, a.mood, now));

    case 'task/add':
      return run(act.addTask(s, a.input, now, 'editor', a.plan).state);
    case 'task/update':
      return run(act.updateTask(s, a.id, a.patch, now));
    case 'task/delete':
      return run(act.deleteTask(s, a.id, now));
    case 'task/complete':
      return run(act.completeTask(s, a.id, now, a.actualMin));
    case 'task/reopen':
      return run(act.reopenTask(s, a.id));
    case 'task/plan':
      return run(act.requestPlan(s, a.id, now).state);
    case 'task/more':
      return run(act.addMoreTime(s, a.id, a.minutes, now).state);
    case 'week/plan':
      return run(act.planWeek(s, now).state);
    case 'window/plan': {
      const plan = planWindow(s, now, { start: a.start, end: a.end }, 'This time is free.', 'chat');
      if (!plan) return run({ ...s, toasts: [...s.toasts, { id: `t${now}`, text: 'Everything is planned already. Enjoy the free time!', at: now }] });
      return run(act.pushUserProposal(s, plan, now).state);
    }

    case 'event/add':
      return run(act.addEvent(s, a.input, now));
    case 'event/update':
      return run(act.updateEvent(s, a.id, a.patch, a.scope, now));
    case 'event/delete':
      return run(act.deleteEvent(s, a.id, a.scope, now));
    case 'events/import':
      return run(act.importEvents(s, a.events, now));

    case 'focus/start':
      return run(act.startFocus(s, now, a.title, a.minutes, a.blockId, a.taskId));
    case 'focus/now':
      return run(act.startNow(s, a.taskId, a.minutes, now, a.pullId));
    case 'focus/stop':
      return run(act.stopFocus(s, now));
    case 'focus/extend':
      return run(act.extendFocus(s, a.minutes, now));
    case 'focus/pause':
      return run(act.pauseFocus(s, now));
    case 'focus/resume':
      return run(act.resumeFocus(s, now));
    case 'focus/finish':
      return run(act.finishFocusNow(s, now, a.answer, a.fraction));
    case 'event/move':
      return run(act.moveEvent(s, a.id, a.start, a.end, now));
    case 'task/steps':
      return run(act.setTaskSteps(s, a.id, a.steps, now, a.by).state);

    case 'settings':
      return run(act.updateSettings(s, a.patch));

    case 'chat/user':
      return act.addChat({ ...s, now }, { role: 'user', text: a.text });
    case 'chat/rules':
      return run(handleMessage({ ...s, now }, a.text, now, { userAdded: true, note: a.note }));
    case 'chat/ai':
      return run(addLog(applyAgentReply({ ...s, now }, a.reply, now), 'ai_reply', { actions: describeActions(a.reply) }));
    case 'chat/send':
      return run(handleMessage({ ...s, now }, a.text, now));
    case 'chat/clear':
      return { ...s, chat: [] };

    case 'toast/dismiss':
      return { ...s, toasts: s.toasts.filter((t) => t.id !== a.id) };
    case 'outbox/clear':
      return { ...s, outbox: [] };
    case 'why/set':
      // Only if the plan is still the one that was explained (it may have been rebuilt meanwhile).
      return { ...s, prompts: s.prompts.map((p) => (p.id === a.id && p.kind === 'proposal' && p.why === a.replaces ? { ...p, why: a.why, whyByLLM: true } : p)) };
    case 'undo':
      return run(act.undoLast(s, now));
    default:
      return s;
  }
}
