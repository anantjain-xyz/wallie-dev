// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";

import { EmailCodeInputs } from "./email-code-inputs";

afterEach(cleanup);

const digit = fc.integer({ min: 0, max: 9 }).map(String);
const code = fc.array(digit, { minLength: 6, maxLength: 6 }).map((digits) => digits.join(""));
const box = fc.nat({ max: 5 });
/** A complete code the way mail clients copy it, alone or with some of the message around it. */
const copiedCode = fc
  .record({
    digits: code,
    gaps: fc.array(fc.stringMatching(/^[ \t\n\u2013-]{0,2}$/), { minLength: 5, maxLength: 5 }),
    before: fc.constantFrom("", " ", "Your code is ", "code: "),
    after: fc.constantFrom("", "\n", ".", " is your sign-in code"),
  })
  .map(({ after, before, digits, gaps }) => ({
    digits,
    text: before + [...digits].map((value, i) => value + (gaps[i] ?? "")).join("") + after,
  }));

function withCodeForm(run: (boxes: HTMLInputElement[], submissions: string[]) => void) {
  const submissions: string[] = [];
  const { unmount } = render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submissions.push(new FormData(event.currentTarget).getAll("tokenDigit").join(""));
      }}
    >
      <EmailCodeInputs />
      <button type="submit">Verify</button>
    </form>,
  );
  try {
    run(screen.getAllByRole<HTMLInputElement>("textbox"), submissions);
  } finally {
    unmount();
  }
}

const paste = (input: HTMLInputElement, text: string) =>
  fireEvent.paste(input, { clipboardData: { getData: () => text } });
const shown = (boxes: HTMLInputElement[]) => boxes.map(({ value }) => value).join("");

describe("EmailCodeInputs invariants", () => {
  // Fix: be10bc34 (#187)
  it("fills all six boxes with a pasted text that holds six digits, whichever box has focus", () => {
    fc.assert(
      fc.property(box, copiedCode, fc.array(fc.tuple(box, digit)), (focused, copied, typed) => {
        withCodeForm((boxes) => {
          for (const [index, value] of typed) fireEvent.change(boxes[index], { target: { value } });
          boxes[focused].focus();
          paste(boxes[focused], copied.text);
          expect(shown(boxes)).toBe(copied.digits);
        });
      }),
      { numRuns: 30 },
    );
  });

  // Fix: 75b009e3 (#816)
  it("never submits by itself however the digits are typed, autofilled or pasted, only when asked", () => {
    const edit = fc.oneof(
      fc.record({ kind: fc.constant("type" as const), index: box, text: digit }),
      fc.record({ kind: fc.constant("autofill" as const), index: box, text: code }),
      fc.record({
        kind: fc.constant("paste" as const),
        index: box,
        text: copiedCode.map(({ text }) => text),
      }),
    );
    const completeByTyping = code.map((digits) =>
      [...digits].map((text, index) => ({ kind: "type" as const, index, text })),
    );
    fc.assert(
      fc.property(
        fc.oneof(completeByTyping, fc.array(edit, { minLength: 1, maxLength: 8 })),
        completeByTyping,
        (edits, correction) => {
          withCodeForm((boxes, submissions) => {
            for (const { index, kind, text } of [...edits, ...correction]) {
              if (kind === "paste") paste(boxes[index], text);
              else fireEvent.change(boxes[index], { target: { value: text } });
              expect(submissions, `submitted by ${kind}`).toEqual([]);
            }
            fireEvent.click(screen.getByRole("button", { name: "Verify" }));
            expect(submissions).toEqual([correction.map(({ text }) => text).join("")]);
          });
        },
      ),
      { numRuns: 30 },
    );
  });
});
