import { type FormEvent, useEffect, useState } from "react";
import { api, type ApiError, type Note, type NoteKind } from "./api";
import { ConfirmButton, Sheet } from "./ui";

const KINDS: Record<NoteKind, string> = {
  goal: "Goal",
  like: "Like",
  dislike: "Dislike",
  equipment: "Equipment",
  schedule: "Schedule",
  limitation: "Limitation",
  other: "Other",
};

const date = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });

export function MemorySection() {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [open, setOpen] = useState<Note | "new" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    api<Note[]>("GET", "/memory")
      .then(setNotes)
      .catch((error: ApiError) => setProblem(error.message));
  }, []);

  const saved = (note: Note) =>
    setNotes((all) =>
      all?.some((n) => n.id === note.id)
        ? all.map((n) => (n.id === note.id ? note : n))
        : [...(all ?? []), note],
    );

  return (
    <section>
      <h2>What your trainer remembers</h2>
      {problem && <p className="problem">{problem}</p>}
      {notes?.length === 0 && (
        <p className="aside">
          Nothing yet. Tell your trainer about your goals, or what you like and can't do.
        </p>
      )}
      {!!notes?.length && (
        <ul className="list">
          {notes.map((note) => (
            <li key={note.id}>
              <button className="item" onClick={() => setOpen(note)}>
                <strong>{note.text}</strong>
                <span>
                  {KINDS[note.kind]}. {note.source === "stated" ? "You said this" : "Claude's guess"},{" "}
                  {date(note.updated_at)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {notes && (
        <button className="small" onClick={() => setOpen("new")}>
          Add a note
        </button>
      )}
      {open && (
        <EditNote
          note={open === "new" ? null : open}
          onClose={() => setOpen(null)}
          onSaved={saved}
          onDeleted={(id) => setNotes((all) => all?.filter((n) => n.id !== id) ?? null)}
        />
      )}
    </section>
  );
}

function EditNote(props: {
  note: Note | null;
  onClose: () => void;
  onSaved: (note: Note) => void;
  onDeleted: (id: string) => void;
}) {
  const { note, onClose } = props;
  const [kind, setKind] = useState<NoteKind>(note?.kind ?? "goal");
  const [text, setText] = useState(note?.text ?? "");
  const [problem, setProblem] = useState<string | null>(null);

  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
      onClose();
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    void attempt(async () => {
      const body = { kind, text };
      props.onSaved(
        note
          ? await api<Note>("PUT", `/memory/${note.id}`, body)
          : await api<Note>("POST", "/memory", body),
      );
    });
  };

  return (
    <Sheet title={note ? "Edit note" : "Add a note"} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label>
          What should your trainer know?
          <textarea
            className="field"
            rows={3}
            maxLength={300}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <label>
          Kind
          <select
            className="field"
            value={kind}
            onChange={(e) => setKind(e.target.value as NoteKind)}
          >
            {Object.entries(KINDS).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        <button className="primary" disabled={!text.trim()}>
          Save
        </button>
      </form>
      {note && (
        <ConfirmButton
          label="Delete note"
          confirm="Delete"
          onConfirm={() =>
            void attempt(async () => {
              await api("DELETE", `/memory/${note.id}`);
              props.onDeleted(note.id);
            })
          }
        />
      )}
    </Sheet>
  );
}
