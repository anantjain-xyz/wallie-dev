// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createInboxTitleController,
  formatInboxDocumentTitle,
  formatInboxTitleCount,
} from "./inbox-title-controller";

const DEFAULT_TITLE = "Wallie — Agents and your team in one shared workspace";

let controllers: ReturnType<typeof createInboxTitleController>[] = [];

function makeController() {
  const controller = createInboxTitleController();
  controllers.push(controller);
  return controller;
}

beforeEach(() => {
  document.head.innerHTML = `<title>${DEFAULT_TITLE}</title>`;
});

afterEach(() => {
  for (const controller of controllers) controller.dispose();
  controllers = [];
  document.head.innerHTML = "";
});

describe("Inbox title formatting", () => {
  it.each([
    [-2, null],
    [0, null],
    [0.8, null],
    [Number.NaN, null],
    [1, "1"],
    [42, "42"],
    [99, "99"],
    [100, "99+"],
    [1234, "99+"],
  ])("formats count %s as %s", (total, expected) => {
    expect(formatInboxTitleCount(total)).toBe(expected);
  });

  it.each([
    [DEFAULT_TITLE, "1", "Wallie (1) — Agents and your team in one shared workspace"],
    [DEFAULT_TITLE, "99+", "Wallie (99+) — Agents and your team in one shared workspace"],
    ["Wallie", "2", "Wallie (2)"],
    ["Wallie - Inbox", "3", "Wallie (3) - Inbox"],
    ["Wallie | Inbox", "4", "Wallie (4) | Inbox"],
    ["Wallie · Inbox", "5", "Wallie (5) · Inbox"],
    ["Inbox | Wallie", "1", "(1) Inbox | Wallie"],
    ["Wallie link help | Wallie", "1", "(1) Wallie link help | Wallie"],
    ["", "1", ""],
    [DEFAULT_TITLE, null, DEFAULT_TITLE],
  ])("formats %j with %j as %j", (baseTitle, label, expected) => {
    expect(formatInboxDocumentTitle(baseTitle, label)).toBe(expected);
  });
});

describe("Inbox title controller", () => {
  it("inserts the unread count after Wallie and updates it in place", () => {
    const controller = makeController();
    controller.show("1");
    expect(document.title).toBe("Wallie (1) — Agents and your team in one shared workspace");

    controller.show("12");
    expect(document.title).toBe("Wallie (12) — Agents and your team in one shared workspace");
  });

  it("restores the original title when cleared or disposed", () => {
    const controller = makeController();
    controller.show("3");
    controller.clear();
    expect(document.title).toBe(DEFAULT_TITLE);

    // Supports React Strict Mode remounting on the same controller instance.
    controller.show("4");
    expect(document.title).toBe("Wallie (4) — Agents and your team in one shared workspace");
    controller.dispose();
    expect(document.title).toBe(DEFAULT_TITLE);
  });

  it("re-applies the count when Next.js updates title text during a soft navigation", async () => {
    const controller = makeController();
    controller.show("2");

    document.title = "Inbox | Wallie";
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.title).toBe("(2) Inbox | Wallie");

    controller.clear();
    expect(document.title).toBe("Inbox | Wallie");
  });

  it("re-applies the count when the <title> element is replaced in head", async () => {
    const controller = makeController();
    controller.show("5");

    document.head.querySelector("title")?.remove();
    const replacement = document.createElement("title");
    replacement.textContent = DEFAULT_TITLE;
    document.head.append(replacement);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.title).toBe("Wallie (5) — Agents and your team in one shared workspace");
  });

  it("waits for a title when initially empty without creating a blank count", async () => {
    document.head.innerHTML = "";
    const controller = makeController();
    controller.show("1");
    expect(document.title).toBe("");

    const title = document.createElement("title");
    title.textContent = DEFAULT_TITLE;
    document.head.append(title);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(document.title).toBe("Wallie (1) — Agents and your team in one shared workspace");
  });

  it("does not overwrite a newer route title when disposed", () => {
    const controller = makeController();
    controller.show("2");
    document.title = "Sign in · Wallie";

    controller.dispose();
    expect(document.title).toBe("Sign in · Wallie");
  });
});
