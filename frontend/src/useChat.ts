import { useCallback, useEffect, useRef, useState } from "react";
import { chatSituation } from "./store";
import {
  api,
  ApiError,
  applyEvent,
  type Block,
  type Chat,
  type Message,
  type RunEvent,
} from "./api";

export type Notice = Extract<RunEvent, { type: "notice" }>;

export const messageText = (blocks: Block[]) =>
  blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");

/** One chat: its messages, the live reply, and recovery after the phone was locked. */
export function useChat(chatId: string, isNew: boolean, onActivity: () => void) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [loading, setLoading] = useState(!isNew);
  const [problem, setProblem] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const source = useRef<EventSource | null>(null);
  const exists = useRef(!isNew);
  const busy = useRef(false);

  const disconnect = useCallback(() => {
    source.current?.close();
    source.current = null;
  }, []);

  const reload = useCallback(async () => {
    disconnect();
    try {
      const chat = await api<Chat>("GET", `/chats/${chatId}`);
      setProblem(null);
      setMessages((current) => [
        ...chat.messages,
        // Keep messages that never reached the server.
        ...current.filter(
          (m) => m.status === "unsent" && !chat.messages.some((known) => known.id === m.id),
        ),
      ]);
      setRunId(chat.run_id);
      busy.current = chat.run_id !== null;
      if (chat.run_id) connect(chat.run_id);
    } catch (error) {
      if ((error as ApiError).status === 404) setMissing(true);
      setProblem((error as ApiError).message);
    } finally {
      setLoading(false);
    }
    // `connect` and `reload` call each other; both only depend on the chat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, disconnect]);

  const connect = useCallback(
    (id: string) => {
      disconnect();
      // The browser reconnects by itself and says which event it saw last.
      const events = new EventSource(`/api/runs/${id}/events`);
      source.current = events;
      events.onmessage = ({ data }) => {
        const event = JSON.parse(data) as RunEvent;
        if (event.type === "notice") setNotice(event);
        else if (event.type === "end") {
          disconnect();
          busy.current = false;
          setRunId(null);
          const final = event.message;
          if (final) setMessages((all) => all.map((m) => (m.id === final.id ? final : m)));
          onActivity();
        } else {
          setMessages((all) =>
            all.map((m) =>
              m.status === "streaming" ? { ...m, blocks: applyEvent(m.blocks, event) } : m,
            ),
          );
        }
      };
      events.onerror = () => {
        // CLOSED means the browser gave up, for example because the reply ended long ago.
        if (events.readyState === EventSource.CLOSED && source.current === events) void reload();
      };
    },
    [disconnect, onActivity, reload],
  );

  useEffect(() => {
    if (exists.current) void reload();
    // iOS freezes a hidden app and drops its connections, so start clean on return.
    const onVisible = () => {
      if (document.visibilityState === "visible" && exists.current && source.current) void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      disconnect();
    };
  }, [reload, disconnect]);

  const send = useCallback(
    async (text: string, id: string = crypto.randomUUID()) => {
      if (busy.current) return;
      busy.current = true;
      setProblem(null);
      setNotice(null);
      const message: Message = {
        id,
        role: "user",
        status: "sending",
        blocks: [{ type: "text", text }],
        error: null,
      };
      setMessages((all) => [...all.filter((m) => m.id !== id), message]);
      try {
        const sent = await api<{ run_id: string | null; reply_id: string }>(
          "POST",
          `/chats/${chatId}/messages`,
          { id, text, ...(await chatSituation()) },
        );
        exists.current = true;
        onActivity();
        if (!sent.run_id) return void reload();
        setMessages((all) => [
          ...all.map((m) => (m.id === id ? { ...m, status: "complete" as const } : m)),
          { id: sent.reply_id, role: "trainer", status: "streaming", blocks: [], error: null },
        ]);
        setRunId(sent.run_id);
        connect(sent.run_id);
      } catch (error) {
        busy.current = false;
        setMessages((all) => all.map((m) => (m.id === id ? { ...m, status: "unsent" } : m)));
        setProblem((error as ApiError).message);
      }
    },
    [chatId, connect, onActivity, reload],
  );

  /** Remember what the user answered to a suggestion, so it isn't asked again. */
  const settle = useCallback(
    async (cardId: string, answer: "applied" | "dismissed") => {
      setMessages((all) =>
        all.map((m) => ({
          ...m,
          blocks: m.blocks.map((b) =>
            b.type === "card" && b.card.kind === "change" && b.card.id === cardId
              ? { ...b, card: { ...b.card, state: answer } }
              : b,
          ),
        })),
      );
      // Without a connection it is asked again later, and a second OK changes nothing.
      await api("PUT", `/chats/${chatId}/cards/${cardId}`, { state: answer }).catch(() => {});
    },
    [chatId],
  );

  const stop = useCallback(async () => {
    if (!runId) return;
    try {
      await api("POST", `/runs/${runId}/stop`);
    } catch (error) {
      setProblem((error as ApiError).message);
    }
  }, [runId]);

  return { messages, loading, missing, problem, notice, running: runId !== null, send, settle, stop };
}
