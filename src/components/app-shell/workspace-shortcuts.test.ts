// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  hasOpenBlockingOverlay,
  isEditableShortcutTarget,
  normalizeShortcutKey,
  shouldIgnoreShortcutEvent,
  shortcutAriaKeyShortcuts,
  WorkspaceShortcutMatcher,
  type RegisteredShortcut,
} from "@/components/app-shell/workspace-shortcuts";
import { shortcutSequenceDescription } from "@/components/ui/shortcut-hint";

function shortcut(overrides: Partial<RegisteredShortcut>): RegisteredShortcut {
  return {
    ariaKeyShortcuts: "x",
    id: "shortcut",
    keys: ["X"],
    label: "Shortcut",
    section: "actions",
    sequence: ["x"],
    ...overrides,
  };
}

const chord = shortcut({
  ariaKeyShortcuts: undefined,
  id: "inbox",
  keys: ["G", "I"],
  label: "Inbox",
  sequence: ["g", "i"],
});

describe("shortcut guards", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("normalizes letter keys but preserves symbols and named keys", () => {
    expect(normalizeShortcutKey({ key: "C" })).toBe("c");
    expect(normalizeShortcutKey({ key: "?" })).toBe("?");
    expect(normalizeShortcutKey({ key: "[" })).toBe("[");
    expect(normalizeShortcutKey({ key: "Escape" })).toBe("Escape");
  });

  it("ignores modifier, repeat, composition, and handled events", () => {
    const base = {
      altKey: false,
      ctrlKey: false,
      defaultPrevented: false,
      isComposing: false,
      metaKey: false,
      repeat: false,
    };
    expect(shouldIgnoreShortcutEvent(base)).toBe(false);
    expect(shouldIgnoreShortcutEvent({ ...base, metaKey: true })).toBe(true);
    expect(shouldIgnoreShortcutEvent({ ...base, ctrlKey: true })).toBe(true);
    expect(shouldIgnoreShortcutEvent({ ...base, altKey: true })).toBe(true);
    expect(shouldIgnoreShortcutEvent({ ...base, repeat: true })).toBe(true);
    expect(shouldIgnoreShortcutEvent({ ...base, isComposing: true })).toBe(true);
    expect(shouldIgnoreShortcutEvent({ ...base, defaultPrevented: true })).toBe(true);
  });

  it("suppresses editable controls and ARIA text widgets", () => {
    for (const element of [
      document.createElement("input"),
      document.createElement("textarea"),
      document.createElement("select"),
    ]) {
      expect(isEditableShortcutTarget(element)).toBe(true);
    }

    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    expect(isEditableShortcutTarget(editable)).toBe(true);

    const combobox = document.createElement("div");
    combobox.setAttribute("role", "combobox");
    expect(isEditableShortcutTarget(combobox)).toBe(true);

    const searchbox = document.createElement("div");
    searchbox.setAttribute("role", "searchbox");
    expect(isEditableShortcutTarget(searchbox)).toBe(true);

    expect(isEditableShortcutTarget(document.createElement("button"))).toBe(false);
    expect(isEditableShortcutTarget(null)).toBe(false);
  });

  it("allows shortcuts from non-text inputs such as the shortcuts checkbox", () => {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    expect(isEditableShortcutTarget(checkbox)).toBe(false);

    const radio = document.createElement("input");
    radio.type = "radio";
    expect(isEditableShortcutTarget(radio)).toBe(false);

    const text = document.createElement("input");
    text.type = "text";
    expect(isEditableShortcutTarget(text)).toBe(true);

    const search = document.createElement("input");
    search.type = "search";
    expect(isEditableShortcutTarget(search)).toBe(true);
  });

  it("only publishes aria-keyshortcuts for single-key bindings", () => {
    expect(shortcutAriaKeyShortcuts(["c"])).toBe("c");
    expect(shortcutAriaKeyShortcuts(["/"])).toBe("/");
    expect(shortcutAriaKeyShortcuts(["g", "i"])).toBeUndefined();
    expect(shortcutSequenceDescription(["G", "I"])).toBe("Shortcut: G then I");
    expect(shortcutSequenceDescription(["C"])).toBeUndefined();
  });

  it("detects blocking overlays and can exempt the shortcuts dialog", () => {
    const root = document.createElement("div");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    root.append(dialog);

    expect(hasOpenBlockingOverlay(root)).toBe(true);
    expect(hasOpenBlockingOverlay(root, { allowShortcutsDialog: true })).toBe(true);

    dialog.setAttribute("data-wallie-shortcuts-dialog", "");
    expect(hasOpenBlockingOverlay(root)).toBe(true);
    expect(hasOpenBlockingOverlay(root, { allowShortcutsDialog: true })).toBe(false);
  });
});

describe("WorkspaceShortcutMatcher", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("triggers direct single-key shortcuts", () => {
    const matcher = new WorkspaceShortcutMatcher();
    const direct = shortcut({ id: "new-session", keys: ["C"], sequence: ["c"] });
    expect(matcher.dispatch("c", [direct])).toBe(direct);
  });

  it("arms a chord, completes it, and clears the pending prefix", () => {
    const onPendingChange = vi.fn();
    const matcher = new WorkspaceShortcutMatcher({ onPendingChange });

    expect(matcher.dispatch("g", [chord])).toBe("pending");
    expect(matcher.pendingPrefix).toBe("g");
    expect(onPendingChange).toHaveBeenLastCalledWith("g");

    expect(matcher.dispatch("i", [chord])).toBe(chord);
    expect(matcher.pendingPrefix).toBeNull();
    expect(onPendingChange).toHaveBeenLastCalledWith(null);
  });

  it("resets on an invalid second key", () => {
    const matcher = new WorkspaceShortcutMatcher();
    expect(matcher.dispatch("g", [chord])).toBe("pending");
    expect(matcher.dispatch("x", [chord])).toBeNull();
    expect(matcher.pendingPrefix).toBeNull();
  });

  it("expires the pending prefix after the chord timeout", () => {
    vi.useFakeTimers();
    const onPendingChange = vi.fn();
    const matcher = new WorkspaceShortcutMatcher({ onPendingChange, timeoutMs: 1_000 });

    expect(matcher.dispatch("g", [chord])).toBe("pending");
    vi.advanceTimersByTime(999);
    expect(matcher.pendingPrefix).toBe("g");
    vi.advanceTimersByTime(1);
    expect(matcher.pendingPrefix).toBeNull();
    expect(onPendingChange).toHaveBeenLastCalledWith(null);
  });

  it("skips disabled shortcuts", () => {
    const matcher = new WorkspaceShortcutMatcher();
    const disabled = { ...chord, enabled: false };
    expect(matcher.dispatch("g", [disabled])).toBeNull();
  });
});
