import { useEffect } from "react";
import type { ClaudeStatus } from "./api";
import { MessageView } from "./MessageView";
import type { Workout } from "./training";
import { useChat } from "./useChat";

const nothing = () => {};

interface Props {
  workout: Workout;
  /** Ask by itself: the workout has just been finished. */
  auto: boolean;
  status: ClaudeStatus | null;
  onReply: () => void;
  onTrain: () => void;
}

/** The trainer's review. It is a normal chat that has the same id as the workout. */
export function Review({ workout, auto, status, onReply, onTrain }: Props) {
  const chat = useChat(workout.id, false, nothing);
  const { missing, messages, send } = chat;
  const ready = status?.state === "ready";
  const unasked = missing && messages.length === 0;
  const question = messages.find((m) => m.role === "user");
  const unsent = question?.status === "unsent" ? question : null;
  const replies = messages.filter((m) => m.role === "trainer");
  const reply = replies.find((m) => m.status === "complete") ?? replies.at(-1);
  const text = `Review my workout: ${workout.title}`;

  useEffect(() => {
    if (auto && ready && unasked) void send(text);
  }, [auto, ready, unasked, send, text]);

  if (chat.loading || (unasked && !ready)) return null;
  return (
    <section className="review">
      <h2>Trainer's review</h2>
      {(unasked || unsent) && (
        <button className="small" onClick={() => void send(text, unsent?.id)}>
          {unsent ? "Try again" : "Ask for a review"}
        </button>
      )}
      {question?.status === "sending" && <span className="spinner" aria-label="Asking" />}
      {reply && (
        <MessageView
          message={reply}
          newestWorkout={null}
          onRetry={reply.status === "failed" && !chat.running ? () => void send(text) : null}
          onTrain={onTrain}
          onSettle={chat.settle}
        />
      )}
      {chat.problem && !unasked && <p className="problem">{chat.problem}</p>}
      {reply?.status === "complete" && (
        <button className="small" onClick={onReply}>
          Reply
        </button>
      )}
    </section>
  );
}
