import type { Shortcut } from "./shortcuts";

/**
 * User key remapping.
 *
 * Handlers compare `event.key` with each shortcut's default key. Rather than rewriting every
 * handler, a remapped key press is replaced by a synthetic keydown carrying the default key,
 * and the vacated default key is withheld from the handlers.
 */

const storageKey = "biff:keymap";
let bindings: Record<string, string> = readBindings();
let version = 0;
let recording = false;
const listeners = new Set<() => void>();
const synthetic = new WeakSet<Event>();
/** Physical key → default-key event, so the matching keyup is translated as well. */
const held = new Map<string, KeyboardEventInit>();

/** Defaults and descriptions are stable in the source, so they identify a shortcut without an ID field. */
export function shortcutId(shortcut: Shortcut): string {
  return `${shortcut.keys}|${shortcut.description}`;
}

/** Mouse gestures, key sequences, and keys with native dialog behaviour keep their defaults. */
export function remappable(shortcut: Shortcut): boolean {
  const keys = shortcut.keys;
  if (keys !== " " && /\s/.test(keys)) return false;
  return !/Click|^Escape$|^Enter$|^Tab$/.test(keys);
}

/** The key that currently triggers this shortcut; empty when the reader unset it. */
export function effectiveKeys(shortcut: Shortcut): string {
  if (!remappable(shortcut)) return shortcut.keys;
  return bindings[shortcutId(shortcut)] ?? shortcut.keys;
}

/** An unset shortcut has no key: neither its default nor its aliases trigger it. */
export function isUnset(shortcut: Shortcut): boolean {
  return effectiveKeys(shortcut) === "";
}

/** Whether the reader bound this shortcut to a key other than its default, or to no key. */
export function isRemapped(shortcut: Shortcut): boolean {
  return effectiveKeys(shortcut) !== shortcut.keys;
}

/** Bind a shortcut to a key, or to no key with `""`. `undefined` or its default key removes the override. */
export function setBinding(shortcut: Shortcut, keys: string | undefined) {
  const next = { ...bindings };
  if (keys === undefined || keys === shortcut.keys) delete next[shortcutId(shortcut)];
  else next[shortcutId(shortcut)] = keys;
  writeBindings(next);
}

/** Restore every shortcut's default key. */
export function resetBindings() {
  writeBindings({});
}

/** Notify `listener` whenever a binding changes. */
export function subscribeKeymap(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes whenever a binding changes, for `useSyncExternalStore`. */
export function keymapVersion() {
  return version;
}

/** The settings dialog reads the next key press itself; translation pauses while it does. */
export function setRecording(value: boolean) {
  recording = value;
}

/** Same key notation as `matchesShortcut`: Shift is implied by the key's case, except for Space. */
export function eventKeys(event: KeyboardEvent): string {
  const mod = event.ctrlKey || event.metaKey ? "Mod+" : "";
  const alt = event.altKey ? "Alt+" : "";
  return `${mod}${alt}${event.shiftKey && event.key === " " ? "Shift+Space" : event.key}`;
}

/** Build the keydown a handler expects for a shortcut's default key. */
export function defaultKeyEvent(keys: string, mac: boolean): KeyboardEventInit {
  let key = keys;
  const mod = key.startsWith("Mod+");
  if (mod) key = key.slice(4);
  const alt = key.startsWith("Alt+");
  if (alt) key = key.slice(4);
  const shiftSpace = key === "Shift+Space";
  if (shiftSpace) key = " ";
  const letter = /^[a-z]$/i.test(key);
  return {
    key,
    code: keyCode(key, letter),
    metaKey: mod && mac,
    ctrlKey: mod && !mac,
    altKey: alt,
    shiftKey: shiftSpace || (letter && key === key.toUpperCase()),
  };
}

/**
 * Decide what a key press means under the current bindings.
 *
 * I.e. with "Next line" moved from `j` to `ArrowDown`: ArrowDown translates to `j`, and `j`
 * is withheld unless another active shortcut is now bound to it. An unset shortcut's default
 * key and aliases are withheld the same way.
 */
export function resolveKey(
  keys: string,
  active: Shortcut[],
): { translate: string } | { withhold: true } | undefined {
  const remapped = active.filter(isRemapped);
  const bound = remapped.find((shortcut) => effectiveKeys(shortcut) === keys);
  if (bound) return { translate: bound.keys };

  // A vacated key still reaches any active shortcut that keeps it as its key or alias.
  const vacated = remapped.some(
    (shortcut) => shortcut.keys === keys || (isUnset(shortcut) && shortcut.aliases?.includes(keys)),
  );
  const stillUsed = active.some(
    (shortcut) =>
      !isRemapped(shortcut) && [shortcut.keys, ...(shortcut.aliases ?? [])].includes(keys),
  );
  if (vacated && !stillUsed) return { withhold: true };
  return undefined;
}

/**
 * Translate remapped key presses for every keydown and keyup listener.
 *
 * Install before any other listener so handlers only ever see default keys. `active` returns
 * the shortcuts whose handlers can currently receive the event.
 */
export function installKeymap(
  active: (event: KeyboardEvent) => Shortcut[],
  typing: (event: KeyboardEvent) => boolean,
) {
  const mac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

  function keydown(event: KeyboardEvent) {
    if (synthetic.has(event) || recording || event.isComposing) return;
    if (!Object.keys(bindings).length) return;
    // Plain keys typed into a text field are text, not shortcuts.
    if (typing(event) && !event.ctrlKey && !event.metaKey && !event.altKey) return;
    const resolved = resolveKey(eventKeys(event), active(event));
    if (!resolved) return;

    event.stopImmediatePropagation();
    if ("withhold" in resolved) return;
    const init = defaultKeyEvent(resolved.translate, mac);
    held.set(event.code, init);
    const replacement = new KeyboardEvent("keydown", {
      ...init,
      repeat: event.repeat,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    synthetic.add(replacement);
    (event.composedPath()[0] ?? window).dispatchEvent(replacement);
    if (replacement.defaultPrevented) event.preventDefault();
  }

  /** Hold-to-peek shortcuts end on keyup of their default key. */
  function keyup(event: KeyboardEvent) {
    if (synthetic.has(event)) return;
    const init = held.get(event.code);
    if (!init) return;
    held.delete(event.code);
    event.stopImmediatePropagation();
    const replacement = new KeyboardEvent("keyup", {
      ...init,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
    synthetic.add(replacement);
    (event.composedPath()[0] ?? window).dispatchEvent(replacement);
  }

  window.addEventListener("keydown", keydown, true);
  window.addEventListener("keyup", keyup, true);
  window.addEventListener("blur", () => held.clear());
}

/** Replace the bindings without saving them, for tests. */
export function loadBindings(next: Record<string, string>) {
  bindings = next;
  version++;
}

/** The `KeyboardEvent.code` for a default key, such as `KeyP` for `p`. */
function keyCode(key: string, letter: boolean): string {
  if (letter) return `Key${key.toUpperCase()}`;
  if (/^\d$/.test(key)) return `Digit${key}`;
  if (key === " ") return "Space";
  return key.length > 1 ? key : "";
}

/** The saved bindings; an unreadable or malformed value means no bindings. */
function readBindings(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(storageKey) ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/** Apply and save the bindings, then notify subscribers. */
function writeBindings(next: Record<string, string>) {
  bindings = next;
  version++;
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    /* Bindings still apply until reload when storage is unavailable. */
  }
  listeners.forEach((listener) => listener());
}
