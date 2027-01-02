import { ChevronRight } from "lucide-react";
import { MarkdownRenderer } from "../MarkdownRenderer";
import type { ChatMessage } from "../../types";

type SessionMessage = NonNullable<ChatMessage["sessionMessage"]>;

function labelOf({ senderSessionId, recipientSessionId }: SessionMessage): string {
  if (senderSessionId && !recipientSessionId) return "Message from another session";
  if (recipientSessionId && !senderSessionId) return "Message to another session";
  return "Message between sessions";
}

/** The first line with words in it, without the marks of a heading, a quote or a list. */
function firstLineOf(content: string): string {
  const line = content.split("\n").find((text) => /[\p{L}\p{N}]/u.test(text)) ?? "";
  return line.replace(/^[\s#>*-]+/, "");
}

/**
 * What an agent and its subagent told each other. It is often a whole brief, and not addressed to
 * you, so the chat keeps one line of it, as it does for tool calls, and opens the rest in place.
 */
export function SessionMessageRow({ meta, content }: { meta: SessionMessage; content: string }) {
  return <MessageLine label={labelOf(meta)} content={content} />;
}

/** A message in one line, named by who it is from or for, that opens in place. */
export function MessageLine({ label, content }: { label: string; content: string }) {
  return (
    <div role="note" aria-label={label} className="w-full min-w-0 text-ui-sm">
      {content.trim() ? (
        <details className="group/session">
          <summary className="focus-ring -ml-1 flex h-7 w-fit max-w-full cursor-pointer list-none items-center gap-2 rounded-md pl-1 pr-2 text-fg-secondary transition-colors hover:bg-surface-hover [&::-webkit-details-marker]:hidden">
            <ChevronRight
              size={14}
              aria-hidden="true"
              className="shrink-0 text-fg-muted transition-transform group-open/session:rotate-90"
            />
            <span className="shrink-0">{label}</span>{" "}
            <span className="min-w-0 truncate text-fg-muted group-open/session:hidden">{firstLineOf(content)}</span>
          </summary>
          <div className="ml-[7px] mt-1 select-text border-l border-border pl-3.5 text-fg-secondary">
            <MarkdownRenderer content={content} />
          </div>
        </details>
      ) : (
        <p className="text-fg-muted">{label}</p>
      )}
    </div>
  );
}
