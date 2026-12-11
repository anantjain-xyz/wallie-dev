import { describe, expect, it } from "vitest";

import {
  isSessionSubmitShortcut,
  sessionSubmitShortcutHint,
} from "@/features/sessions/session-submit-shortcut";

describe("isSessionSubmitShortcut", () => {
  it("matches Command+Enter", () => {
    expect(isSessionSubmitShortcut({ ctrlKey: false, key: "Enter", metaKey: true })).toBe(true);
  });

  it("matches Ctrl+Enter", () => {
    expect(isSessionSubmitShortcut({ ctrlKey: true, key: "Enter", metaKey: false })).toBe(true);
  });

  it("ignores Enter without a shortcut modifier", () => {
    expect(isSessionSubmitShortcut({ ctrlKey: false, key: "Enter", metaKey: false })).toBe(false);
  });

  it("ignores other Command shortcuts", () => {
    expect(isSessionSubmitShortcut({ ctrlKey: false, key: "k", metaKey: true })).toBe(false);
  });

  it("ignores other Ctrl shortcuts", () => {
    expect(isSessionSubmitShortcut({ ctrlKey: true, key: "k", metaKey: false })).toBe(false);
  });
});

describe("sessionSubmitShortcutHint", () => {
  it.each(["MacIntel", "iPhone", "iPad"])("prints the Command key on %s", (platform) => {
    expect(sessionSubmitShortcutHint(platform)).toBe("⌘↵");
  });

  it.each(["Win32", "Linux x86_64", ""])("prints the Ctrl key on %j", (platform) => {
    expect(sessionSubmitShortcutHint(platform)).toBe("Ctrl ↵");
  });
});
