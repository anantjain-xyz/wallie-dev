import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import fc from "fast-check";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ exchangeCodeForSession: vi.fn(), verifyOtp: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth }) }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => null }));

import { GET } from "./route";

const origin = "https://wallie.example.test";
const next = "/invite/example-token";
const token = fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/);

async function open(params: Record<string, string | undefined>, failure: boolean) {
  const result = { error: failure ? new Error("rejected by Supabase") : null };
  auth.exchangeCodeForSession.mockReset().mockResolvedValue(result);
  auth.verifyOtp.mockReset().mockResolvedValue(result);
  const url = new URL("/auth/confirm", origin);
  for (const [name, value] of Object.entries({ next, ...params })) {
    if (value !== undefined) url.searchParams.set(name, value);
  }
  const response = await GET(new NextRequest(url));
  return {
    exchanged: auth.exchangeCodeForSession.mock.calls,
    verified: auth.verifyOtp.mock.calls,
    location: response.headers.get("location"),
  };
}

const signedIn = `${origin}${next}`;
const rejected = `${origin}/login?error=auth_confirmation_failed&next=${encodeURIComponent(next)}`;

describe("GET /auth/confirm", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", origin));

  // Fix: 214398f9
  it("tries the exchange that matches the link and shows the error page only when neither credential is present or the exchange fails", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(fc.oneof(token, fc.constant("")), { nil: undefined }),
        fc.option(fc.oneof(token, fc.constant("")), { nil: undefined }),
        fc.constantFrom("email", "recovery", "invite", undefined),
        fc.boolean(),
        async (code, tokenHash, type, failure) => {
          const seen = await open({ code, token_hash: tokenHash, type }, failure);
          const byHash = !code && Boolean(tokenHash && type);
          expect(seen).toEqual({
            exchanged: code ? [[code]] : [],
            verified: byHash ? [[{ token_hash: tokenHash, type }]] : [],
            location: (code || byHash) && !failure ? signedIn : rejected,
          });
        },
      ),
    );
  });

  // Fix: 3e2dc560 (#181)
  it("verifies every link type our email templates send and the older magiclink type, and no unknown type", async () => {
    const templates = path.join(process.cwd(), "supabase/templates/auth");
    const html = readdirSync(templates)
      .map((file) => readFileSync(path.join(templates, file), "utf8"))
      .join("\n");
    const links = /\.TokenHash \}\}&amp;type=([a-z_]+)(?![\w{])/g;
    const sent = [...html.matchAll(links)].map((match) => match[1]);
    // Every use of the token must be in a link whose type this scan could read.
    expect(sent).toHaveLength(html.split("TokenHash").length - 1);
    expect(sent).toContain("email");
    const supported = new Set(["email", "recovery", "invite"]);
    const providerTypes = [...supported, "magiclink", "signup", "email_change"];

    for (const type of new Set([...sent, ...supported, "magiclink"])) {
      await fc.assert(
        fc.asyncProperty(token, async (tokenHash) => {
          const seen = await open({ token_hash: tokenHash, type }, false);
          const expected = type === "magiclink" ? "email" : type;
          expect(supported).toContain(expected);
          expect(seen.verified, `type=${type}`).toEqual([
            [{ token_hash: tokenHash, type: expected }],
          ]);
          expect(seen.location).toBe(signedIn);
        }),
        { numRuns: 20 },
      );
    }

    const unknown = fc
      .oneof(fc.string(), fc.constantFrom("Email", "MAGICLINK", "email ", "sms", "__proto__"))
      .filter((type) => !providerTypes.includes(type));
    await fc.assert(
      fc.asyncProperty(token, unknown, async (tokenHash, type) => {
        const seen = await open({ token_hash: tokenHash, type }, false);
        expect(seen).toEqual({ exchanged: [], verified: [], location: rejected });
      }),
    );
  });
});
