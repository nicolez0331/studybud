// The assistant panel: what it's waiting on, its cards, the conversation, and the ask box.

import { useEffect, useRef, useState } from 'react';
import { EXAMPLES } from '../engine/assistant';
import { mailtoLink } from '../engine/email';
import { assistantStatus, busyState } from '../engine/proactive';
import { fmtTime } from '../engine/time';
import { useAIConnection, useStore } from '../store/context';
import type { ChatMessage, EmailDraft } from '../types';
import { AssistantCards, PromptCard, visiblePrompts } from './Cards';
import { IconCheck, IconCopy, IconMail, IconSend, IconSparkle, IconX } from './Icons';
import { useUI } from './ui';
import { STUDY_LINK } from '../study';

/** With an AI model the examples show off what only it can do: several things at once, questions. */
const AI_EXAMPLES = ['What should I do now?', 'I’m sick today', 'Lab report due Friday 17:00 and I’m busy Thursday evening', 'How should I prepare for my midterm?'];

export function AskBox({ autoFocus, prefill }: { autoFocus?: boolean; prefill?: string }) {
  const { send, thinking } = useStore();
  const { conn } = useAIConnection();
  const [text, setText] = useState(prefill ?? '');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (prefill !== undefined) setText(prefill);
  }, [prefill]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const submit = () => {
    if (!text.trim() || thinking) return;
    void send(text);
    setText('');
  };
  return (
    <div className="ask">
      <div className="ask-row">
        <textarea
          ref={ref}
          rows={1}
          value={text}
          placeholder={conn ? 'Ask or tell StudyBud anything…' : 'Tell StudyBud what’s going on…'}
          aria-label="Message to StudyBud"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button className="send" onClick={submit} disabled={!text.trim() || thinking} aria-label="Send">
          <IconSend size={17} />
        </button>
      </div>
      {!text && !thinking ? (
        <div className="chips" aria-label="Examples">
          {(conn ? AI_EXAMPLES : EXAMPLES).filter((x) => STUDY_LINK !== 'B' || !/sick|busy/i.test(x)).map((x) => (
            <button key={x} className="chip-btn" onClick={() => void send(x)}>
              {x}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function EmailBox({ email }: { email: EmailDraft }) {
  const [copied, setCopied] = useState(false);
  const [body, setBody] = useState(email.body);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`Subject: ${email.subject}\n\n${body}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="email">
      <p className="email-subject">
        <span>Subject</span> {email.subject}
      </p>
      <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={10} aria-label="Email text" />
      <div className="card-actions">
        <button className="btn" onClick={copy}>
          <IconCopy size={14} /> {copied ? 'Copied' : 'Copy'}
        </button>
        <a className="btn ghost" href={mailtoLink({ ...email, body })}>
          <IconMail size={14} /> Open in mail app
        </a>
      </div>
    </div>
  );
}

const STATUS_TEXT: Record<string, string> = {
  accepted: 'Added to your calendar',
  edited: 'Saved with your changes',
  dismissed: 'Dismissed',
  expired: 'No longer needed',
  answered: 'Done',
};

function MessageCard({ id }: { id: string }) {
  const { state } = useStore();
  const prompt = state.prompts.find((p) => p.id === id);
  if (!prompt) return null;
  if (prompt.status === 'shown' || prompt.status === 'pending' || prompt.status === 'snoozed') return <PromptCard p={prompt} />;
  return <p className="msg-status">{'title' in prompt ? `${prompt.title}: ` : ''}{STATUS_TEXT[prompt.status] ?? ''}</p>;
}

function Message({ m }: { m: ChatMessage }) {
  const { send } = useStore();
  const cards = m.cards ?? (m.promptId ? [m.promptId] : []);
  return (
    <div className={`msg ${m.role}`}>
      <div className="bubble">
        {m.role === 'assistant' ? <IconSparkle size={12} className="msg-icon" /> : null}
        <p>{m.text}</p>
      </div>
      {m.notes?.length ? (
        <ul className="msg-notes">
          {m.notes.map((n) => (
            <li key={n}>
              <IconCheck size={12} /> {n}
            </li>
          ))}
        </ul>
      ) : null}
      {cards.map((id) => (
        <MessageCard key={id} id={id} />
      ))}
      {m.email ? <EmailBox email={m.email} /> : null}
      {m.suggestions?.length ? (
        <div className="chips">
          {m.suggestions.map((x) => (
            <button key={x} className="chip-btn" onClick={() => void send(x)}>
              {x}
            </button>
          ))}
        </div>
      ) : null}
      <span className="msg-time">
        {fmtTime(m.at)}
        {m.ai ? <span className="msg-ai">AI</span> : null}
      </span>
    </div>
  );
}

function Thinking() {
  return (
    <div className="msg assistant thinking" aria-live="polite">
      <div className="bubble">
        <IconSparkle size={12} className="msg-icon" />
        <p>
          Thinking<span className="dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span>
        </p>
      </div>
    </div>
  );
}

export function Conversation() {
  const { state, thinking } = useStore();
  const end = useRef<HTMLDivElement>(null);
  const count = state.chat.length;
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [count, thinking]);
  if (!state.chat.length) return null;
  return (
    <div className="conversation" aria-live="polite">
      {state.chat.map((m) => (
        <Message key={m.id} m={m} />
      ))}
      {thinking ? <Thinking /> : null}
      <div ref={end} />
    </div>
  );
}

/** Under the ask box: which brain answers, and a way to connect the AI model. */
function ModelNote({ onNavigate }: { onNavigate?: () => void }) {
  const { state } = useStore();
  const { conn, checked } = useAIConnection();
  const ui = useUI();
  if (!checked) return <p className="model-note">&nbsp;</p>;
  const goSettings = () => {
    ui.setView('settings');
    onNavigate?.();
    setTimeout(() => document.getElementById('ai')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  };
  if (conn && state.settings.useLLM)
    return (
      <p className="model-note on">
        <span className="dot" aria-hidden="true" /> AI: {conn.model}
      </p>
    );
  return (
    <p className="model-note">
      Built-in planner, works offline.{' '}
      <button className="link-btn" onClick={goSettings}>
        {conn ? 'Turn on the AI model' : 'Connect an AI model'}
      </button>
    </p>
  );
}

export function useAssistantStatus(): string {
  const { state } = useStore();
  const held = assistantStatus(state);
  if (held) return held;
  const busy = busyState(state, state.now);
  if (busy.busy) return `Quiet for now: ${busy.reason}${busy.until ? ` until ${fmtTime(busy.until)}` : ''}.`;
  return STUDY_LINK ? 'Ready when you are.' : 'Watching your week. I’ll speak up at a good moment.';
}

/** "3 updates waiting: you're in Statistics (until 15:05). Show now" */
export function HeldLine({ className = 'assistant-status' }: { className?: string }) {
  const { state, dispatch } = useStore();
  const status = useAssistantStatus();
  const held = state.prompts.some((p) => p.status === 'pending' && p.heldReason);
  return (
    <p className={className}>
      {status}
      {held ? (
        <>
          {' '}
          <button className="link-btn" onClick={() => dispatch({ type: 'prompts/release' })}>
            Show now
          </button>
        </>
      ) : null}
    </p>
  );
}

export function AssistantPanel({ onClose, prefill }: { onClose?: () => void; prefill?: string }) {
  const { state } = useStore();
  const inline = new Set(state.chat.flatMap((m) => m.cards ?? (m.promptId ? [m.promptId] : [])));
  const held = state.prompts.some((p) => p.status === 'pending' && p.heldReason);
  // A new suggestion comes after the chat, and the panel scrolls to it so it can't be missed.
  const cards = useRef<HTMLDivElement>(null);
  const newest = visiblePrompts(state.prompts).filter((p) => !inline.has(p.id)).map((p) => p.id).sort().join(' ');
  useEffect(() => {
    if (newest) cards.current?.scrollIntoView({ block: 'nearest' });
  }, [newest]);
  return (
    <aside className="assistant" aria-label="Assistant">
      <header className="assistant-head">
        <div>
          <h2>Assistant</h2>
          <HeldLine />
        </div>
        {onClose ? (
          <button className="icon-btn" onClick={onClose} aria-label="Close assistant">
            <IconX />
          </button>
        ) : null}
      </header>
      <div className="assistant-scroll">
        <Conversation />
        <div ref={cards}>
          <AssistantCards exclude={inline} />
        </div>
        {!state.chat.length && !state.prompts.some((p) => p.status === 'shown') ? (
          <p className="assistant-empty">
            {held ? 'Nothing to act on yet. Waiting updates appear here at a better moment.' : STUDY_LINK ? 'Nothing needs your attention right now.' : 'Nothing needs your attention right now. When your week changes, suggestions appear here.'}
          </p>
        ) : null}
      </div>
      <AskBox autoFocus={Boolean(onClose)} prefill={prefill} />
      <ModelNote onNavigate={onClose} />
    </aside>
  );
}
