import { useEffect, useRef, useState } from "react";
import { matchesShortcut, registerShortcuts, type Shortcut } from "./shortcuts";

export interface UndoEntry {
  /** Names the action being reversed, such as "Mark reviewed · src/a.ts". */
  label: string;
  /** Entries are removed when their owner unmounts, so a closure never writes to another review. */
  owner: object;
  /** Return false when the action can no longer be reversed; the next entry is tried instead. */
  run(): boolean | void;
}

const limit = 100;
const stack: UndoEntry[] = [];
export const undoShortcuts: Shortcut[] = [{ keys: "Mod+z", description: "Undo last action" }];

/** Record a reversible action; the most recent entry is undone first. */
export function pushUndo(entry: UndoEntry) {
  stack.push(entry);
  if (stack.length > limit) stack.shift();
}

/** Remove an unmounted owner's entries. */
export function releaseUndo(owner: object) {
  for (let index = stack.length - 1; index >= 0; index--)
    if (stack[index]!.owner === owner) stack.splice(index, 1);
}

/** Reverse the most recent action that is still reversible and return its label. */
export function undoLast(): string | undefined {
  for (let entry = stack.pop(); entry; entry = stack.pop())
    if (entry.run() !== false) return entry.label;
  return undefined;
}

/** Remove every entry, for tests. */
export function clearUndo() {
  stack.length = 0;
}

/** An owner for a component's undo entries; they are removed when it unmounts. */
export function useUndoOwner(): object {
  const owner = useRef({}).current;
  useEffect(() => () => releaseUndo(owner), [owner]);
  return owner;
}

/**
 * Mod+Z outside text fields reverses the last recorded action; text fields keep native undo.
 *
 * Returns the notice naming what was undone, shown for 2.5 seconds.
 */
export function useUndoShortcut() {
  const [notice, setNotice] = useState<{ text: string; id: number }>();

  useEffect(
    () =>
      registerShortcuts(undoShortcuts, (event) => {
        if (event.defaultPrevented || event.isComposing || event.repeat || event.shiftKey) return;
        if (!matchesShortcut(event, undoShortcuts)) return;
        event.preventDefault();
        const label = undoLast();
        setNotice({ text: label ? `Undid: ${label}` : "Nothing to undo", id: Date.now() });
      }),
    [],
  );

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 2_500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return notice;
}
