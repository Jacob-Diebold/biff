import { beforeEach, describe, expect, test } from "bun:test";
import { clearUndo, pushUndo, releaseUndo, undoLast } from "../../../src/client/app/undo";

describe("undo", () => {
  beforeEach(clearUndo);

  test("reverses the most recent action first", () => {
    // Given two recorded actions
    const calls: string[] = [];
    const owner = {};
    pushUndo({ label: "first", owner, run: () => void calls.push("first") });
    pushUndo({ label: "second", owner, run: () => void calls.push("second") });
    // When the reader undoes twice
    undoLast();
    undoLast();
    // Then the actions are reversed newest first
    expect(calls).toEqual(["second", "first"]);
  });

  test("returns the label of the reversed action", () => {
    // Given one recorded action
    pushUndo({ label: "Mark reviewed · src/a.ts", owner: {}, run: () => {} });
    // When the reader undoes
    const label = undoLast();
    // Then the notice can name it
    expect(label).toBe("Mark reviewed · src/a.ts");
  });

  test("returns nothing when there is nothing to undo", () => {
    // Given no recorded actions
    // When the reader undoes
    const label = undoLast();
    // Then nothing was undone
    expect(label).toBeUndefined();
  });

  test("skips an entry that reports it can no longer be reversed", () => {
    // Given an expired action recorded after a reversible one
    const owner = {};
    pushUndo({ label: "reversible", owner, run: () => true });
    pushUndo({ label: "expired", owner, run: () => false });
    // When the reader undoes
    const label = undoLast();
    // Then the reversible action is undone instead
    expect(label).toBe("reversible");
  });

  test("removes an unmounted owner's entries", () => {
    // Given entries from a mounted and an unmounted review
    const mounted = {};
    const unmounted = {};
    pushUndo({ label: "kept", owner: mounted, run: () => {} });
    pushUndo({
      label: "removed",
      owner: unmounted,
      run: () => {
        throw new Error("ran an unmounted owner's entry");
      },
    });
    // When the unmounted review releases its entries
    releaseUndo(unmounted);
    // Then undo reaches the mounted review's entry
    expect(undoLast()).toBe("kept");
  });
});
