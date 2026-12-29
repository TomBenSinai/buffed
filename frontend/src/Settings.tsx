import { DataSection } from "./Data";
import { PlacesSection } from "./Places";
import { MemorySection } from "./Memory";
import { useEffect, useState } from "react";
import { api, type ApiError, type ClaudeStatus, formatReset, type Settings } from "./api";

const TITLES: Record<ClaudeStatus["state"], string> = {
  ready: "Ready",
  signed_out: "Signed out",
  wrong_login: "Wrong kind of login",
  usage_limit: "Usage limit reached",
  unavailable: "Not available",
};

const MODES: Record<ClaudeStatus["auth_mode"], string> = {
  subscription: "Your Claude subscription",
  api_key: "API key, billed per use",
  fake: "Practice trainer, not Claude",
};

function expiry(value: string): string | null {
  const date = new Date(/^\d+$/.test(value) ? Number(value) : value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
}

function ClaudeSection({ status, onRefresh }: Pick<Props, "status" | "onRefresh">) {
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    await onRefresh();
    setBusy(false);
  };
  const ends = status?.login_expires_at ? expiry(status.login_expires_at) : null;
  const needsLogin = status?.state === "signed_out" || status?.state === "wrong_login";
  return (
    <section>
      <h2>Claude</h2>
      <p className={`state ${status?.state ?? ""}`}>{status ? TITLES[status.state] : "Checking"}</p>
      {status && <p className="aside">{MODES[status.auth_mode]}</p>}
      {ends && !needsLogin && <p className="aside">Sign-in ends on {ends}</p>}
      {status?.state === "usage_limit" && status.resets_at && (
        <p className="aside">Resets {formatReset(status.resets_at)}</p>
      )}
      {needsLogin && (
        <div className="setup">
          <p>
            Sign in on the server with Claude's own login. Buffed never sees your account details.
            In the Buffed folder, run:
          </p>
          <code>docker compose exec app claude auth login --claudeai</code>
        </div>
      )}
      {status && status.ignored_env.length > 0 && (
        <p className="aside">
          Ignored on the server so it can't bill you by accident: {status.ignored_env.join(", ")}
        </p>
      )}
      <button className="small" onClick={() => void refresh()} disabled={busy}>
        {busy ? "Checking" : "Check again"}
      </button>
    </section>
  );
}

interface Props {
  status: ClaudeStatus | null;
  onRefresh: () => Promise<void>;
  onSignedOut: () => void;
}

export function SettingsPage({ status, onRefresh, onSignedOut }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    api<Settings>("GET", "/settings")
      .then(setSettings)
      .catch((error: ApiError) => setProblem(error.message));
  }, []);

  const choose = async (model: string) => {
    setProblem(null);
    try {
      setSettings(await api<Settings>("PUT", "/settings", { model }));
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  };

  const signOut = async () => {
    try {
      await api("POST", "/logout");
      onSignedOut();
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  };

  return (
    <main className="settings">
      <ClaudeSection status={status} onRefresh={onRefresh} />
      <section>
        <h2 id="model-title">Model</h2>
        <div className="choices" role="radiogroup" aria-labelledby="model-title">
          {settings?.models.map((model) => (
            <button
              key={model.id}
              role="radio"
              aria-checked={model.id === settings.model}
              onClick={() => void choose(model.id)}
            >
              {model.name}
            </button>
          ))}
        </div>
        <p className="aside">Used from your next message. Smaller models use less of your limit.</p>
      </section>
      <MemorySection />
      <PlacesSection />
      <DataSection />
      <section>
        <h2>This device</h2>
        <button className="small" onClick={() => void signOut()}>
          Sign out of Buffed
        </button>
      </section>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </main>
  );
}
