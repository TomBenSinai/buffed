import { type FormEvent, useState } from "react";
import { api, type ApiError } from "./api";

interface Props {
  passwordSet: boolean;
  onDone: () => void;
}

export function Login({ passwordSet, onDone }: Props) {
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api("POST", "/login", { password });
      onDone();
    } catch (error) {
      setProblem((error as ApiError).message);
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <img src="/icon.svg" alt="" width="88" height="88" />
      <h1>Buffed</h1>
      {passwordSet ? (
        <form onSubmit={submit}>
          <input type="text" name="username" autoComplete="username" value="buffed" readOnly hidden />
          <label htmlFor="password">App password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {problem && (
            <p className="problem" role="alert">
              {problem}
            </p>
          )}
          <button className="primary" disabled={busy || !password}>
            Sign in
          </button>
        </form>
      ) : (
        <div className="setup">
          <p>Choose an app password first. On the server, in the Buffed folder, run:</p>
          <code>docker compose exec app buffed set-password</code>
          <button className="primary" onClick={onDone}>
            I've done that
          </button>
        </div>
      )}
    </main>
  );
}
