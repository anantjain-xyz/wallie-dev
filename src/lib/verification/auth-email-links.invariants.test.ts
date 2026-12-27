import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const mocked = vi.hoisted(() => ({ signInWithOtp: vi.fn(), verifyOtp: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      exchangeCodeForSession: async () => ({ error: new Error("No PKCE verifier here.") }),
      signInWithOtp: mocked.signInWithOtp,
      verifyOtp: mocked.verifyOtp,
    },
  }),
}));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => null }));

import { GET } from "@/app/auth/confirm/route";
import { POST } from "@/app/auth/email/route";
import { buildWorkspaceInvitationAcceptUrl } from "@/lib/workspace-invitations/server";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "../../..", path), "utf8");
const origin = "https://wallie.dev";
const token = fc.stringMatching(/^(?:pkce_)?[a-f0-9]{56}$/);
const segment = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,12}$/);
const query = fc.dictionary(
  fc.constantFrom("tab", "q", "type", "code", "token_hash"),
  fc.string({ maxLength: 8 }),
);
/** App paths a sign-in may return to, except /w/ pages, which have their own rewrite rules. */
const nextPath = fc
  .tuple(
    fc.array(segment, { minLength: 1, maxLength: 4 }).filter(([first]) => first !== "w"),
    query,
  )
  .map(([segments, params]) => {
    const search = new URLSearchParams(params).toString();
    return `/${segments.join("/")}${search ? `?${search}` : ""}`;
  });

/** The link targets and the printed addresses of a template expanded as Supabase Auth does. */
function links(template: string, redirectTo: string, tokenHash: string, verifyType: string) {
  const values: Record<string, string> = {
    ConfirmationURL: `https://project.supabase.co/auth/v1/verify?token=${tokenHash}&type=${verifyType}&redirect_to=${encodeURIComponent(redirectTo)}`,
    RedirectTo: redirectTo,
    SiteURL: origin,
    Token: "12345678",
    TokenHash: tokenHash,
  };
  const html = template.replace(/\{\{\s*\.(\w+)\s*\}\}/g, (_, name: string) =>
    (values[name] ?? `unknown-${name}`).replaceAll("&", "&amp;"),
  );
  const targets = [...html.matchAll(/\bhref="([^"]*)"/g)].map(([, href]) => href);
  const printed = html.replace(/<[^>]*>/g, " ").match(/https?:\/\/[^\s<]+/g) ?? [];
  return [...targets, ...printed].map((url) => url.replaceAll("&amp;", "&"));
}

async function follow(href: string) {
  mocked.verifyOtp.mockReset().mockResolvedValue({ error: null });
  const url = new URL(href);
  expect(`${url.origin}${url.pathname}`).toBe(`${origin}/auth/confirm`);
  const response = await GET(new NextRequest(url));
  return { location: response.headers.get("location"), verified: mocked.verifyOtp.mock.calls };
}

describe("auth email links", () => {
  beforeAll(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
  });
  afterAll(() => vi.unstubAllEnvs());

  // Fix: 3e2dc560 (#181)
  // Supabase Auth sends confirmation.html instead to a new address while email confirmations are on.
  it.each([
    ["magic-link", "magic_link", "magiclink"],
    ["confirmation", "confirmation", "signup"],
  ])(
    "signs in from every link and printed address of the %s email with the emailed token hash and returns to the requested page",
    async (_, file, verifyType) => {
      const template = read(`supabase/templates/auth/${file}.html`);
      await fc.assert(
        fc.asyncProperty(nextPath, token, async (next, tokenHash) => {
          mocked.signInWithOtp.mockReset().mockResolvedValue({ error: null });
          const body = new FormData();
          body.set("email", "member@example.test");
          body.set("next", next);
          await POST(new NextRequest(`${origin}/auth/email`, { body, method: "POST" }));
          const { emailRedirectTo } = mocked.signInWithOtp.mock.calls[0][0].options;
          const urls = links(template, emailRedirectTo, tokenHash, verifyType);
          expect(urls.length).toBeGreaterThan(0);
          for (const href of urls) {
            expect(await follow(href)).toEqual({
              location: `${origin}${next}`,
              verified: [[{ token_hash: tokenHash, type: "email" }]],
            });
          }
        }),
        { numRuns: 40 },
      );
    },
  );

  it.each(["magic_link", "confirmation"])(
    "shows the code that the sign-in screen asks for in the %s email",
    (name) => {
      expect(read(`supabase/templates/auth/${name}.html`)).toMatch(/>\s*\{\{ \.Token \}\}\s*</);
    },
  );

  // Fix: 3e2dc560 (#181)
  it("accepts every link and printed address of the invitation email with the emailed token hash and opens that invitation", async () => {
    const template = read("supabase/templates/auth/invite.html");
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[\w-]{43}$/), token, async (invitation, tokenHash) => {
        const urls = links(
          template,
          buildWorkspaceInvitationAcceptUrl(invitation),
          tokenHash,
          "invite",
        );
        expect(urls.length).toBeGreaterThan(0);
        for (const href of urls) {
          expect(await follow(href)).toEqual({
            location: `${origin}/invite/${invitation}`,
            verified: [[{ token_hash: tokenHash, type: "invite" }]],
          });
        }
      }),
      { numRuns: 40 },
    );
  });

  // Fix: 3e2dc560 (#181)
  it("allows a confirmation redirect with any return path from every local origin Supabase Auth lists", () => {
    const list = /^additional_redirect_urls = (\[[^\]]*\])/m.exec(read("supabase/config.toml"))![1];
    const allowed = JSON.parse(list.replace(/,\s*\]$/, "]")) as string[];
    const origins = [
      ...new Set(allowed.map((entry) => new URL(entry.replaceAll("*", "x")).origin)),
    ];
    expect(origins.length).toBeGreaterThan(0);
    // Supabase Auth globs: ** matches anything, * stops at a separator.
    const patterns = allowed.map(
      (entry) =>
        new RegExp(
          `^${entry
            .split(/(\*\*|\*)/)
            .map((part) =>
              part === "**"
                ? ".*"
                : part === "*"
                  ? "[^./]*"
                  : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
            )
            .join("")}$`,
          "s",
        ),
    );
    fc.assert(
      fc.property(nextPath, (next) => {
        for (const listed of origins) {
          const url = new URL("/auth/confirm", listed);
          url.searchParams.set("next", next);
          expect(
            patterns.some((pattern) => pattern.test(url.toString())),
            url.toString(),
          ).toBe(true);
        }
      }),
    );
  });
});
