import { useEffect, useState } from "react";
import { api, type ApiError } from "./api";

interface Backups {
  last: string | null;
  count: number;
  problem: string | null;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString([], {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Hand a file to the phone: the share menu where there is one, otherwise a download. */
async function save(kind: "csv" | "json") {
  const response = await fetch(`/api/export.${kind}`);
  if (!response.ok) throw new Error("The export didn't work. Try again.");
  const day = new Date().toLocaleDateString("sv"); // 2026-01-31
  const type = kind === "csv" ? "text/csv" : "application/json";
  const file = new File([await response.blob()], `buffed-${day}.${kind}`, { type });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if ((error as Error).name === "AbortError") return; // closed the menu
    }
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export function DataSection() {
  const [backups, setBackups] = useState<Backups | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Backups>("GET", "/backups")
      .then(setBackups)
      .catch((error: ApiError) => setProblem(error.message));
  }, []);

  const onSave = async (kind: "csv" | "json") => {
    setBusy(true);
    setProblem(null);
    try {
      await save(kind);
    } catch (error) {
      const offline = error instanceof TypeError;
      setProblem(offline ? "Can't reach the server to export." : (error as Error).message);
    }
    setBusy(false);
  };

  return (
    <section>
      <h2>Your data</h2>
      {backups && (
        <p className={backups.problem ? "problem" : "aside"}>
          {backups.problem ??
            (backups.last
              ? `Backed up every day on the server. Last time: ${when(backups.last)}.`
              : "The first backup is being made.")}
        </p>
      )}
      <div className="row-buttons wrap">
        <button className="small" disabled={busy} onClick={() => void onSave("csv")}>
          Export sets (CSV)
        </button>
        <button className="small" disabled={busy} onClick={() => void onSave("json")}>
          Export everything (JSON)
        </button>
      </div>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
