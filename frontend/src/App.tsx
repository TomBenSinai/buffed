import { useCallback, useEffect, useState } from "react";
import { api, type ApiError, type ClaudeStatus, whenSignedOut } from "./api";
import { Chats } from "./Chats";
import { ChatsIcon, CloseIcon, NewIcon, SettingsIcon } from "./icons";
import { Login } from "./Login";
import { SettingsPage } from "./Settings";
import { Trainer } from "./Trainer";

const LAST_CHAT = "buffed.lastChat";
const REOPEN_WITHIN_MS = 3 * 60 * 60 * 1000;

interface OpenChat {
  id: string;
  isNew: boolean;
}

const newChat = (): OpenChat => ({ id: crypto.randomUUID(), isNew: true });

/** iOS often closes home screen apps, so come back to a chat from this session. */
function lastChat(): OpenChat {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_CHAT) ?? "null");
    if (saved && Date.now() - saved.at < REOPEN_WITHIN_MS) return { id: saved.id, isNew: false };
  } catch {
    // A broken value just means a new chat.
  }
  return newChat();
}

export function App() {
  const [me, setMe] = useState<{ signed_in: boolean; password_set: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setMe(await api("GET", "/me"));
      setProblem(null);
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  }, []);

  useEffect(() => {
    whenSignedOut(() => setMe((m) => (m ? { ...m, signed_in: false } : m)));
    void load();
  }, [load]);

  if (problem) {
    return (
      <main className="login">
        <h1>Offline</h1>
        <p>{problem}</p>
        <button className="primary" onClick={() => void load()}>
          Try again
        </button>
      </main>
    );
  }
  if (!me) return null;
  if (!me.signed_in) return <Login passwordSet={me.password_set} onDone={() => void load()} />;
  return <Shell onSignedOut={() => setMe({ ...me, signed_in: false })} />;
}

function Shell({ onSignedOut }: { onSignedOut: () => void }) {
  const [chat, setChat] = useState<OpenChat>(lastChat);
  const [page, setPage] = useState<"trainer" | "settings">("trainer");
  const [listOpen, setListOpen] = useState(false);
  const [status, setStatus] = useState<ClaudeStatus | null>(null);

  const refreshStatus = useCallback(async (force: boolean) => {
    try {
      setStatus(await api("GET", `/claude/status${force ? "?refresh=true" : ""}`));
    } catch {
      // The chat itself shows connection problems.
    }
  }, []);

  useEffect(() => void refreshStatus(false), [refreshStatus]);

  const onActivity = useCallback(() => {
    localStorage.setItem(LAST_CHAT, JSON.stringify({ id: chat.id, at: Date.now() }));
    void refreshStatus(false);
  }, [chat.id, refreshStatus]);

  const open = (next: OpenChat) => {
    if (next.isNew) localStorage.removeItem(LAST_CHAT);
    setChat(next);
    setListOpen(false);
    setPage("trainer");
  };

  return (
    <div className="app">
      <header className="bar">
        {page === "settings" ? (
          <>
            <h1>Settings</h1>
            <button className="bare" onClick={() => setPage("trainer")} aria-label="Close settings">
              <CloseIcon />
            </button>
          </>
        ) : (
          <>
            <button className="bare" onClick={() => setListOpen(true)} aria-label="Past chats">
              <ChatsIcon />
            </button>
            <h1>Buffed</h1>
            <button className="bare" onClick={() => open(newChat())} aria-label="New chat">
              <NewIcon />
            </button>
            <button className="bare" onClick={() => setPage("settings")} aria-label="Settings">
              <SettingsIcon />
            </button>
          </>
        )}
      </header>
      {page === "settings" ? (
        <SettingsPage
          status={status}
          onRefresh={() => refreshStatus(true)}
          onSignedOut={onSignedOut}
        />
      ) : (
        <Trainer
          key={chat.id}
          chatId={chat.id}
          isNew={chat.isNew}
          status={status}
          onActivity={onActivity}
          onOpenSettings={() => setPage("settings")}
        />
      )}
      {listOpen && (
        <Chats
          currentId={chat.id}
          onOpen={(id) => open({ id, isNew: false })}
          onDeleted={(id) => {
            if (id !== chat.id) return;
            localStorage.removeItem(LAST_CHAT);
            setChat(newChat());
          }}
          onClose={() => setListOpen(false)}
        />
      )}
    </div>
  );
}
