// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { AuthEntryPanel } from "./auth-entry-panel";

type PanelProps = ComponentProps<typeof AuthEntryPanel>;

afterEach(cleanup);

const nextPath = fc.oneof(
  fc.constant("/"),
  fc
    .tuple(fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/), fc.webQueryParameters())
    .map(([slug, query]) => (query ? `/w/${slug}/sessions?${query}` : `/w/${slug}`)),
);
const knownCodes = [
  "auth_callback_failed",
  "auth_confirmation_failed",
  "captcha_failed",
  "email_code_failed",
  "email_sign_in_failed",
  "invalid_provider",
  "oauth_sign_in_failed",
];
const inheritedKeys = Object.getOwnPropertyNames(Object.prototype);
const errorCode = fc.oneof(
  fc.constantFrom(...knownCodes),
  fc.constantFrom(...inheritedKeys),
  fc.string({ minLength: 1 }),
  fc.constantFrom(...knownCodes).map((code) => `${code}_v2`),
);
const panelState = fc.record({
  canUseEmailCode: fc.boolean(),
  mode: fc.constantFrom("signin" as const, "signup" as const),
  next: nextPath,
  statusCode: fc.constantFrom(null, "check_email", "unknown_status"),
});

const anyState = {
  canUseEmailCode: false,
  mode: "signin" as const,
  next: "/w/acme",
  statusCode: null,
};

function withPanel<T>(props: PanelProps, read: (panel: HTMLElement) => T) {
  const { container, unmount } = render(<AuthEntryPanel {...props} />);
  try {
    return read(container);
  } finally {
    unmount();
  }
}

describe("AuthEntryPanel invariants", () => {
  // Fix: 07a87f14 (#266)
  it("explains every non-empty error code with a non-empty message", () => {
    fc.assert(
      fc.property(panelState, errorCode, (state, code) => {
        const message = withPanel({ ...state, errorCode: code }, (panel) =>
          panel.querySelector('[role="alert"]')?.textContent?.trim(),
        );
        // A sentence for people, not a stringified undefined or inherited function.
        expect(message, `message for ${JSON.stringify(code)}`).toMatch(/^[A-Z].*[a-z].*\.$/);
        expect(message).not.toMatch(/undefined|\[object|native code/);
      }),
      { numRuns: 60, examples: [[anyState, "not_a_known_code"]] },
    );
  });

  // Fix: f1417ae8 (#1042)
  it("offers one way back per step: to email entry from the code step, home otherwise", () => {
    fc.assert(
      fc.property(
        panelState,
        fc.option(fc.constantFrom(...knownCodes, "unknown"), { nil: null }),
        fc.constantFrom(null, "site-key"),
        (state, code, captchaSiteKey) => {
          withPanel({ ...state, captchaSiteKey, errorCode: code }, (panel) => {
            const onCodeStep = panel.querySelector('input[name="tokenDigit"]') !== null;
            // Links to hCaptcha's own policies leave the site and go nowhere back.
            const internal = [...panel.querySelectorAll("a")]
              .map((link) => link.getAttribute("href") ?? "")
              .filter((href) => href.startsWith("/"))
              .map((href) => new URL(href, "https://wallie.test"));
            const signUp = (url: URL) => url.searchParams.get("mode") === "signup";

            if (onCodeStep) {
              expect(internal.map(({ pathname }) => pathname)).toEqual(["/login"]);
              expect(internal[0].searchParams.get("next") ?? "/").toBe(state.next);
              expect(signUp(internal[0])).toBe(state.mode === "signup");
            } else {
              const [home, crossLinks] = [
                internal.filter(({ pathname }) => pathname === "/"),
                internal.filter(({ pathname }) => pathname !== "/"),
              ];
              expect(home).toHaveLength(1);
              // The only other link switches between signing in and signing up.
              expect(crossLinks.map(signUp)).toEqual([state.mode !== "signup"]);
            }
          });
        },
      ),
      {
        numRuns: 60,
        examples: [
          [{ ...anyState, canUseEmailCode: true, statusCode: "check_email" }, null, null],
          [{ ...anyState, canUseEmailCode: true }, "email_code_failed", "site-key"],
        ],
      },
    );
  });
});
