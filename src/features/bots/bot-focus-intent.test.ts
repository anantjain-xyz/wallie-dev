import { describe, expect, it } from "vitest";

import { requestComposerFocus, takeComposerFocus } from "./bot-focus-intent";

describe("composer focus intent", () => {
  it("is taken once, and only by the bot it names", () => {
    requestComposerFocus("b2");
    expect(takeComposerFocus("b1")).toBe(false);
    expect(takeComposerFocus("b2")).toBe(true);
    expect(takeComposerFocus("b2")).toBe(false);
  });
});
