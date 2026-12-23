import { useState, type FormEvent } from 'react';
import { ApiError, postChatMessage, type ChatMessageDTO, type User } from '../api';

interface ChatPanelProps {
  matchId: string;
  user: User | null;
  messages: ChatMessageDTO[];
  loading: boolean;
  error: string | null;
  onMessageSent: (message: ChatMessageDTO) => void;
}

export function ChatPanel({
  matchId,
  user,
  messages,
  loading,
  error,
  onMessageSent,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setSendError(null);

    try {
      const res = await postChatMessage(matchId, trimmed);
      onMessageSent(res.message);
      setText('');
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 422) {
        setSendError(`Message blocked: ${err.message}`);
      } else if (err instanceof ApiError && err.status === 429) {
        const wait = err.retryAfterSeconds ? ` Try again in ${err.retryAfterSeconds}s.` : '';
        setSendError(`${err.message}${wait}`);
      } else {
        setSendError(err instanceof Error ? err.message : 'Unable to send message.');
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-3">
      {loading ? (
        <p className="text-sm text-slate-400">Loading chat...</p>
      ) : error ? (
        <p role="alert" className="text-sm text-rose-300">
          {error}
        </p>
      ) : messages.length === 0 ? (
        <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-400">
          No messages yet. Say hello to fellow fans!
        </p>
      ) : (
        <ul className="max-h-72 space-y-2 overflow-y-auto pr-1" aria-live="polite">
          {messages.map((msg) => (
            <li
              key={msg.id}
              className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-semibold text-emerald-300">{msg.userName}</span>
                <span className="text-[10px] text-slate-500">
                  {new Date(msg.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              <p className="mt-0.5 break-words text-sm text-slate-100">{msg.text}</p>
            </li>
          ))}
        </ul>
      )}

      {user ? (
        <form onSubmit={handleSubmit} className="space-y-2">
          <div className="flex gap-2">
            <label htmlFor="chat-input" className="sr-only">
              Chat message
            </label>
            <input
              id="chat-input"
              type="text"
              value={text}
              maxLength={300}
              onChange={(e) => setText(e.target.value)}
              placeholder="Write a message..."
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              className="shrink-0 rounded-lg bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            >
              {sending ? '...' : 'Send'}
            </button>
          </div>
          {sendError && (
            <p role="alert" className="text-xs text-rose-300">
              {sendError}
            </p>
          )}
        </form>
      ) : (
        <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-xs text-slate-400">
          Watching chat live. Sign in below to send messages (max 5 per 10 seconds).
        </p>
      )}
    </div>
  );
}
