// Stand-in for the Claude Code CLI: prints the stream-json events of one turn.
// FAKE_CLAUDE_MODE selects the outcome; FAKE_CLAUDE_LOG receives the arguments and prompt.
import { appendFileSync } from "node:fs";

const prompt = await new Response(Bun.stdin.stream()).text();
const args = process.argv.slice(2);
if (process.env.FAKE_CLAUDE_LOG)
  appendFileSync(
    process.env.FAKE_CLAUDE_LOG,
    `${JSON.stringify({ args, prompt, inherited: process.env.CLAUDE_CODE_SESSION_ID ?? null })}\n`,
  );
const mode = process.env.FAKE_CLAUDE_MODE ?? "reply";
const session = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : "session-1";

emit({ type: "system", subtype: "init", session_id: session, permissionMode: "auto" });
if (mode === "crash") {
  console.error("fake crash");
  process.exit(3);
}
if (mode === "hang") await new Promise(() => {});
// Pause between events, as the real CLI does, so the daemon reports each one separately.
await Bun.sleep(30);
emit({
  type: "stream_event",
  event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } },
});
await Bun.sleep(30);
emit({
  type: "stream_event",
  event: { type: "content_block_delta", delta: { type: "text_delta", text: "lo" } },
});
await Bun.sleep(30);
emit({
  type: "assistant",
  message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "src/a.ts" } }] },
});
emit({ type: "assistant", message: { content: [{ type: "text", text: `Hello: ${prompt}` }] } });
if (mode === "error")
  emit({ type: "result", is_error: true, session_id: session, result: "Failed to authenticate" });
else
  emit({
    type: "result",
    is_error: false,
    session_id: session,
    result: "done",
    permission_denials: mode === "denied" ? [{ tool_name: "Bash" }] : [],
  });

/** Print one stream-json event line. */
function emit(event: unknown) {
  console.log(JSON.stringify(event));
}
