import { useState, type ReactNode } from "react";
import { ReviewProgressTarget } from "../progress/ReviewProgress";
import { useAgentChat } from "../agentChat/AgentChat";
import type { ChatScope } from "../../server/agentChat/agentChats";
import { BiffMenu, ReviewNavigation } from "./ShellNavigation";

/**
 * Lay out a review page: the toolbar with its title, progress, and actions, then the review itself.
 *
 * The viewer renders its progress ring into a toolbar slot that this page owns.
 * Until the review loads, the page shows that it is loading or that loading failed.
 */
export function ReviewPage(props: {
  title: ReactNode;
  /**
   * Shown left of the progress bar. The time's width grows as it ticks, so placing it on the far
   * side keeps the bar from shifting.
   */
  activeTime?: ReactNode;
  /** Shown before the actions, such as the linked local review. */
  status?: ReactNode;
  /** Shown after the status, such as panel buttons. */
  actions?: ReactNode;
  /** The review's Claude Code chat, which adds a Chat button and its side panel. */
  chat?: ChatScope;
  /** Called when a chat turn ends, so the page can reload files the agent edited. */
  onChatTurnFinished?(): void;
  loaded: boolean;
  loading: boolean;
  error?: string;
  children: ReactNode;
}) {
  const [reviewProgressTarget, setReviewProgressTarget] = useState<HTMLDivElement | null>(null);
  const chat = useAgentChat(props.chat, props.onChatTurnFinished);
  return (
    <ReviewProgressTarget.Provider value={reviewProgressTarget}>
      <section className={chat.open ? "review-page chat-open" : "review-page"}>
        <div className="source-toolbar">
          <BiffMenu />
          <div className="review-title">{props.title}</div>
          <div className="review-progress-group">
            {props.activeTime}
            <div className="review-progress-slot" ref={setReviewProgressTarget} />
          </div>
          <div className="review-toolbar-actions">
            {props.status}
            {props.actions}
            {props.chat && (
              <button
                type="button"
                aria-pressed={chat.open}
                title="Open or close Claude Code chat (Mod+L)"
                onClick={chat.toggle}
              >
                Chat
              </button>
            )}
          </div>
          <ReviewNavigation />
        </div>
        {!props.loaded && <LoadState loading={props.loading} error={props.error} />}
        {props.children}
        {chat.panel}
      </section>
    </ReviewProgressTarget.Provider>
  );
}

/** Explain why a review is not showing yet; Activity carries the error's Retry. */
function LoadState(props: { loading: boolean; error?: string }) {
  if (props.error)
    return (
      <div className="empty-state" role="alert">
        <h2>This review could not be loaded</h2>
        <p className="review-load-error">{props.error}</p>
        Open Activity to retry.
      </div>
    );
  return props.loading ? (
    <p className="loading-state" role="status">
      Loading review…
    </p>
  ) : null;
}
