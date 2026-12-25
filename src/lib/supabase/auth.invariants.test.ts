import {
  AuthApiError,
  AuthInvalidJwtError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { getSupabaseAuthIdentityOrNull, getSupabaseUserOrNull } from "./auth";

/** Both session lookups, with the auth error either returned or thrown by the client. */
const lookups: [string, (error: unknown) => Promise<unknown>][] = [
  [
    "getUser returns",
    (error) =>
      getSupabaseUserOrNull({
        auth: { getUser: () => Promise.resolve({ data: { user: null }, error }) },
      }),
  ],
  [
    "getUser throws",
    (error) => getSupabaseUserOrNull({ auth: { getUser: () => Promise.reject(error) } }),
  ],
  [
    "getClaims returns",
    (error) =>
      getSupabaseAuthIdentityOrNull({
        auth: { getClaims: () => Promise.resolve({ data: null, error }) },
      }),
  ],
  [
    "getClaims throws",
    (error) => getSupabaseAuthIdentityOrNull({ auth: { getClaims: () => Promise.reject(error) } }),
  ],
];

async function expectSignedOut(error: unknown) {
  for (const [label, lookup] of lookups) {
    await expect(lookup(error), label).resolves.toBeNull();
  }
}

async function expectSurfaced(error: unknown) {
  for (const [label, lookup] of lookups) {
    await expect(lookup(error), label).rejects.toBe(error);
  }
}

const status = fc.constantFrom(400, 401, 403, 404, 500);
/** Text that says nothing about the session, so that only the signal under test can classify it. */
const neutralText = fc.stringMatching(/^[0-9 ]{0,12}$/);
const outageCodes = [
  "bad_json",
  "conflict",
  "hook_timeout",
  "insufficient_aal",
  "over_request_rate_limit",
  "request_timeout",
  "unexpected_failure",
  "validation_failed",
];

describe("Supabase session lookup errors", () => {
  // Fix: cc71710d. Refresh-token answers of the Auth server, with and without an error code.
  it("treats a visitor with any missing, revoked or malformed refresh token as signed out, and surfaces outages", async () => {
    const refreshFailure = fc.constantFrom<[string | undefined, string]>(
      ["refresh_token_not_found", "Invalid Refresh Token: Refresh Token Not Found"],
      [undefined, "Invalid Refresh Token: Refresh Token Not Found"],
      [undefined, "Refresh Token Not Found"],
      [undefined, "Invalid Refresh Token"],
      ["user_banned", "Invalid Refresh Token: User Banned"],
      ["session_not_found", "Session from session_id claim in JWT does not exist"],
      ["invalid_grant", "Token has been revoked"],
    );
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc
            .tuple(refreshFailure, status)
            .map(([[code, message], http]) => new AuthApiError(message, http, code)),
          fc.constant(new AuthSessionMissingError()),
        ),
        fc.oneof(
          fc
            .tuple(fc.constantFrom(...outageCodes), status, neutralText)
            .map(([code, http, text]) => new AuthApiError(text, http, code)),
          neutralText.map((text) => new AuthRetryableFetchError(text, 503)),
          neutralText.map((text) => new TypeError(`fetch failed ${text}`)),
        ),
        async (dead, outage) => {
          await expectSignedOut(dead);
          await expectSurfaced(outage);
        },
      ),
    );
  });

  // Fix: 4f6dd052 (#274)
  it("signs out on every unusable-session error code alone, and surfaces outage codes", async () => {
    const deadCodes = [
      "bad_jwt",
      "invalid_grant",
      "invalid_jwt",
      "refresh_token_already_used",
      "refresh_token_not_found",
      "session_expired",
      "session_not_found",
      // An unexpired token whose user was deleted.
      "user_not_found",
    ];
    for (const code of [...deadCodes, ...outageCodes]) {
      const check = deadCodes.includes(code) ? expectSignedOut : expectSurfaced;
      await fc.assert(
        fc.asyncProperty(neutralText, status, (message, http) =>
          check(new AuthApiError(message, http, code)),
        ),
        { numRuns: 10 },
      );
    }
  });

  // Fix: 4f6dd052 (#274). These messages also arrive from servers that send no error code.
  it("signs out on every unusable-session message alone, whatever text surrounds it", async () => {
    for (const phrase of [
      "Auth session missing",
      "Invalid JWT",
      "Invalid Refresh Token",
      "JWT has expired",
      "Refresh Token Not Found",
    ]) {
      await fc.assert(
        fc.asyncProperty(neutralText, neutralText, status, async (before, after, http) => {
          await expectSignedOut(new AuthApiError(before + phrase + after, http, undefined));
          await expectSurfaced(new AuthApiError(before + after, http, undefined));
        }),
        { numRuns: 10 },
      );
    }
  });

  // Fix: 4f6dd052 (#274)
  it("signs out on every unusable-session error class alone, even when its code and message are lost", async () => {
    for (const { name } of [new AuthSessionMissingError(), new AuthInvalidJwtError("")]) {
      await fc.assert(
        fc.asyncProperty(neutralText, async (message) => {
          await expectSignedOut({ message, name });
          await expectSurfaced({ message, name: "AuthRetryableFetchError" });
        }),
        { numRuns: 10 },
      );
    }
  });
});
