// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

// The real client, without the page-wide instance the first case would leave behind.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const ssr = await importOriginal<typeof import("@supabase/ssr")>();
  return {
    ...ssr,
    createBrowserClient: (url: string, key: string, options: object) =>
      ssr.createBrowserClient(url, key, { ...options, isSingleton: false }),
  };
});

import { createSupabaseBrowserClient } from "./browser";

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Supabase session cookies written in the browser", () => {
  it.each([
    ["https:", true],
    ["http:", false],
  ])("on a page served over %s are Secure: %s", async (protocol, secure) => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    vi.stubGlobal("location", {
      hash: "",
      href: `${protocol}//wallie.test/`,
      protocol,
      search: "",
    });
    vi.stubGlobal("fetch", async () =>
      Response.json({
        access_token: `${encode({ alg: "HS256" })}.${encode({ exp: expiresAt, sub: "user" })}.c2ln`,
        expires_at: expiresAt,
        expires_in: 3600,
        refresh_token: "refresh-token",
        token_type: "bearer",
        user: { id: "user" },
      }),
    );
    const written = vi.spyOn(document, "cookie", "set");
    const client = createSupabaseBrowserClient({
      publishableKey: "publishable-key",
      url: "https://example.supabase.co",
    });

    await client.auth.verifyOtp({ email: "member@example.test", token: "123456", type: "email" });
    await client.auth.stopAutoRefresh();

    const cookies = written.mock.calls.map(([cookie]) => cookie);
    expect(cookies).not.toEqual([]);
    for (const cookie of cookies) expect(/;\s*Secure/i.test(cookie)).toBe(secure);
  });
});
