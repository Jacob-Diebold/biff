import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { FileDiffMetadata } from "@pierre/diffs";
import type { FileEntry } from "./fileOrder";
import { FileChangeTag } from "../viewer/FileChangeTag";
import { UnreadThreadBadge } from "../discussions/UnreadThreadBadge";

interface Props {
  entries: FileEntry<Pick<FileDiffMetadata, "name" | "type">>[];
  index: number;
  /** Files whose reviewable hunks are all approved. */
  reviewedPaths?: ReadonlySet<string>;
  unreadThreads?: Record<string, number>;
  currentProgress?: ReactNode;
  currentReviewToggle?: ReactNode;
  onOpenComments(index: number): void;
  onSelect(index: number): void;
  /**
   * Open the list of files from the current file's name. Absent with a mouse, where a click on the
   * name copies its path.
   */
  onPickFile?(): void;
}

/**
 * Center the current basename while adjacent files slide through the rail.
 *
 * A sideways scroll moves the rail under the pointer. When scrolling stops, the file nearest
 * the center is selected, so the files scrolled past are never loaded.
 */
export function FileRail(props: Props) {
  const rail = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;

  // The selected file is centered again, animated from wherever scrolling left the rail.
  useLayoutEffect(() => {
    if (track.current) resetScroll(track.current);
  }, [props.index]);

  useEffect(() => {
    const element = rail.current!;
    let offset = 0;
    let settle: number | undefined;

    function onWheel(event: WheelEvent) {
      const trackElement = track.current;
      const delta = sidewaysDelta(event);
      if (!trackElement || !delta) return;
      // Also keeps a sideways swipe from triggering the browser's history navigation.
      event.preventDefault();

      // Clamp the offset so the rail stops at the first and last file.
      const index = latest.current.index;
      const tile = element.querySelector<HTMLElement>(".file-tile")?.offsetWidth ?? 0;
      if (!tile) return;
      if (!trackElement.hasAttribute("data-scrolling")) offset = 0;
      const last = latest.current.entries.length - 1;
      offset = Math.min(Math.max(offset + delta, -index * tile), (last - index) * tile);
      trackElement.setAttribute("data-scrolling", "");
      trackElement.style.setProperty("--file-scroll", `${offset}px`);

      // Select the centered file once the wheel events stop for 140ms.
      window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        const target = latest.current.index + Math.round(offset / tile);
        if (target !== latest.current.index) latest.current.onSelect(target);
        else if (track.current) resetScroll(track.current);
      }, 140);
    }

    element.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", onWheel);
      window.clearTimeout(settle);
    };
  }, []);

  return (
    <div className="file-rail" ref={rail}>
      <div
        className="file-rail-track"
        ref={track}
        style={{ "--file-index": props.index } as CSSProperties}
      >
        {props.entries.map((entry, index) => (
          <div
            className={`file-tile${index === props.index ? " current-file" : ""}`}
            key={entry.file.name}
          >
            <div className="file-name-box">
              {index === props.index && props.currentReviewToggle}
              <FileChangeTag type={entry.file.type} />
              {index === props.index ? (
                props.onPickFile ? (
                  <button
                    type="button"
                    className="current-file-name"
                    aria-label={`Change file from ${entry.file.name}`}
                    onClick={props.onPickFile}
                  >
                    <CurrentFileLabel
                      path={entry.file.name}
                      viewed={Boolean(props.reviewedPaths?.has(entry.file.name))}
                    />
                  </button>
                ) : (
                  <CopyPath
                    path={entry.file.name}
                    viewed={Boolean(props.reviewedPaths?.has(entry.file.name))}
                  />
                )
              ) : (
                <button
                  className="file-neighbor"
                  title={entry.file.name}
                  aria-label={`Open ${entry.file.name}`}
                  tabIndex={Math.abs(index - props.index) === 1 ? 0 : -1}
                  onClick={() => props.onSelect(index)}
                >
                  <span
                    className={
                      props.reviewedPaths?.has(entry.file.name) ? "viewed-file" : undefined
                    }
                  >
                    {basename(entry.file.name)}
                  </span>
                </button>
              )}
              {index === props.index && props.currentProgress}
              {(props.unreadThreads?.[entry.file.name] ?? 0) > 0 && (
                <button
                  className="unread-thread-trigger"
                  aria-label={`${props.unreadThreads![entry.file.name]} unread threads in ${entry.file.name}`}
                  tabIndex={Math.abs(index - props.index) <= 1 ? 0 : -1}
                  onClick={() => props.onOpenComments(index)}
                >
                  <UnreadThreadBadge count={props.unreadThreads![entry.file.name]} />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Copy the repository-relative path without changing the selected file. */
function CopyPath(props: { path: string; viewed: boolean }) {
  const [status, setStatus] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(props.path);
      setStatus("Copied!");
    } catch {
      setStatus("Could not copy path");
    }
  }

  return (
    <>
      <button
        type="button"
        className="current-file-name"
        aria-label={`Copy path ${props.path}`}
        title={status || "Click to copy relative path"}
        onClick={() => void copy()}
        onMouseLeave={() => setStatus("")}
        onBlur={() => setStatus("")}
      >
        <CurrentFileLabel {...props} />
      </button>
      <span className="copy-path-status" role="status">
        {status}
      </span>
    </>
  );
}

/** The open file's name, which copies its path or opens the list of files. */
function CurrentFileLabel(props: { path: string; viewed: boolean }) {
  return (
    <span
      className={props.viewed ? "viewed-file" : undefined}
      aria-label="Current file"
      title={props.path}
    >
      {basename(props.path)}
    </span>
  );
}

/** A path's file name, for the rail's labels; the full path shows in the tooltip. */
function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The wheel's sideways movement; Shift turns a mouse wheel's vertical movement sideways. */
function sidewaysDelta(event: WheelEvent): number {
  if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return event.deltaX;
  return event.shiftKey ? event.deltaY : 0;
}

/** Center the selected file again, with the transition the scroll gesture turned off. */
function resetScroll(track: HTMLElement) {
  track.style.setProperty("--file-scroll", "0px");
  track.removeAttribute("data-scrolling");
}
