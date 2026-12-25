import fc from "fast-check";
import { RequestCookies } from "next/dist/server/web/spec-extension/cookies";
import { RequestCookiesAdapter } from "next/dist/server/web/spec-extension/adapters/request-cookies";
import { describe, expect, it, vi } from "vitest";

type CookieToSet = { name: string; options?: object; value: string };
type CookieAdapter = { cookies: { setAll: (cookies: CookieToSet[]) => void } };

const createServerClient = vi.hoisted(() =>
  vi.fn((_url: string, _key: string, options: CookieAdapter) => options),
);
vi.mock("@supabase/ssr", () => ({ createServerClient }));

import { createSupabaseServerClient } from "./server";

type CookieStore = NonNullable<Parameters<typeof createSupabaseServerClient>[1]>;

async function cookieWriter(store: CookieStore) {
  await createSupabaseServerClient(
    {
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    },
    store,
  );
  return createServerClient.mock.lastCall![2].cookies.setAll;
}

const cookiesToSet = fc.array(
  fc.record(
    {
      name: fc.integer({ min: 0, max: 9 }).map((chunk) => `sb-example-auth-token.${chunk}`),
      options: fc.record({ maxAge: fc.nat(), path: fc.constant("/") }, { requiredKeys: [] }),
      value: fc.string(),
    },
    { requiredKeys: ["name", "value"] },
  ),
  { minLength: 1, maxLength: 6 },
);

describe("Supabase server client cookie writes", () => {
  // Fix: cc71710d. The store is the one Next.js hands to a Server Component.
  it("never throws for any cookies Supabase writes to a Server Component's read-only store", async () => {
    await fc.assert(
      fc.asyncProperty(cookiesToSet, async (cookies) => {
        const store = RequestCookiesAdapter.seal(new RequestCookies(new Headers()));
        const setAll = await cookieWriter(store as unknown as CookieStore);
        expect(() => setAll(cookies)).not.toThrow();
      }),
    );
  });

  // Fix: cc71710d
  it("throws every other error that also stops a plain cookie write, and otherwise writes every cookie", async () => {
    await fc.assert(
      fc.asyncProperty(
        cookiesToSet,
        fc.option(
          fc.oneof(
            fc.string(),
            fc.constantFrom("Cookies can only be modified in", "Server Action", "read-only"),
          ),
        ),
        fc.boolean(),
        async (cookies, failure, onlyWithOptions) => {
          const written: CookieToSet[] = [];
          const error = new Error(failure ?? "");
          const setAll = await cookieWriter({
            getAll: () => [],
            set: (name: string, value: string, options?: object) => {
              if (failure !== null && (options || !onlyWithOptions)) throw error;
              written.push({ name, options, value });
            },
          });
          if (failure === null || onlyWithOptions) {
            setAll(cookies);
            // A store that refuses the options still gets the name and value.
            const expected = cookies.map(({ name, options, value }) =>
              failure === null ? { name, options, value } : { name, value },
            );
            expect(written).toEqual(expected);
          } else {
            expect(() => setAll(cookies)).toThrow(error);
          }
        },
      ),
    );
  });
});
