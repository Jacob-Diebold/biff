import { beforeEach, describe, expect, test } from "bun:test";
import {
  defaultKeyEvent,
  effectiveKeys,
  isUnset,
  loadBindings,
  remappable,
  resolveKey,
  shortcutId,
} from "../../../src/client/app/keymap";
import type { Shortcut } from "../../../src/client/app/shortcuts";

const nextLine: Shortcut = { keys: "j", description: "Next line" };
const previousLine: Shortcut = { keys: "k", description: "Previous line" };
const nextThread: Shortcut = { keys: "j", aliases: ["ArrowDown"], description: "Next thread" };
const peek: Shortcut = { keys: "D", description: "Hold to peek at deleted lines" };
const close: Shortcut = { keys: "Escape", description: "Close" };

describe("keymap", () => {
  beforeEach(() => loadBindings({}));

  test("leaves every key alone without bindings", () => {
    // Given no bindings
    // When j is pressed while Next line is active
    const result = resolveKey("j", [nextLine]);
    // Then the key reaches its handlers unchanged
    expect(result).toBeUndefined();
  });

  test("translates the bound key to the default key", () => {
    // Given Next line is bound to ArrowDown
    loadBindings({ [shortcutId(nextLine)]: "ArrowDown" });
    // When ArrowDown is pressed
    const result = resolveKey("ArrowDown", [nextLine, peek]);
    // Then handlers see j
    expect(result).toEqual({ translate: "j" });
  });

  test("withholds the vacated default key", () => {
    // Given Next line is bound to ArrowDown
    loadBindings({ [shortcutId(nextLine)]: "ArrowDown" });
    // When j is pressed
    const result = resolveKey("j", [nextLine, peek]);
    // Then no handler sees it
    expect(result).toEqual({ withhold: true });
  });

  test("leaves keys of shortcuts that were not remapped alone", () => {
    // Given Next line is bound to ArrowDown
    loadBindings({ [shortcutId(nextLine)]: "ArrowDown" });
    // When D is pressed
    const result = resolveKey("D", [nextLine, peek]);
    // Then the key reaches its handlers unchanged
    expect(result).toBeUndefined();
  });

  test("a binding applies only where its shortcut is active", () => {
    // Given Next line is bound to x
    loadBindings({ [shortcutId(nextLine)]: "x" });
    // When j is pressed while only Next thread is active
    const result = resolveKey("j", [nextThread]);
    // Then Next thread still receives j
    expect(result).toBeUndefined();
  });

  test("keeps a default key that another active shortcut still uses", () => {
    // Given Next line is bound to x
    loadBindings({ [shortcutId(nextLine)]: "x" });
    // When j is pressed while Next thread is also active
    const result = resolveKey("j", [nextLine, nextThread]);
    // Then Next thread still receives j
    expect(result).toBeUndefined();
  });

  test("swapping two shortcuts translates both directions", () => {
    // Given Next line and Previous line swap keys
    loadBindings({ [shortcutId(nextLine)]: "k", [shortcutId(previousLine)]: "j" });
    // When k and j are pressed
    const pressedK = resolveKey("k", [nextLine, previousLine]);
    const pressedJ = resolveKey("j", [nextLine, previousLine]);
    // Then each translates to the other's default
    expect(pressedK).toEqual({ translate: "j" });
    expect(pressedJ).toEqual({ translate: "k" });
  });

  test("an unset shortcut has no key", () => {
    // Given Next thread is unset
    loadBindings({ [shortcutId(nextThread)]: "" });
    // When its key is read
    const unset = isUnset(nextThread);
    // Then it is unset
    expect(unset).toBe(true);
  });

  test("an unset shortcut's aliases are withheld", () => {
    // Given Next thread is unset
    loadBindings({ [shortcutId(nextThread)]: "" });
    // When its alias ArrowDown is pressed
    const result = resolveKey("ArrowDown", [nextThread, peek]);
    // Then no handler sees it
    expect(result).toEqual({ withhold: true });
  });

  test("an unset shortcut's key still reaches another active shortcut that uses it", () => {
    // Given Next thread is unset
    loadBindings({ [shortcutId(nextThread)]: "" });
    // When j is pressed while Next line is also active
    const result = resolveKey("j", [nextThread, nextLine]);
    // Then Next line still receives j
    expect(result).toBeUndefined();
  });

  test("a fixed shortcut ignores its binding", () => {
    // Given a saved binding for Escape
    loadBindings({ [shortcutId(close)]: "" });
    // When its key is read
    const keys = effectiveKeys(close);
    // Then it keeps Escape
    expect(keys).toBe("Escape");
  });

  test("gestures, sequences, and native dialog keys are fixed", () => {
    // Given shortcuts of each kind
    const shortcuts = [
      close,
      { keys: "g w", description: "Go to Working Copies" },
      { keys: "Double-click → Shift-click", description: "Select word to word" },
      { keys: " ", description: "Mark hunk reviewed and advance" },
    ];
    // When each is checked
    const result = shortcuts.map(remappable);
    // Then only Space can be remapped
    expect(result).toEqual([false, false, false, true]);
  });

  test("builds the event a handler expects for a Mod key on a Mac", () => {
    // Given Mod+p on a Mac
    // When its event is built
    const init = defaultKeyEvent("Mod+p", true);
    // Then Meta is held and the code names the physical key
    expect(init).toEqual({
      key: "p",
      code: "KeyP",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    });
  });

  test("builds the event a handler expects for Shift+Space", () => {
    // Given Shift+Space
    // When its event is built
    const init = defaultKeyEvent("Shift+Space", true);
    // Then it is a shifted Space key
    expect(init).toMatchObject({ key: " ", code: "Space", shiftKey: true });
  });
});
