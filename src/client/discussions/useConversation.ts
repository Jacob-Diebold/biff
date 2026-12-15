import type { Conversation, GitHubComment } from "../../shared/discussions/githubComments";
import { useResource, resourceLabel } from "../resources/resource";
import type { PullRequestRef } from "../../server/trpc/refs";
import { reviewAlias } from "../../shared/reviewAlias";
import { trpc } from "../resources/trpc";
import { useUndoOwner } from "../app/undo";

/** Refresh discussion without replacing an open thread or its composer with loading state. */
export function useConversation(pr: PullRequestRef) {
  const alias = reviewAlias(pr);
  const resource = useResource<Conversation>({
    key: `${alias}/conversation`,
    label: resourceLabel("Load GitHub comments", pr),
    cached: (signal, refresh) => trpc.pr.conversation.query({ pr, refresh }, { signal }),
  });
  // Owns the undo entries for resolving and reopening this PR's threads.
  const undoOwner = useUndoOwner();

  /** Show a comment GitHub just accepted, without waiting for the next read to include it. */
  function addComment(kind: "comments" | "inline", comment: GitHubComment) {
    resource.setData(
      (current) =>
        current && {
          ...current,
          [kind]: [...current[kind].filter((entry) => entry.id !== comment.id), comment],
        },
    );
  }

  return { ...resource, addComment, undoOwner };
}
