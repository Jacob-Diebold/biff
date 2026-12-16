/** One JSON object per line from `claude --output-format stream-json`. */
export interface ClaudeEvent {
  type: string;
  subtype?: string;
  session_id?: string;
  model?: string;
  permissionMode?: string;
  is_error?: boolean;
  result?: string;
  permission_denials?: { tool_name?: string }[];
  message?: { content?: ClaudeBlock[] | string };
  event?: { type?: string; delta?: { type?: string; text?: string } };
}

/** One content block of an assistant message. */
export interface ClaudeBlock {
  type: string;
  text?: string;
  name?: string;
  input?: Record<string, unknown>;
}

export interface ClaudeRunOptions {
  /** Executable and leading arguments; tests substitute a script. */
  command?: string[];
  cwd: string;
  prompt: string;
  model?: string;
  /** Claude Code session ID of an earlier run to continue. */
  resume?: string;
  systemPrompt?: string;
  onEvent(event: ClaudeEvent): void;
}

/** A started turn: `exited` settles when the process exits, and `kill` ends it early. */
export interface ClaudeRun {
  exited: Promise<{ code: number; stderr: string }>;
  kill(): void;
}

/** The Claude Code CLI, or `BIFF_CLAUDE_BIN` when it is installed elsewhere. */
export function claudeCommand(): string[] {
  return [process.env.BIFF_CLAUDE_BIN || "claude"];
}

/**
 * Run one headless Claude Code turn in `cwd` and report its stream events.
 *
 * The permission mode is always `auto`: Claude Code's classifier decides which tool calls run
 * without a prompt, and there is no terminal to answer one.
 */
export function runClaude(options: ClaudeRunOptions): ClaudeRun {
  const args = [
    ...(options.command ?? claudeCommand()),
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode",
    "auto",
    ...(options.model ? ["--model", options.model] : []),
    ...(options.resume ? ["--resume", options.resume] : []),
    ...(options.systemPrompt ? ["--append-system-prompt", options.systemPrompt] : []),
  ];

  // The prompt goes through stdin so text beginning with "-" is never parsed as an option.
  const child = Bun.spawn(args, {
    cwd: options.cwd,
    env: claudeEnvironment(),
    stdin: new TextEncoder().encode(options.prompt),
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderr = new Response(child.stderr).text();
  const stdout = (async () => {
    const decoder = new TextDecoder();
    let buffered = "";
    for await (const chunk of child.stdout) {
      buffered += decoder.decode(chunk, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) emit(line);
    }
    emit(buffered);
  })();

  return {
    exited: (async () => {
      await stdout.catch(() => {});
      return { code: await child.exited, stderr: (await stderr.catch(() => "")).trim() };
    })(),
    kill: () => child.kill(),
  };

  /** Non-JSON lines are CLI warnings, not events. */
  function emit(line: string) {
    if (!line.trim()) return;
    let event: ClaudeEvent;
    try {
      event = JSON.parse(line) as ClaudeEvent;
    } catch {
      return;
    }
    if (event && typeof event === "object" && typeof event.type === "string")
      options.onEvent(event);
  }
}

/**
 * The daemon can be started from inside a Claude session (the `/biff` skill runs the CLI).
 * That session's own variables would make the spawned CLI act as its child, so they are removed.
 */
export function claudeEnvironment(
  env: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (
      /^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|CLAUDE_PID$|CLAUDE_EFFORT$|CLAUDE_PREVIEW_)/.test(
        key,
      )
    )
      continue;
    result[key] = value;
  }
  return result;
}

/** One line describing a tool call, such as the command or the file it touches. */
export function toolSummary(input: Record<string, unknown> = {}): string {
  const first = [
    input.command,
    input.file_path,
    input.path,
    input.pattern,
    input.url,
    input.query,
    input.description,
    input.prompt,
  ].find((value) => typeof value === "string" && value) as string | undefined;
  const text = first ?? (Object.keys(input).length ? JSON.stringify(input) : "");
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}
