import fc from "fast-check";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ client: vi.fn(), signInWithOtp: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocks.client }));

import { POST } from "./route";

const origin = "https://wallie.example.test";
const blank = fc.constantFrom("", " ", "   ", "\t", "\n", " \r\n ", "\u00a0");
const token = fc.stringMatching(/^[A-Za-z0-9_.-]{1,60}$/);

describe("POST /auth/email", () => {
  afterEach(() => vi.unstubAllEnvs());

  // Fix: 15adc384 (#1041)
  it("makes no Supabase Auth call without a CAPTCHA token while a site key is configured, and passes the token on otherwise", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          siteKey: fc.oneof(
            { weight: 3, arbitrary: fc.uuid() },
            { weight: 1, arbitrary: fc.constantFrom(undefined, "", "  ") },
          ),
          captchaToken: fc.oneof(
            fc.constant(undefined),
            blank,
            token,
            fc.tuple(blank, token, blank).map((parts) => parts.join("")),
          ),
          mode: fc.constantFrom(undefined, "signin", "signup"),
          next: fc.constantFrom(undefined, "/", "/invite/example", "/w/acme"),
          user: fc.stringMatching(/^[a-z0-9]{1,12}$/),
        }),
        async ({ siteKey, captchaToken, mode, next, user }) => {
          vi.stubEnv("WALLIE_HCAPTCHA_SITE_KEY", siteKey);
          mocks.signInWithOtp.mockReset().mockResolvedValue({ error: null });
          mocks.client
            .mockReset()
            .mockResolvedValue({ auth: { signInWithOtp: mocks.signInWithOtp } });
          const email = `${user}@example.test`;
          const body = new URLSearchParams({ email });
          for (const [name, value] of Object.entries({ captchaToken, mode, next })) {
            if (value !== undefined) body.set(name, value);
          }
          const response = await POST(
            new NextRequest(`${origin}/auth/email`, { method: "POST", body }),
          );
          const result = new URL(response.headers.get("location")!).searchParams;

          const configured = Boolean(siteKey?.trim());
          const proof = captchaToken?.trim();
          if (configured && !proof) {
            expect(mocks.signInWithOtp).not.toHaveBeenCalled();
            expect(mocks.client).not.toHaveBeenCalled();
            expect(result.get("error")).toBe("captcha_failed");
            return;
          }
          expect(mocks.signInWithOtp).toHaveBeenCalledTimes(1);
          const [request] = mocks.signInWithOtp.mock.calls[0];
          expect(request.email).toBe(email);
          expect(request.options.captchaToken).toBe(configured ? proof : undefined);
          expect(result.get("status")).toBe("check_email");
        },
      ),
      { numRuns: 200 },
    );
  });
});
