// Calls to the AI model. Everything here has a fallback: if no model is connected or it fails,
// the built-in planner answers instead (see store/context.tsx).

import { complete } from '../ai/client';
import type { AppState, ProposalPrompt, TaskKind } from '../types';
import { buildMessages, parseAgentReply, parseSteps, stepsPrompt, type AgentReply } from './agent';
import { fmtDayTime } from './time';

/** The AI assistant's answer to one chat message. Throws AIError with a readable message. */
export async function askAgent(s: AppState, text: string, now: number): Promise<AgentReply> {
  const raw = await complete(buildMessages(s, text, now), { json: true, maxTokens: 900, temperature: 0.3 });
  const reply = parseAgentReply(raw);
  if (!reply) throw new Error('the answer wasn’t in the expected format');
  return reply;
}

/** "Suggest steps" for a task: 2–5 steps written for this task. null = keep the built-in steps. */
export async function suggestSteps(title: string, kind: TaskKind, effortMin: number): Promise<{ title: string; minutes: number }[] | null> {
  try {
    return parseSteps(await complete(stepsPrompt(title, kind, effortMin), { json: true, maxTokens: 300, timeoutMs: 30_000 }));
  } catch {
    return null;
  }
}

/** Rewrite a suggestion's reason in plain, friendly words without adding facts. */
export async function llmExplain(p: ProposalPrompt): Promise<string | null> {
  const facts = [
    `Situation: ${p.title}`,
    ...p.changes.map((c) =>
      c.type === 'keep' ? `Kept: ${c.title}` : `${c.type === 'move' ? 'Moved' : c.type === 'remove' ? 'Removed' : 'Added'}: ${c.title}${c.before ? ` from ${fmtDayTime(c.before.start)}` : ''}${c.after ? ` to ${fmtDayTime(c.after.start)}` : ''}`,
    ),
    `Reason: ${p.why}`,
    ...p.outcomes.map((o) => `Outcome: ${o.text}`),
  ].join('\n');
  const system =
    'You explain a calendar change to a university student in one or two short, warm sentences. ' +
    'Say why this plan makes sense. Do not add facts, times or advice that are not in the input. No greetings, no emoji, no markdown.';
  try {
    const text = (await complete([{ role: 'system', content: system }, { role: 'user', content: facts }], { maxTokens: 160, timeoutMs: 30_000 })).trim();
    return text && text.length < 400 ? text : null;
  } catch {
    return null;
  }
}
