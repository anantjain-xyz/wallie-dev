import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";
import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type CookieAdapter = {
  cookies: { setAll: (cookies: { name: string; value: string; options: object }[]) => void };
};

const ssr = vi.hoisted(() => ({ createServerClient: vi.fn() }));
vi.mock("@supabase/ssr", () => ssr);

import { updateSupabaseSession } from "./middleware";

const base = "sb-example-auth-token";
const authCookie = fc.constantFrom(
  base,
  ...[0, 1, 2, 3, 4].map((chunk) => `${base}.${chunk}`),
  `${base}-code-verifier`,
  `${base}-code-verifier.0`,
);
const otherCookie: fc.Arbitrary<string> = fc.constantFrom(
  "theme",
  "sb-other-auth-token",
  "wallie-sidebar",
  "sb-example",
);

describe("Supabase session middleware cookies", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "publishable-key");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("WALLIE_TIMING_LOGS", "0");
  });
  afterEach(() => vi.unstubAllEnvs());

  // Fix: cc71710d
  it("clears every auth cookie of this project, and no other cookie, exactly when the session is dead", async () => {
    const deadSession = fc.constantFrom(
      new AuthSessionMissingError(),
      new AuthApiError("Refresh Token Not Found", 400, "refresh_token_not_found"),
      new AuthApiError("Session does not exist", 403, "session_not_found"),
      new AuthApiError("Invalid Refresh Token", 400, undefined),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.option(deadSession, { freq: 3 }),
        fc.uniqueArray(authCookie, { maxLength: 6 }),
        fc.constantFrom(base, `${base}.0`),
        fc.uniqueArray(otherCookie),
        fc.boolean(),
        async (error, authNames, sessionCookie, otherNames, rotatesFirst) => {
          const names = [...new Set([...authNames, sessionCookie, ...otherNames])];
          ssr.createServerClient.mockImplementation(
            (_url: string, _key: string, { cookies }: CookieAdapter) => ({
              auth: {
                getClaims: async () => {
                  if (rotatesFirst) {
                    cookies.setAll([{ name: `${base}.4`, value: "rotated", options: {} }]);
                  }
                  return error
                    ? { data: null, error }
                    : { data: { claims: { sub: "user" }, header: {} }, error: null };
                },
              },
            }),
          );
          const request = new NextRequest("http://localhost:3000/", {
            headers: { cookie: names.map((name) => `${name}=value`).join("; ") },
          });

          const response = await updateSupabaseSession(request);

          const cleared = response.cookies
            .getAll()
            .filter(({ maxAge, value }) => value === "" && maxAge === 0)
            .map(({ name }) => name);
          const present = new Set(rotatesFirst ? [...names, `${base}.4`] : names);
          const dead = [...present].filter((name) => !otherNames.includes(name));
          expect(cleared.sort()).toEqual(error ? dead.sort() : []);
          expect(
            request.cookies
              .getAll()
              .map(({ name }) => name)
              .sort(),
          ).toEqual((error ? [...otherNames] : [...present]).sort());
        },
      ),
    );
  });
});
