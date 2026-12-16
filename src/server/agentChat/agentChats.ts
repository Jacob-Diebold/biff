import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Storage } from "../database/storage";
import { runCommand, type RunCommand } from "../daemon/commands";
import { queryReviewByAlias } from "../reviews/reviewStore";
import { queryWorkingCopies, queryWorkingCopyById } from "../workingCopies/workingCopyStore";
import { prAlias, reviewAlias } from "../../shared/reviewAlias";
import type { ChatMessage, ChatState, ChatUpdate } from "../../shared/agentChat";
import type { PullRequestRef } from "../trpc/refs";
import {
  insertChatMessage,
  queryChat,
  queryChatMessages,
  storeChatReset,
  updateChatSession,
  upsertChat,
} from "./agentChatStore";
import { runClaude, toolSummary, type ClaudeEvent, type ClaudeRun } from "./claudeCode";

/** The review a chat belongs to: a working copy, or a PR. */
export type ChatScope = { workingCopy: string } | PullRequestRef;

/** Where a turn runs, and what Claude Code is told about the review. */
export interface ChatTarget {
  cwd: string;
  systemPrompt: string;
}

interface Running {
  chat: number;
  run?: ClaudeRun;
  partial: string;
  stopped: boolean;
  finished: boolean;
}

type Listener = (kind: "state" | "partial") => void;

/**
 * Claude Code conversations attached to a working copy or a PR.
 *
 * Each user message runs one headless Claude Code turn; later turns resume the same Claude Code
 * session. Messages are stored, so a reload or a reopened panel shows the conversation, and a turn
 * keeps running when the panel closes.
 */
export class AgentChats {
  private running = new Map<string, Running>();
  private listeners = new Map<string, Set<Listener>>();

  constructor(
    private storage: Storage,
    /** Where PR chats without a local clone run, one directory per PR. */
    private scratch: string,
    private command?: string[],
    private run: RunCommand = runCommand,
  ) {}

  /** The stored conversation, with the text streamed so far. */
  state(scope: ChatScope): ChatState {
    const key = chatKey(scope);
    const chat = queryChat(this.storage.db, key);
    const running = this.running.get(key);
    return {
      model: chat?.model ?? "",
      ...(chat?.permission_mode ? { permissionMode: chat.permission_mode } : {}),
      running: Boolean(running),
      partial: running?.partial ?? "",
      messages: chat ? queryChatMessages(this.storage.db, chat.id) : [],
    };
  }

  /**
   * The state now, then the state after each stored change and the streamed text after each delta.
   *
   * Notifications that arrive while the consumer is busy are combined into one update.
   */
  async *updates(scope: ChatScope, signal: AbortSignal): AsyncGenerator<ChatUpdate> {
    const key = chatKey(scope);
    const pending = new Set<"state" | "partial">();
    let wake: (() => void) | undefined;
    const unsubscribe = this.subscribe(key, (kind) => {
      pending.add(kind);
      wake?.();
    });
    function abort() {
      wake?.();
    }
    signal.addEventListener("abort", abort);
    try {
      yield this.state(scope);
      while (!signal.aborted) {
        if (!pending.size) {
          await new Promise<void>((resolve) => (wake = resolve));
          wake = undefined;
          continue;
        }
        // The whole state includes the streamed text, so it covers a pending partial.
        const state = pending.has("state");
        pending.clear();
        yield state ? this.state(scope) : { partial: this.running.get(key)?.partial ?? "" };
      }
    } finally {
      unsubscribe();
      signal.removeEventListener("abort", abort);
    }
  }

  /** Store the user's message, then start Claude Code; the reply arrives through `updates`. */
  async send(
    scope: ChatScope,
    text: string,
    options: { model?: string; context?: string } = {},
  ): Promise<ChatState> {
    const key = chatKey(scope);
    if (this.running.has(key))
      throw new Error("Claude is still responding. Stop it before sending another message.");
    const db = this.storage.db;

    const model = options.model ?? "";
    const chat = upsertChat(db, key, model, Date.now());
    insertChatMessage(db, chat.id, "user", text, options.context, Date.now());
    // Mark the turn running before the await, so a second send is rejected.
    const state: Running = { chat: chat.id, partial: "", stopped: false, finished: false };
    this.running.set(key, state);
    this.notify(key, "state");

    try {
      const target = await this.target(scope);
      if (this.running.get(key) !== state) return this.state(scope);
      state.run = runClaude({
        command: this.command,
        cwd: target.cwd,
        model: model || undefined,
        resume: chat.claude_session_id ?? undefined,
        systemPrompt: target.systemPrompt,
        prompt: options.context ? `${options.context}\n\n${text}` : text,
        onEvent: (event) => this.accept(key, chat.id, state, event),
      });
    } catch (cause) {
      this.running.delete(key);
      const message = cause instanceof Error ? cause.message : String(cause);
      this.append(
        chat.id,
        "error",
        `Could not start Claude Code: ${message}. Install the claude CLI or set BIFF_CLAUDE_BIN.`,
      );
      this.notify(key, "state");
      return this.state(scope);
    }

    void state.run.exited.then((exit) => {
      if (this.running.get(key) !== state) return;
      this.running.delete(key);
      if (state.stopped) this.append(chat.id, "note", "Stopped.");
      // A turn that ended without a result event exited abnormally; stderr holds the only explanation.
      else if (!state.finished)
        this.append(
          chat.id,
          "error",
          exit.stderr || `Claude Code exited with status ${exit.code} before finishing.`,
        );
      this.notify(key, "state");
    });
    return this.state(scope);
  }

  /** Kill the running turn; text already received stays in the conversation. */
  stop(scope: ChatScope): ChatState {
    const state = this.running.get(chatKey(scope));
    if (state) {
      state.stopped = true;
      state.run?.kill();
    }
    return this.state(scope);
  }

  /** Delete the stored messages and forget the Claude Code session, so the next message starts a new one. */
  reset(scope: ChatScope): ChatState {
    const key = chatKey(scope);
    const state = this.running.get(key);
    if (state) {
      this.running.delete(key);
      state.run?.kill();
    }
    const chat = queryChat(this.storage.db, key);
    if (chat) storeChatReset(this.storage.db, chat.id, Date.now());
    this.notify(key, "state");
    return this.state(scope);
  }

  /** Kill every running turn, so no Claude Code process outlives the daemon. */
  stopAll(): void {
    // The database closes next, so the note is written now and the exit handlers find no turn.
    for (const state of this.running.values()) {
      state.run?.kill();
      this.append(state.chat, "note", "Stopped when Biff shut down.");
    }
    this.running.clear();
  }

  /**
   * Choose where Claude Code runs, and tell it what the reader is reviewing.
   *
   * A PR chat runs in a registered clone of the PR's repository: the working copy linked to the
   * PR's review, or else one whose Git remote names the repository. Without one, it runs in an
   * empty scratch directory and reads the PR through `gh`.
   */
  async target(scope: ChatScope): Promise<ChatTarget> {
    if ("workingCopy" in scope) {
      const workingCopy = queryWorkingCopyById(this.storage.db, scope.workingCopy);
      if (!workingCopy) throw new Error("Working copy not found. Add it from the dashboard.");
      return {
        cwd: workingCopy.path,
        systemPrompt: `You were started from Biff, a diff review tool. The user is reviewing the working-copy changes of the repository in ${workingCopy.path} and may ask you to explain or change that code. A message can begin with the file and line they have focused.`,
      };
    }

    const clone = await this.clonePath(scope);
    const cwd = clone ?? join(this.scratch, scope.repo, String(scope.number));
    if (!clone) await mkdir(cwd, { recursive: true });
    const pr = `${scope.number} --repo ${scope.repo}`;
    return {
      cwd,
      systemPrompt: [
        `You were started from Biff, a diff review tool. The user is reviewing GitHub pull request https://github.com/${scope.repo}/pull/${scope.number} and will ask questions about it.`,
        `Read the pull request with \`gh pr view ${pr}\` and \`gh pr diff ${pr}\`.`,
        clone
          ? "The current directory is the user's own clone of that repository. Its checked-out branch may not be the pull request's branch. Do not switch branches or modify files there unless the user asks."
          : "No local clone of the repository is registered with Biff; the current directory is an empty scratch directory. Read file contents through `gh api` when the diff is not enough.",
        "Do not post comments, reviews, or any other change to GitHub unless the user explicitly asks.",
        "A message can begin with the file and line the user has focused.",
      ].join(" "),
    };
  }

  /** The path of a registered working copy cloned from the PR's repository, if any. */
  private async clonePath(pr: PullRequestRef): Promise<string | undefined> {
    const db = this.storage.db;
    const linked = queryReviewByAlias(db, reviewAlias(pr))?.local?.workingCopy;
    const linkedPath = linked && queryWorkingCopyById(db, linked)?.path;
    if (linkedPath) return linkedPath;

    // I.e. `origin git@github.com:acme/widgets.git (fetch)` names `acme/widgets`.
    const remote = new RegExp(
      `github\\.com[:/]${pr.repo.replace(/[.]/g, "\\.")}(?:\\.git)?\\s`,
      "i",
    );
    for (const workingCopy of queryWorkingCopies(db)) {
      const remotes = await this.run(["git", "remote", "-v"], { cwd: workingCopy.path }).catch(
        () => "",
      );
      if (remote.test(remotes)) return workingCopy.path;
    }
  }

  private accept(key: string, chat: number, state: Running, event: ClaudeEvent) {
    if (this.running.get(key) !== state) return;
    const db = this.storage.db;

    // The first event names the session, which later turns resume.
    if (event.type === "system" && event.subtype === "init") {
      updateChatSession(db, chat, event.session_id, event.permissionMode, Date.now());
      this.notify(key, "state");
      return;
    }

    if (event.type === "stream_event") {
      const delta = event.event?.type === "content_block_delta" ? event.event.delta : undefined;
      if (delta?.type === "text_delta" && delta.text) {
        state.partial += delta.text;
        this.notify(key, "partial");
      }
      return;
    }

    if (event.type === "assistant") {
      const content = event.message?.content;
      const blocks =
        typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
      for (const block of blocks) {
        if (block.type === "text" && block.text?.trim()) this.append(chat, "assistant", block.text);
        else if (block.type === "tool_use" && "name" in block && block.name)
          this.append(chat, "tool", block.name, toolSummary(block.input));
      }
      // The complete message replaces the text streamed so far.
      state.partial = "";
      this.notify(key, "state");
      return;
    }

    if (event.type === "result") {
      state.finished = true;
      updateChatSession(db, chat, event.session_id, undefined, Date.now());
      const denied = [
        ...new Set((event.permission_denials ?? []).map((denial) => denial.tool_name)),
      ].filter(Boolean);
      if (denied.length)
        this.append(chat, "note", `Claude Code's permission mode denied: ${denied.join(", ")}.`);
      if (event.is_error)
        this.append(chat, "error", event.result || "Claude Code reported an error.");
      state.partial = "";
      this.notify(key, "state");
    }
  }

  private subscribe(key: string, listener: Listener): () => void {
    const listeners = this.listeners.get(key) ?? new Set<Listener>();
    this.listeners.set(key, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(key);
    };
  }

  private append(chat: number, role: ChatMessage["role"], body: string, detail?: string) {
    insertChatMessage(this.storage.db, chat, role, body, detail, Date.now());
  }

  private notify(key: string, kind: "state" | "partial") {
    for (const listener of this.listeners.get(key) ?? []) listener(kind);
  }
}

/**
 * The stored key for a chat's scope.
 *
 * I.e. `workspace:<id>` or `pr:acme/widgets/12`. Working-copy chats use `workspace:`, the name
 * working copies had when chats were first stored.
 */
function chatKey(scope: ChatScope): string {
  return "workingCopy" in scope
    ? `workspace:${scope.workingCopy}`
    : `pr:${prAlias(scope.repo, scope.number)}`;
}
