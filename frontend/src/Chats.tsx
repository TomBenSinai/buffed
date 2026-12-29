import { useEffect, useRef, useState } from "react";
import { api, type ApiError, type ChatSummary } from "./api";
import { CloseIcon, TrashIcon } from "./icons";

interface Props {
  currentId: string;
  onOpen: (id: string) => void;
  onDeleted: (id: string) => void;
  onClose: () => void;
}

const when = (iso: string) =>
  new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

export function Chats({ currentId, onOpen, onDeleted, onClose }: Props) {
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    dialog.current?.showModal?.();
    api<ChatSummary[]>("GET", "/chats")
      .then(setChats)
      .catch((error: ApiError) => setProblem(error.message));
  }, []);

  const remove = async (id: string) => {
    try {
      await api("DELETE", `/chats/${id}`);
      setChats((all) => all?.filter((c) => c.id !== id) ?? null);
      onDeleted(id);
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="chats"
      aria-label="Past chats"
      onClose={onClose}
      onClick={(e) => e.target === dialog.current && onClose()}
    >
      <div className="chats-body">
        <header>
          <h2>Past chats</h2>
          <button className="bare" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </header>
        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}
        {chats?.length === 0 && <p className="aside">Your chats will show up here.</p>}
        <ul>
          {chats?.map((chat) => (
            <li key={chat.id} className={chat.id === currentId ? "current" : ""}>
              {confirming === chat.id ? (
                <div className="confirm">
                  <span>Delete this chat?</span>
                  <button className="small" onClick={() => setConfirming(null)}>
                    Keep
                  </button>
                  <button className="small danger" onClick={() => void remove(chat.id)}>
                    Delete
                  </button>
                </div>
              ) : (
                <>
                  <button className="open" onClick={() => onOpen(chat.id)}>
                    <span>{chat.title}</span>
                    <time dateTime={chat.updated_at}>{when(chat.updated_at)}</time>
                  </button>
                  <button
                    className="bare"
                    onClick={() => setConfirming(chat.id)}
                    aria-label={`Delete ${chat.title}`}
                  >
                    <TrashIcon />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
