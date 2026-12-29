import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { type Block, formatReset, type Message, type TrainerError } from "./api";
import { type CardActions, CardView } from "./Cards";
import { CheckIcon, CloseIcon } from "./icons";
import { messageText } from "./useChat";

const TOOL_LABELS: Record<string, [running: string, done: string]> = {
  get_trainer_context: ["Checking your training profile", "Checked your training profile"],
  search_exercises: ["Looking through the exercises", "Looked through the exercises"],
  get_exercise_history: ["Checking your past sets", "Checked your past sets"],
  get_personal_records: ["Checking your records", "Checked your records"],
  propose_workout: ["Building your workout", "Built your workout"],
  update_active_workout: ["Working out a change", "Suggested a change"],
  remember: ["Making a note", "Made a note"],
  update_memory: ["Updating a note", "Updated a note"],
  forget: ["Removing a note", "Removed a note"],
};

/** These show a card, which says more than a line about the tool. */
const CARD_TOOLS = new Set([
  "propose_workout",
  "update_active_workout",
  "remember",
  "update_memory",
  "forget",
]);

/** Leave out steps that say nothing new, such as a first try that Claude then corrected. */
export function visibleBlocks(blocks: Block[], streaming: boolean): Block[] {
  return blocks.filter((block, i) => {
    if (block.type === "text") return block.text !== "";
    if (block.type !== "tool") return true;
    if (blocks.slice(i + 1).some((b) => b.type === "tool" && b.name === block.name)) return false;
    if (block.status === "error") return !streaming;
    return block.status !== "ok" || !CARD_TOOLS.has(block.name);
  });
}

function ToolLine({ block }: { block: Extract<Block, { type: "tool" }> }) {
  const [running, done] = TOOL_LABELS[block.name] ?? ["Working", "Done"];
  if (block.status === "error") {
    return (
      <p className="tool">
        <CloseIcon /> {running} didn't work
      </p>
    );
  }
  return (
    <p className={`tool ${block.status}`}>
      {block.status === "ok" ? <CheckIcon /> : <span className="spinner" />}
      {block.status === "ok" ? done : running}
    </p>
  );
}

const TextBlock = memo(function TextBlock({ text }: { text: string }) {
  return (
    <div className="prose">
      <Markdown
        remarkPlugins={[remarkGfm]}
        disallowedElements={["img"]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});

export function errorText(error: TrainerError): string {
  switch (error.code) {
    case "signed_out":
      return `${error.message} Open Settings to see how to sign in again.`;
    case "usage_limit":
      return error.resets_at
        ? `${error.message} It resets ${formatReset(error.resets_at)}.`
        : `${error.message} Try again later.`;
    default:
      return error.message;
  }
}

interface Props extends CardActions {
  message: Message;
  /** Id of the last workout card in this chat. */
  newestWorkout: string | null;
  onRetry: (() => void) | null;
}

export const MessageView = memo(function MessageView(props: Props) {
  const { message, onRetry, newestWorkout, onTrain, onSettle } = props;
  if (message.role === "user") {
    return (
      <div className={`message user ${message.status}`}>
        <p className="bubble">{messageText(message.blocks)}</p>
        {message.status === "unsent" && onRetry && (
          <button className="link" onClick={onRetry}>
            Not sent. Tap to try again
          </button>
        )}
      </div>
    );
  }
  const streaming = message.status === "streaming";
  const blocks = visibleBlocks(message.blocks, streaming);
  const last = message.blocks[message.blocks.length - 1];
  const busy =
    last?.type === "tool" ? last.status === "running" : last?.type === "text" && last.text !== "";
  return (
    <div className="message trainer">
      {blocks.map((block, i) =>
        block.type === "tool" ? (
          <ToolLine key={block.id} block={block} />
        ) : block.type === "card" ? (
          <CardView
            key={block.card.id}
            card={block.card}
            newest={newestWorkout === null || block.card.id === newestWorkout}
            onTrain={onTrain}
            onSettle={onSettle}
          />
        ) : (
          <TextBlock key={i} text={block.text} />
        ),
      )}
      {streaming && !busy && (
        <p className="thinking" aria-label="The trainer is thinking">
          <span />
          <span />
          <span />
        </p>
      )}
      {message.status === "stopped" && <p className="aside">You stopped this reply.</p>}
      {message.error && (
        <div className="failure" role="alert">
          <p>{errorText(message.error)}</p>
          {onRetry && (
            <button className="small" onClick={onRetry}>
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
});
