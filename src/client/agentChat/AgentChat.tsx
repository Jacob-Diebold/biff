import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { chatModels, type ChatMessage, type ChatState } from "../../shared/agentChat";
import type { ChatScope } from "../../server/agentChat/agentChats";
import { eventKeys } from "../app/keymap";
import { registerShortcuts, type Shortcut } from "../app/shortcuts";
import { focusedReviewLine, subscribeFocusedLine } from "../navigation/useReviewNavigation";
import { subscribeAgentChat } from "../resources/resourceEvents";
import { trpc } from "../resources/trpc";
import { Markdown } from "../ui/Markdown";
import { ModalHeader } from "../ui/ModalHeader";

export const chatShortcuts: Shortcut[] = [
  { keys: "Mod+l", description: "Open or close agent chat" },
];
const panelShortcuts: Shortcut[] = [
  { keys: "Enter", description: "Send message" },
  { keys: "Shift+Enter", description: "New line" },
  ...chatShortcuts,
  { keys: "Escape", description: "Close agent chat" },
];
const modelKey = "biff:chat-model";
// Unsent text survives closing the panel and moving between reviews.
const drafts = new Map<string, string>();

/**
 * Own the Claude Code chat panel for one working copy or PR.
 *
 * The conversation and any running turn live in the daemon, so closing the panel or reloading
 * does not end them. Without a `scope`, there is no chat and Mod+L does nothing.
 */
export function useAgentChat(
  scope: ChatScope | undefined,
  onTurnFinished?: () => void,
): { open: boolean; toggle(): void; panel: ReactNode } {
  const [open, setOpen] = useState(false);
  const available = Boolean(scope);

  // Mod+L also closes the panel while its text field has focus, so it skips the typing check.
  useEffect(() => {
    if (!available) return;
    return registerShortcuts(chatShortcuts, (event) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (eventKeys(event) !== chatShortcuts[0].keys) return;
      event.preventDefault();
      setOpen((value) => !value);
    });
  }, [available]);

  return {
    open: open && available,
    toggle: () => setOpen((value) => !value),
    panel:
      open && scope ? (
        <AgentChatPanel
          scope={scope}
          onClose={() => setOpen(false)}
          onTurnFinished={onTurnFinished}
        />
      ) : null,
  };
}

/** The Model picker: aliases cover the current model families, and any other model ID can be typed. */
function ChatModelSelect(props: { model: string; onChange(value: string): void }) {
  const custom = !chatModels.some((entry) => entry.value === props.model);
  return (
    <>
      <label>
        Model{" "}
        <select
          aria-label="Model"
          value={custom ? "custom" : props.model}
          onChange={(event) =>
            props.onChange(event.target.value === "custom" ? "claude-" : event.target.value)
          }
        >
          {chatModels.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ))}
          <option value="custom">Other model ID…</option>
        </select>
      </label>
      {custom && (
        <input
          aria-label="Model ID"
          value={props.model}
          placeholder="claude-…"
          onChange={(event) => props.onChange(event.target.value)}
        />
      )}
    </>
  );
}

/**
 * The open panel: the conversation, the composer, and the model picker.
 *
 * The composer keeps its text until the daemon has stored the message. When a turn ends, the
 * owner reloads the diff, because the agent may have edited files.
 */
function AgentChatPanel(props: { scope: ChatScope; onClose(): void; onTurnFinished?: () => void }) {
  const draftKey = JSON.stringify(props.scope);
  const [state, setState] = useState<ChatState>();
  const [partial, setPartial] = useState("");
  const [connection, setConnection] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [text, setText] = useState(() => drafts.get(draftKey) ?? "");
  const [model, chooseModel] = useChatModel();
  const [includeFocus, setIncludeFocus] = useState(true);
  const focus = useSyncExternalStore(subscribeFocusedLine, focusedReviewLine);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const wasRunning = useRef(false);
  const pinned = useRef(true);
  const finished = useRef(props.onTurnFinished);
  finished.current = props.onTurnFinished;

  // Follow the daemon's conversation; a reconnect receives the whole state again.
  useEffect(
    () =>
      subscribeAgentChat(
        props.scope,
        (update) => {
          setConnection("");
          if ("messages" in update) setState(update);
          setPartial(update.partial);
        },
        () => setConnection("Chat connection interrupted. Reconnecting…"),
      ),
    [draftKey],
  );

  // Focus the composer, and return focus to the review when the panel closes.
  useEffect(() => {
    const previous = document.activeElement;
    input.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    drafts.set(draftKey, text);
  }, [draftKey, text]);

  useEffect(() => {
    if (wasRunning.current && state && !state.running) finished.current?.();
    wasRunning.current = Boolean(state?.running);
  }, [state?.running]);

  // Follow new output unless the reader scrolled up to read earlier messages.
  useLayoutEffect(() => {
    if (pinned.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [state, partial]);

  /** Send the composer's text; it stays in the field until the daemon has stored the message. */
  async function send() {
    const body = text.trim();
    if (!body || sending || state?.running) return;
    setSending(true);
    setError("");
    try {
      const context =
        includeFocus && focus
          ? `Focused in Biff: ${focus.path}:${focus.line}${focus.side === "LEFT" ? " (a deleted line, numbered in the old file)" : ""}`
          : undefined;
      setState(
        await trpc.agentChat.send.mutate({
          scope: props.scope,
          text: body,
          model: model.trim(),
          context,
        }),
      );
      setText("");
      pinned.current = true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(false);
    }
  }

  /** Stop the running turn, or delete the conversation. */
  async function command(action: "stop" | "reset") {
    setError("");
    try {
      setState(await trpc.agentChat[action].mutate({ scope: props.scope }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <aside
      className="agent-chat"
      data-modal-scope
      aria-label="Agent chat"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        props.onClose();
      }}
    >
      <ModalHeader
        title="Claude Code"
        closeLabel="Close agent chat"
        onClose={props.onClose}
        shortcuts={panelShortcuts}
        activity={false}
        actions={
          <button
            type="button"
            disabled={!state?.messages.length && !state?.running}
            title="Delete this conversation and start a new Claude Code session"
            onClick={() => void command("reset")}
          >
            New chat
          </button>
        }
      />
      <div className="agent-chat-settings">
        <ChatModelSelect model={model} onChange={chooseModel} />
        <span className="muted" title="Claude Code decides which tool calls run without asking">
          Permissions: {state?.permissionMode ?? "auto"}
        </span>
      </div>
      <div
        className="agent-chat-log"
        ref={log}
        role="log"
        aria-label="Conversation"
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
        }}
      >
        {state && !state.messages.length && !state.running && (
          <p className="muted">
            Ask about these changes, or ask Claude Code to edit them. Messages run in this review's
            repository.
          </p>
        )}
        {state?.messages.map((message) => (
          <Message key={message.id} message={message} />
        ))}
        {partial && <Markdown body={partial} className="agent-chat-assistant" />}
        {state?.running && (
          <p className="agent-chat-running" role="status">
            Claude Code is working…{" "}
            <button type="button" onClick={() => void command("stop")}>
              Stop
            </button>
          </p>
        )}
      </div>
      {(error || connection) && (
        <p className="agent-chat-error" role="alert">
          {error || connection}
        </p>
      )}
      <form
        className="agent-chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={input}
          aria-label="Message"
          value={text}
          placeholder="Message Claude Code"
          rows={3}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
        />
        <div className="agent-chat-actions">
          {focus ? (
            <label
              className="agent-chat-focus"
              title="Send the focused file and line with the message"
            >
              <input
                type="checkbox"
                checked={includeFocus}
                onChange={(event) => setIncludeFocus(event.target.checked)}
              />
              <code>
                {focus.path.split("/").at(-1)}:{focus.line}
              </code>
            </label>
          ) : (
            <span />
          )}
          <button
            type="submit"
            className="primary"
            disabled={!text.trim() || sending || Boolean(state?.running)}
          >
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
      </form>
    </aside>
  );
}

/** One stored line of the conversation. */
function Message(props: { message: ChatMessage }) {
  const message = props.message;
  if (message.role === "assistant")
    return <Markdown body={message.body} className="agent-chat-assistant" />;
  if (message.role === "tool")
    return (
      <p className="agent-chat-tool">
        <strong>{message.body}</strong>
        {message.detail ? (
          <>
            {" "}
            <code>{message.detail}</code>
          </>
        ) : null}
      </p>
    );
  if (message.role === "user")
    return (
      <div className="agent-chat-user">
        {message.body}
        {message.detail && <span className="muted">{message.detail}</span>}
      </div>
    );
  return (
    <p
      className={message.role === "error" ? "agent-chat-error" : "agent-chat-note muted"}
      role={message.role === "error" ? "alert" : undefined}
    >
      {message.body}
    </p>
  );
}

/** The chosen model, remembered in this browser. */
function useChatModel(): [string, (value: string) => void] {
  const [model, setModel] = useState(() => {
    try {
      return localStorage.getItem(modelKey) ?? "";
    } catch {
      return "";
    }
  });
  return [
    model,
    (value) => {
      setModel(value);
      try {
        localStorage.setItem(modelKey, value);
      } catch {
        // The choice still applies until reload.
      }
    },
  ];
}
