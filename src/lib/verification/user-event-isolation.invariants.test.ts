// @vitest-environment jsdom
import { userEvent } from "@testing-library/user-event";
import fc from "fast-check";
import { afterAll, describe, expect, it } from "vitest";

/** Texts with the keystroke after which their test gives up, typed by either user-event API. */
const abandoned = fc.sample(
  fc
    .tuple(fc.stringMatching(/^[a-zA-Z .]{2,12}$/), fc.nat(), fc.boolean())
    .map(([text, at, direct]) => ({ after: 1 + (at % (text.length - 1)), direct, text })),
  { numRuns: 12 },
);
const leftovers: Promise<unknown>[] = [];
let release = () => {};
const released = new Promise<void>((resolve) => (release = resolve));

function addInput() {
  const input = document.createElement("input");
  document.body.append(input);
  return input;
}

describe("user input a finished test left behind", () => {
  afterAll(() => document.body.replaceChildren());

  it("is typed in part by a test that ends before its typing does", async () => {
    for (const { after, direct, text } of abandoned) {
      const input = addInput();
      await new Promise<void>((held) => {
        // user-event waits here between actions, so the typing stops mid-text.
        const advanceTimers = () => {
          if (input.value.length < after) return Promise.resolve();
          held();
          return released;
        };
        const typing = direct
          ? userEvent.type(input, text, { advanceTimers, delay: 0 })
          : userEvent.setup({ advanceTimers, delay: 0 }).type(input, text);
        leftovers.push(typing.catch((error: unknown) => error));
      });
      expect(input.value).toBe(text.slice(0, after));
    }
  });

  // Fix: 18b6bb55 (#1174)
  it("never reaches the next test's focused field, whatever the text, the point it stopped at and the API", async () => {
    const input = addInput();
    input.focus();
    release();
    const outcomes = await Promise.all(leftovers);
    expect(outcomes).toHaveLength(abandoned.length);
    expect(input.value, JSON.stringify(abandoned)).toBe("");
    for (const outcome of outcomes) expect(outcome).toBeInstanceOf(Error);
    await userEvent.setup({ delay: null }).type(input, "Keep this selection.");
    expect(input.value).toBe("Keep this selection.");
  });
});
