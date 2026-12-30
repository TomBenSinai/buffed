import { type FormEvent, useEffect, useState } from "react";
import { api, type ApiError, type Note, type NoteKind } from "./api";
import { ConfirmButton, Sheet } from "./ui";

/** Instructions have a list of their own. */
const KINDS: Record<Exclude<NoteKind, "instruction">, string> = {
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
  const [open, setOpen] = useState<Note | "note" | "instruction" | null>(null);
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

  const instructions = notes?.filter((n) => n.kind === "instruction");
  const facts = notes?.filter((n) => n.kind !== "instruction");

  return (
    <>
      <section>
        <h2>Your instructions</h2>
        <p className="aside">
          Your trainer follows these in every chat, such as "Always end with abs" or "Keep workouts
          under 45 minutes".
        </p>
        {problem && <p className="problem">{problem}</p>}
        {!!instructions?.length && (
          <ul className="list">
            {instructions.map((note) => (
              <li key={note.id}>
                <button className="item" onClick={() => setOpen(note)}>
                  <strong>{note.text}</strong>
                </button>
              </li>
            ))}
          </ul>
        )}
        {notes && (
          <button className="small" onClick={() => setOpen("instruction")}>
            Add an instruction
          </button>
        )}
      </section>
      <section>
        <h2>What your trainer remembers</h2>
        {facts?.length === 0 && (
          <p className="aside">
            Nothing yet. Tell your trainer about your goals, or what you like and can't do.
          </p>
        )}
        {!!facts?.length && (
          <ul className="list">
            {facts.map((note) => (
              <li key={note.id}>
                <button className="item" onClick={() => setOpen(note)}>
                  <strong>{note.text}</strong>
                  <span>
                    {note.kind !== "instruction" && KINDS[note.kind]}.{" "}
                    {note.source === "stated" ? "You said this" : "Claude's guess"},{" "}
                    {date(note.updated_at)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {notes && (
          <button className="small" onClick={() => setOpen("note")}>
            Add a note
          </button>
        )}
      </section>
      {open && (
        <EditNote
          note={typeof open === "string" ? null : open}
          instruction={(typeof open === "string" ? open : open.kind) === "instruction"}
          onClose={() => setOpen(null)}
          onSaved={saved}
          onDeleted={(id) => setNotes((all) => all?.filter((n) => n.id !== id) ?? null)}
        />
      )}
    </>
  );
}

function EditNote(props: {
  note: Note | null;
  instruction: boolean;
  onClose: () => void;
  onSaved: (note: Note) => void;
  onDeleted: (id: string) => void;
}) {
  const { note, instruction, onClose } = props;
  const name = instruction ? "instruction" : "note";
  const [kind, setKind] = useState<NoteKind>(note?.kind ?? (instruction ? "instruction" : "goal"));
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
    <Sheet
      title={note ? `Edit ${name}` : `Add ${instruction ? "an" : "a"} ${name}`}
      onClose={onClose}
    >
      <form className="form" onSubmit={save}>
        <label>
          {instruction ? "What should your trainer do?" : "What should your trainer know?"}
          <textarea
            className="field"
            rows={3}
            maxLength={300}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {!instruction && (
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
        )}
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
          label={`Delete ${name}`}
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
