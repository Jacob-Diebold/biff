import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ModalHeader } from "../ui/ModalHeader";
import { displayKey, useRegisteredShortcuts, type Shortcut } from "./shortcuts";
import {
  authorShortcuts,
  commentShortcuts,
  historyShortcuts,
  inboxShortcuts,
  messageShortcuts,
  pickerShortcuts,
  progressShortcuts,
  viewerShortcuts,
} from "./shortcutDefinitions";
import {
  effectiveKeys,
  eventKeys,
  isRemapped,
  isUnset,
  keymapVersion,
  remappable,
  resetBindings,
  setBinding,
  setRecording,
  shortcutId,
  subscribeKeymap,
} from "./keymap";
import { undoShortcuts } from "./undo";
import { chatShortcuts } from "../agentChat/AgentChat";

interface ShortcutGroup {
  title: string;
  shortcuts: Shortcut[];
}

const catalog: ShortcutGroup[] = [
  { title: "Everywhere", shortcuts: [...undoShortcuts, ...historyShortcuts] },
  { title: "Review", shortcuts: [...viewerShortcuts, ...progressShortcuts, ...chatShortcuts] },
  { title: "PR inbox", shortcuts: [...inboxShortcuts, ...authorShortcuts] },
  { title: "Comment list", shortcuts: commentShortcuts },
  { title: "Comment thread", shortcuts: messageShortcuts },
  { title: "Pickers", shortcuts: pickerShortcuts },
];
const modifierKeys = ["Shift", "Control", "Meta", "Alt"];

/**
 * List every known shortcut and let the reader bind a different key to each, or unset it.
 *
 * While a row records, the next non-modifier key press becomes its binding; Escape keeps the
 * current one.
 */
export function ShortcutSettings(props: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [recording, setRecordingShortcut] = useState<Shortcut>();
  useSyncExternalStore(subscribeKeymap, keymapVersion);
  const groups = withPageShortcuts(useRegisteredShortcuts());

  useEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!recording) return;
    setRecording(true);
    function keydown(event: KeyboardEvent) {
      if (modifierKeys.includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key !== "Escape") setBinding(recording!, eventKeys(event));
      setRecordingShortcut(undefined);
    }
    window.addEventListener("keydown", keydown, true);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      setRecording(false);
    };
  }, [recording]);

  return (
    <dialog
      ref={dialog}
      className="review-panel review-dialog shortcut-settings"
      aria-label="Keyboard shortcuts"
      onCancel={(event) => {
        event.preventDefault();
        if (recording) setRecordingShortcut(undefined);
        else props.onClose();
      }}
    >
      <ModalHeader
        title="Keyboard shortcuts"
        closeLabel="Close keyboard shortcuts"
        onClose={props.onClose}
        actions={
          <button
            type="button"
            onClick={() => {
              setRecordingShortcut(undefined);
              resetBindings();
            }}
          >
            Reset all
          </button>
        }
      />
      <p className="muted">
        Choose Change, then press the new key, or choose Unset to leave the shortcut without a key.
        Escape cancels. Bindings are saved in this browser.
      </p>
      {groups.map((group) => (
        <section key={group.title}>
          <h3>{group.title}</h3>
          <table>
            <tbody>
              {group.shortcuts.map((shortcut) => (
                <ShortcutRow
                  key={shortcutId(shortcut)}
                  shortcut={shortcut}
                  siblings={group.shortcuts}
                  recording={
                    recording !== undefined && shortcutId(recording) === shortcutId(shortcut)
                  }
                  onRecord={(value) => setRecordingShortcut(value ? shortcut : undefined)}
                />
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </dialog>
  );
}

/** One shortcut's current key, its default when remapped, and its Change/Unset/Reset buttons. */
function ShortcutRow(props: {
  shortcut: Shortcut;
  siblings: Shortcut[];
  recording: boolean;
  onRecord(recording: boolean): void;
}) {
  const shortcut = props.shortcut;
  const keys = effectiveKeys(shortcut);
  // Warn when another shortcut in the same group now answers to the same key.
  const clashes =
    remappable(shortcut) && keys
      ? props.siblings.filter(
          (other) => shortcutId(other) !== shortcutId(shortcut) && effectiveKeys(other) === keys,
        )
      : [];

  return (
    <tr>
      <td>
        {shortcut.description}
        {clashes.length > 0 && (
          <span className="shortcut-clash" role="note">
            {" "}
            Same key as: {clashes.map((other) => other.description).join(", ")}
          </span>
        )}
      </td>
      <td>
        {props.recording ? (
          <kbd>Press a key…</kbd>
        ) : isUnset(shortcut) ? (
          <span className="shortcut-unset">Unset</span>
        ) : (
          <kbd>{displayKey(keys)}</kbd>
        )}
        {isRemapped(shortcut) && (
          <span className="muted"> default {displayKey(shortcut.keys)}</span>
        )}
      </td>
      <td>
        {remappable(shortcut) ? (
          <>
            <button
              type="button"
              aria-label={`Change key for ${shortcut.description}`}
              aria-pressed={props.recording}
              onClick={() => props.onRecord(!props.recording)}
            >
              {props.recording ? "Cancel" : "Change"}
            </button>
            {props.recording && !isUnset(shortcut) && (
              <button
                type="button"
                aria-label={`Unset key for ${shortcut.description}`}
                title="Leave this shortcut without a key"
                onClick={() => {
                  setBinding(shortcut, "");
                  props.onRecord(false);
                }}
              >
                Unset
              </button>
            )}
            {isRemapped(shortcut) && (
              <button
                type="button"
                aria-label={`Reset key for ${shortcut.description}`}
                onClick={() => setBinding(shortcut, undefined)}
              >
                Reset
              </button>
            )}
          </>
        ) : (
          <span className="muted">Fixed</span>
        )}
      </td>
    </tr>
  );
}

/** The catalog, plus a "This page" group for shortcuts that pages register inline. */
function withPageShortcuts(mounted: Shortcut[]): ShortcutGroup[] {
  const known = new Set(catalog.flatMap((group) => group.shortcuts.map(shortcutId)));
  const seen = new Set<string>();
  const page = mounted.filter((shortcut) => {
    const id = shortcutId(shortcut);
    if (known.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return page.length ? [...catalog, { title: "This page", shortcuts: page }] : catalog;
}
