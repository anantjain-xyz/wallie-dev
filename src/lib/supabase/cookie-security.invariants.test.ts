import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { updateSupabaseSession } from "./middleware";
import { createSupabaseServerClient } from "./server";

// The real Supabase client runs; only its HTTP requests are answered here.
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const user = { id: "00000000-0000-4000-8000-000000000001", aud: "authenticated" };
const inOneHour = () => Math.floor(Date.now() / 1000) + 3600;
const session = (expiresAt: number) => ({
  access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ exp: expiresAt, sub: user.id })}.c2ln`,
  expires_at: expiresAt,
  expires_in: 3600,
  refresh_token: "refresh-token",
  token_type: "bearer",
  user,
});
const publicEnv = {
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
};

async function signIn(appUrl: string | undefined) {
  const written: { options?: object; value: string }[] = [];
  const client = await createSupabaseServerClient(
    { ...publicEnv, NEXT_PUBLIC_APP_URL: appUrl },
    {
      getAll: () => [],
      set: (_name: string, value: string, options?: object) =>
        void written.push({ options, value }),
    },
  );
  await client.auth.verifyOtp({ email: "member@example.test", token: "123456", type: "email" });
  return written
    .filter(({ value }) => value)
    .map(({ options }) => (options as { secure?: boolean }).secure ?? false);
}

async function refresh(appUrl: string | undefined) {
  for (const [name, value] of Object.entries({ ...publicEnv, NEXT_PUBLIC_APP_URL: appUrl })) {
    vi.stubEnv(name, value);
  }
  // A proxy that ends TLS hands the app a plain-http request.
  const request = new NextRequest("http://127.0.0.1:3000/", {
    headers: { cookie: `sb-example-auth-token=base64-${encode(session(1))}` },
  });
  const response = await updateSupabaseSession(request);
  return response.cookies
    .getAll()
    .filter(({ value }) => value)
    .map(({ secure }) => secure ?? false);
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
    Response.json(String(input).includes("/auth/v1/user") ? user : session(inOneHour())),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Supabase session cookies", () => {
  it("are Secure exactly when the app is served over https, at sign-in and when refreshed", async () => {
    const host = fc.oneof(fc.domain(), fc.constantFrom("localhost:3000", "192.168.1.20:3000"));
    const appUrl = fc.oneof(
      fc.tuple(fc.constantFrom("http", "https"), host).map(([scheme, at]) => `${scheme}://${at}`),
      // The public Supabase settings can be read without the app URL.
      fc.constant(undefined),
    );
    await fc.assert(
      fc.asyncProperty(appUrl, async (url) => {
        const secure = url?.startsWith("https:") ?? false;
        for (const cookies of [await signIn(url), await refresh(url)]) {
          expect(cookies.length).toBeGreaterThan(0);
          expect(cookies).toEqual(cookies.map(() => secure));
        }
      }),
      {
        examples: [["https://wallie.example.test"], ["http://localhost:3000"], [undefined]],
        numRuns: 40,
      },
    );
  });
});
