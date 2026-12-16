import { type } from "arktype";
import { procedure, router, stopSignal } from "../trpc/init";
import { PullRequestRef } from "../trpc/refs";
import type { ChatState, ChatUpdate } from "../../shared/agentChat";

/** A working copy by its registered ID, or a PR. */
const ChatScope = type({ workingCopy: /^[\w-]{1,64}$/ }).or(PullRequestRef);

/**
 * Claude Code chats beside a review.
 *
 * The browser sends messages and follows `updates`; each message runs one headless Claude Code
 * turn in the review's repository.
 */
export const agentChatRouter = router({
  /** The conversation now, then after each change, with streamed text in between. */
  updates: procedure
    .input(type({ scope: ChatScope }))
    .subscription(async function* (options): AsyncGenerator<ChatUpdate> {
      const signal = stopSignal(options);
      yield* options.ctx.services.agentChats.updates(options.input.scope, signal);
      // End the stream without tRPC's "return" event, so the browser reconnects; see `discussionUpdates`.
      signal.throwIfAborted();
    }),

  /**
   * Store the message and start a turn. `context` names the line the reader has focused.
   *
   * Rejects a message while a turn is still running.
   */
  send: procedure
    .input(
      type({
        scope: ChatScope,
        text: "string.nonblank <= 65000",
        model: /^[\w.:[\]-]{0,100}$/,
        "context?": "string <= 1000",
      }),
    )
    .mutation((options): Promise<ChatState> => {
      const input = options.input;
      return options.ctx.services.agentChats.send(input.scope, input.text, {
        model: input.model,
        context: input.context,
      });
    }),

  /** Kill the running turn. */
  stop: procedure
    .input(type({ scope: ChatScope }))
    .mutation((options): ChatState => options.ctx.services.agentChats.stop(options.input.scope)),

  /** Delete the conversation, so the next message starts a new Claude Code session. */
  reset: procedure
    .input(type({ scope: ChatScope }))
    .mutation((options): ChatState => options.ctx.services.agentChats.reset(options.input.scope)),
});
