import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ClaudeStatus, formatReset } from "./api";
import { SendIcon, StopIcon } from "./icons";
import { MessageView } from "./MessageView";
import { starters } from "./starters";
import { useStore } from "./store";
import { messageText, useChat } from "./useChat";

/** On its own, so a running workout doesn't redraw the whole chat. */
function Starters({ onPick }: { onPick: (text: string) => void }) {
  const store = useStore();
  return (
    <div className="starters">
      {starters(store).map((text) => (
        <button key={text} onClick={() => onPick(text)}>
          {text}
        </button>
      ))}
    </div>
  );
}

function StatusBanner({ status, onOpen }: { status: ClaudeStatus | null; onOpen: () => void }) {
  if (!status || status.state === "ready") return null;
  const text = {
    signed_out: "Claude is signed out",
    wrong_login: "Claude isn't using your subscription",
    usage_limit: status.resets_at
      ? `Usage limit reached. Resets ${formatReset(status.resets_at)}`
      : "Usage limit reached",
    unavailable: "Claude isn't available right now",
  }[status.state];
  return (
    <button className="banner" onClick={onOpen}>
      <span>{text}</span>
      <span className="banner-more">Details</span>
    </button>
  );
}

interface Props {
  chatId: string;
  isNew: boolean;
  status: ClaudeStatus | null;
  onActivity: () => void;
  onOpenSettings: () => void;
  onTrain: () => void;
}

export function Trainer({ chatId, isNew, status, onActivity, onOpenSettings, onTrain }: Props) {
  const chat = useChat(chatId, isNew, onActivity);
  const [draft, setDraft] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const following = useRef(true);

  // Follow the reply, unless the user scrolled up to read something.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages]);

  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (following.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [draft]);

  const { send } = chat;
  const submit = useCallback(
    (text: string) => {
      if (!text.trim()) return;
      following.current = true;
      void send(text.trim());
    },
    [send],
  );

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (chat.running || !draft.trim()) return;
    submit(draft);
    setDraft("");
  };

  const newestWorkout =
    chat.messages
      .flatMap((m) => m.blocks.flatMap((b) => (b.type === "card" ? [b.card] : [])))
      .findLast((card) => card.kind === "workout")?.id ?? null;
  const lastIndex = chat.messages.length - 1;
  const retryFor = (index: number) => {
    const message = chat.messages[index];
    if (!message || chat.running) return null;
    if (message.status === "unsent") {
      return () => void send(messageText(message.blocks), message.id);
    }
    const question = chat.messages[index - 1];
    if (message.status === "failed" && index === lastIndex && question?.role === "user") {
      return () => submit(messageText(question.blocks));
    }
    return null;
  };

  return (
    <main className="chat-page">
      <StatusBanner status={status} onOpen={onOpenSettings} />
      <div
        className="messages"
        ref={list}
        onScroll={({ currentTarget: el }) => {
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {chat.loading && <span className="spinner center" aria-label="Loading" />}
        {!chat.loading && chat.messages.length === 0 && (
          <div className="empty">
            <h1>What are we training?</h1>
            <p>Say how much time you have, what you want to work on and how you feel.</p>
            <Starters onPick={submit} />
          </div>
        )}
        {chat.messages.map((message, i) => (
          <MessageView
            key={message.id}
            message={message}
            newestWorkout={newestWorkout}
            onRetry={retryFor(i)}
            onTrain={onTrain}
            onSettle={chat.settle}
          />
        ))}
      </div>
      {chat.notice && (
        <p className="notice" role="status">
          {chat.notice.code === "paid_usage"
            ? "You passed your plan's limit. Replies now use your paid usage credits."
            : "You're close to your Claude usage limit."}
        </p>
      )}
      {chat.problem && (
        <p className="notice bad" role="alert">
          {chat.problem}
        </p>
      )}
      <form className="composer" onSubmit={onSubmit}>
        <textarea
          ref={input}
          rows={1}
          value={draft}
          maxLength={2000}
          placeholder="Message your trainer"
          aria-label="Message your trainer"
          enterKeyHint="send"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) onSubmit(e);
          }}
        />
        {chat.running ? (
          <button type="button" className="round" onClick={() => void chat.stop()} aria-label="Stop">
            <StopIcon />
          </button>
        ) : (
          <button className="round" disabled={!draft.trim()} aria-label="Send">
            <SendIcon />
          </button>
        )}
      </form>
    </main>
  );
}
