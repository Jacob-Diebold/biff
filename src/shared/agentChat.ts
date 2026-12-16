/** One stored line of an agent chat. */
export interface ChatMessage {
  id: number;
  /** `tool` is a tool call (body: tool name, detail: its target); `note` is a status line from Biff. */
  role: "user" | "assistant" | "tool" | "error" | "note";
  body: string;
  /** For `user`: the file and line that was focused when the message was sent. */
  detail?: string;
  createdAtMs: number;
}

/** A chat's conversation and whether Claude Code is answering. */
export interface ChatState {
  /** Model alias or ID passed to Claude Code; empty uses Claude Code's own default. */
  model: string;
  /** The permission mode Claude Code reported for the session, once it has started. */
  permissionMode?: string;
  running: boolean;
  /** Text of the assistant message currently being streamed. */
  partial: string;
  messages: ChatMessage[];
}

/** What the live stream sends: the whole state after a stored change, or only the streamed text. */
export type ChatUpdate = ChatState | { partial: string };

/** Aliases the Claude Code CLI resolves to the latest model of each family. */
export const chatModels = [
  { value: "", label: "Claude Code default" },
  { value: "fable", label: "Fable" },
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "haiku", label: "Haiku" },
];
