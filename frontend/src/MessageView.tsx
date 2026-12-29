import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { type Block, formatReset, type Message, type TrainerError } from "./api";
import { CheckIcon, CloseIcon } from "./icons";
import { messageText } from "./useChat";

const TOOL_LABELS: Record<string, [running: string, done: string]> = {
  get_trainer_context: ["Checking your training profile", "Checked your training profile"],
};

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

interface Props {
  message: Message;
  onRetry: (() => void) | null;
}

export const MessageView = memo(function MessageView({ message, onRetry }: Props) {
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
  const last = message.blocks[message.blocks.length - 1];
  const waiting =
    message.status === "streaming" &&
    (!last || (last.type === "tool" ? last.status !== "running" : !last.text));
  return (
    <div className="message trainer">
      {message.blocks.map((block, i) =>
        block.type === "tool" ? (
          <ToolLine key={block.id} block={block} />
        ) : (
          block.text && <TextBlock key={i} text={block.text} />
        ),
      )}
      {waiting && (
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
