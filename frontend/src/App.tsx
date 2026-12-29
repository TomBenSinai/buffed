import { type ReactNode, useCallback, useEffect, useState } from "react";
import { api, type ApiError, type ClaudeStatus, whenSignedOut } from "./api";
import { Chats } from "./Chats";
import { HistoryPage } from "./History";
import {
  ChatsIcon,
  HistoryIcon,
  NewIcon,
  SettingsIcon,
  TrainerIcon,
  WorkoutIcon,
} from "./icons";
import { Login } from "./Login";
import { SettingsPage } from "./Settings";
import { getState, start, useStore } from "./store";
import { Trainer } from "./Trainer";
import { clock } from "./training";
import { useNow } from "./ui";
import { WorkoutPage } from "./Workout";

const LAST_CHAT = "buffed.lastChat";
const REOPEN_WITHIN_MS = 3 * 60 * 60 * 1000;

interface OpenChat {
  id: string;
  isNew: boolean;
}

/** Set while signed in on this phone, so the app opens before the server has answered. */
const SIGNED_IN = "buffed.signedIn";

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

interface Me {
  signed_in: boolean;
  password_set: boolean;
}

export function App() {
  const [me, setMe] = useState<Me | null>(() =>
    localStorage.getItem(SIGNED_IN) ? { signed_in: true, password_set: true } : null,
  );
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const found = await api<Me>("GET", "/me");
      if (!found.signed_in) localStorage.removeItem(SIGNED_IN);
      else localStorage.setItem(SIGNED_IN, "1");
      setMe(found);
      setProblem(null);
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  }, []);

  useEffect(() => {
    whenSignedOut(() => {
      localStorage.removeItem(SIGNED_IN);
      setMe((m) => (m ? { ...m, signed_in: false } : m));
    });
    void load();
  }, [load]);

  if (problem && !me?.signed_in) {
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
  return (
    <Shell
      onSignedOut={() => {
        localStorage.removeItem(SIGNED_IN);
        setMe({ ...me, signed_in: false });
      }}
    />
  );
}

type Tab = "trainer" | "workout" | "history" | "settings";

const TABS: { id: Tab; name: string; Icon: () => ReactNode }[] = [
  { id: "trainer", name: "Trainer", Icon: TrainerIcon },
  { id: "workout", name: "Workout", Icon: WorkoutIcon },
  { id: "history", name: "History", Icon: HistoryIcon },
  { id: "settings", name: "Settings", Icon: SettingsIcon },
];

function Shell({ onSignedOut }: { onSignedOut: () => void }) {
  const [chat, setChat] = useState<OpenChat>(lastChat);
  const [tab, setTab] = useState<Tab>("trainer");
  const [listOpen, setListOpen] = useState(false);
  const [workoutId, setWorkoutId] = useState<string | null>(null);
  const [status, setStatus] = useState<ClaudeStatus | null>(null);

  // A running workout is what you came back for.
  useEffect(() => {
    const stop = start();
    if (getState().workout?.status === "active") setTab("workout");
    return stop;
  }, []);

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
  };

  const train = useCallback(() => {
    setWorkoutId(null);
    setTab("workout");
  }, []);

  return (
    <div className="app">
      {/* Stays loaded, so a draft or a reply survives a look at another tab. */}
      <div className="tab-page" hidden={tab !== "trainer"}>
        <header className="bar">
          <button className="bare" onClick={() => setListOpen(true)} aria-label="Past chats">
            <ChatsIcon />
          </button>
          <h1>Buffed</h1>
          <button className="bare" onClick={() => open(newChat())} aria-label="New chat">
            <NewIcon />
          </button>
        </header>
        <Trainer
          key={chat.id}
          chatId={chat.id}
          isNew={chat.isNew}
          status={status}
          onActivity={onActivity}
          onOpenSettings={() => setTab("settings")}
          onTrain={train}
        />
      </div>
      {tab !== "trainer" && (
        <div className="tab-page">
          {tab === "workout" && (
            <WorkoutPage
              onAskTrainer={() => setTab("trainer")}
              onFinished={(id) => {
                setWorkoutId(id);
                setTab("history");
              }}
            />
          )}
          {tab === "history" && (
            <HistoryPage
              openId={workoutId}
              onOpen={setWorkoutId}
              onTrain={train}
              status={status}
              onOpenChat={(id) => {
                open({ id, isNew: false });
                setTab("trainer");
              }}
            />
          )}
          {tab === "settings" && (
            <>
              <header className="bar">
                <h1>Settings</h1>
              </header>
              <SettingsPage
                status={status}
                onRefresh={() => refreshStatus(true)}
                onSignedOut={onSignedOut}
              />
            </>
          )}
        </div>
      )}
      <nav className="tabs">
        {TABS.map(({ id, name, Icon }) => (
          <button
            key={id}
            aria-current={tab === id ? "page" : undefined}
            onClick={() => {
              if (id === "history") setWorkoutId(null);
              setTab(id);
            }}
          >
            <Icon />
            {id === "workout" ? <WorkoutLabel /> : name}
          </button>
        ))}
      </nav>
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

/** Shows the running timer, so you can chat between sets without missing the next one. */
function WorkoutLabel() {
  const { timer } = useStore();
  const now = useNow(timer ? 250 : null);
  if (!timer) return "Workout";
  const target = now < timer.startsAt ? timer.startsAt : timer.endsAt;
  const left = clock(Math.ceil((target - now) / 1000));
  return `${timer.kind === "rest" ? "Rest" : "Work"} ${left}`;
}
