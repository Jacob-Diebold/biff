import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Storage } from "../../../src/server/database/storage";
import { AgentChats, type ChatScope } from "../../../src/server/agentChat/agentChats";
import { claudeEnvironment } from "../../../src/server/agentChat/claudeCode";
import { upsertWorkingCopy } from "../../../src/server/workingCopies/workingCopyStore";
import type { ChatUpdate } from "../../../src/shared/agentChat";

const fake = ["bun", resolve(import.meta.dir, "../../fakes/fakeClaude.ts")];
const scope: ChatScope = { workingCopy: "w1" };

describe("agentChats", () => {
  let directory: string;
  let storage: Storage;
  let chats: AgentChats;
  let log: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "biff-chat-"));
    storage = new Storage(":memory:");
    upsertWorkingCopy(storage.db, { id: "w1", name: "w1", path: directory });
    chats = new AgentChats(storage, join(directory, "scratch"), fake);
    log = join(directory, "calls.jsonl");
    process.env.FAKE_CLAUDE_LOG = log;
    process.env.FAKE_CLAUDE_MODE = "reply";
  });
  afterEach(async () => {
    chats.stopAll();
    delete process.env.FAKE_CLAUDE_LOG;
    delete process.env.FAKE_CLAUDE_MODE;
    delete process.env.CLAUDE_CODE_SESSION_ID;
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  });

  /** Resolve when no turn is running. */
  async function finished() {
    while (chats.state(scope).running) await Bun.sleep(10);
  }

  /** The arguments of each Claude Code run. */
  async function calls() {
    return (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) => JSON.parse(line) as { args: string[]; prompt: string; inherited: string | null },
      );
  }

  /** The value after `flag` in a run's arguments. */
  function argument(args: string[], flag: string) {
    return args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
  }

  test("stores the user message, the tool call and the reply", async () => {
    // Given a working copy's chat
    // When the reader sends a message with the focused line
    await chats.send(scope, "explain this", { context: "Focused: src/a.ts:3" });
    await finished();
    // Then the conversation holds the message, the tool call and the reply
    expect(
      chats.state(scope).messages.map((message) => [message.role, message.body, message.detail]),
    ).toEqual([
      ["user", "explain this", "Focused: src/a.ts:3"],
      ["tool", "Edit", "src/a.ts"],
      ["assistant", "Hello: Focused: src/a.ts:3\n\nexplain this", undefined],
    ]);
  });

  test("runs Claude Code in auto permission mode with the chosen model", async () => {
    // Given a working copy's chat
    // When the reader sends a message with Opus chosen
    await chats.send(scope, "hi", { model: "opus" });
    await finished();
    // Then Claude Code runs with those options
    const [call] = await calls();
    expect(argument(call.args, "--permission-mode")).toBe("auto");
    expect(argument(call.args, "--model")).toBe("opus");
  });

  test("streams partial text before the complete message", async () => {
    // Given a reader following the chat
    const controller = new AbortController();
    const updates: ChatUpdate[] = [];
    const following = (async () => {
      for await (const update of chats.updates(scope, controller.signal)) updates.push(update);
    })();
    // When a turn streams its reply
    await chats.send(scope, "hi");
    await finished();
    controller.abort();
    await following;
    // Then the reader received the text as it streamed
    expect(updates.flatMap((update) => ("messages" in update ? [] : [update.partial]))).toEqual([
      "Hel",
      "Hello",
    ]);
  });

  test("a later message resumes the same Claude Code session", async () => {
    // Given a chat with one finished turn
    await chats.send(scope, "first");
    await finished();
    // When the reader sends another message
    await chats.send(scope, "second");
    await finished();
    // Then the second turn resumes the first turn's session
    expect(argument((await calls())[1].args, "--resume")).toBe("session-1");
  });

  test("rejects a second message while a turn is running", async () => {
    // Given a turn that is still running
    process.env.FAKE_CLAUDE_MODE = "hang";
    await chats.send(scope, "long task");
    // When the reader sends another message
    const second = chats.send(scope, "another");
    // Then it is rejected
    await expect(second).rejects.toThrow("Claude is still responding");
  });

  test("stop ends the running turn with a note", async () => {
    // Given a turn that is still running
    process.env.FAKE_CLAUDE_MODE = "hang";
    await chats.send(scope, "long task");
    // When the reader stops it
    chats.stop(scope);
    await finished();
    // Then the conversation ends with a note
    expect(chats.state(scope).messages.at(-1)).toMatchObject({ role: "note", body: "Stopped." });
  });

  test("reports an error result from Claude Code", async () => {
    // Given Claude Code that reports an error
    process.env.FAKE_CLAUDE_MODE = "error";
    // When the reader sends a message
    await chats.send(scope, "hi");
    await finished();
    // Then the conversation ends with the error
    expect(chats.state(scope).messages.at(-1)).toMatchObject({
      role: "error",
      body: "Failed to authenticate",
    });
  });

  test("reports stderr when Claude Code exits before finishing", async () => {
    // Given Claude Code that crashes
    process.env.FAKE_CLAUDE_MODE = "crash";
    // When the reader sends a message
    await chats.send(scope, "hi");
    await finished();
    // Then the conversation ends with its stderr
    expect(chats.state(scope).messages.at(-1)).toMatchObject({ role: "error", body: "fake crash" });
  });

  test("reports tools the permission mode denied", async () => {
    // Given Claude Code whose permission mode denies Bash
    process.env.FAKE_CLAUDE_MODE = "denied";
    // When the reader sends a message
    await chats.send(scope, "hi");
    await finished();
    // Then the conversation ends with a note naming the tool
    expect(chats.state(scope).messages.at(-1)).toMatchObject({
      role: "note",
      body: "Claude Code's permission mode denied: Bash.",
    });
  });

  test("reset starts a new Claude Code session", async () => {
    // Given a chat with one finished turn
    await chats.send(scope, "first");
    await finished();
    // When the reader resets it and sends another message
    chats.reset(scope);
    await chats.send(scope, "fresh");
    await finished();
    // Then the second turn does not resume the first session
    expect(argument((await calls())[1].args, "--resume")).toBeUndefined();
  });

  test("does not pass a parent Claude session's variables to the CLI", () => {
    // Given the daemon's environment inside a Claude session
    const env = {
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "x",
      CLAUDE_CONFIG_DIR: "/c",
      ANTHROPIC_API_KEY: "k",
      PATH: "/bin",
    };
    // When Biff builds the CLI's environment
    const result = claudeEnvironment(env);
    // Then the session's variables are removed and the rest are kept
    expect(result).toEqual({ CLAUDE_CONFIG_DIR: "/c", ANTHROPIC_API_KEY: "k", PATH: "/bin" });
  });

  test("a PR without a registered clone runs in a scratch directory", async () => {
    // Given no working copy whose remote names the PR's repository
    chats = new AgentChats(storage, join(directory, "scratch"), fake, async () => "");
    // When Biff chooses where the PR's chat runs
    const target = await chats.target({ repo: "acme/widgets", number: 12 });
    // Then it runs in the PR's scratch directory
    expect(target.cwd).toBe(join(directory, "scratch", "acme/widgets", "12"));
  });

  test("a PR runs in a registered working copy whose remote names its repository", async () => {
    // Given a working copy cloned from acme/widgets
    chats = new AgentChats(
      storage,
      join(directory, "scratch"),
      fake,
      async () => "origin\tgit@github.com:acme/widgets.git (fetch)\n",
    );
    // When Biff chooses where the PR's chat runs
    const target = await chats.target({ repo: "acme/widgets", number: 12 });
    // Then it runs in that working copy
    expect(target.cwd).toBe(directory);
  });
});
