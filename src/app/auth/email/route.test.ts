import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { emailCodeAuthCookieName, emailSignInRetryCookieName } from "@/lib/auth-email-code-cookie";
import {
  createSessionSearchContinuation,
  readSessionSearchContinuation,
  sessionSearchCookieName,
} from "@/lib/session-search-continuation";

const mocked = vi.hoisted(() => ({
  createSupabaseServerClient: vi.fn(),
  signInWithOtp: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocked.createSupabaseServerClient,
}));

import { POST } from "@/app/auth/email/route";

function createEmailRequest(input: {
  captchaToken?: string;
  cookie?: string;
  email: string;
  mode?: string;
  next?: string;
}) {
  const body = new FormData();

  body.set("email", input.email);
  body.set("next", input.next ?? "/");
  if (input.mode !== undefined) body.set("mode", input.mode);
  if (input.captchaToken !== undefined) body.set("captchaToken", input.captchaToken);

  return new NextRequest("http://localhost:3000/auth/email", {
    body,
    headers: input.cookie
      ? { cookie: `${sessionSearchCookieName}=${encodeURIComponent(input.cookie)}` }
      : undefined,
    method: "POST",
  });
}

describe("POST /auth/email", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://wallie.dev");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    mocked.createSupabaseServerClient.mockReset();
    mocked.signInWithOtp.mockReset();
  });

  it("rotates the same-browser search marker without sending the filter to the email provider", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({
      auth: { signInWithOtp: mocked.signInWithOtp },
    });
    mocked.signInWithOtp.mockResolvedValue({ error: null });
    const attempt = createSessionSearchContinuation(
      "/w/acme/sessions?scope=all",
      "private phrase",
    )!;
    const response = await POST(
      createEmailRequest({
        email: "member@example.test",
        next: attempt.next + "&q=other+private+phrase",
        cookie: attempt.cookie,
      }),
    );
    const sent = new URL(mocked.signInWithOtp.mock.calls[0]![0].options.emailRedirectTo);
    const login = new URL(response.headers.get("location")!);
    const next = sent.searchParams.get("next")!;
    expect(sent.href).not.toContain("private");
    expect(next).not.toContain("q=");
    expect(next).not.toBe(attempt.next);
    expect(login.searchParams.get("next")).toBe(next);
    expect(
      readSessionSearchContinuation(next, response.cookies.get(sessionSearchCookieName)?.value),
    ).toBe("private phrase");
    expect(readSessionSearchContinuation(next, attempt.cookie)).toBeNull();
  });
  it("redirects back to login with check-email status and stores normalized email in a cookie", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({
      auth: {
        signInWithOtp: mocked.signInWithOtp,
      },
    });
    mocked.signInWithOtp.mockResolvedValue({ error: null });

    const response = await POST(
      createEmailRequest({
        email: "Owner@Example.com",
        next: "/w/acme",
      }),
    );

    expect(mocked.signInWithOtp).toHaveBeenCalledWith({
      email: "owner@example.com",
      options: {
        emailRedirectTo: "https://wallie.dev/auth/confirm?next=%2Fw%2Facme",
      },
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/login?next=%2Fw%2Facme&status=check_email",
    );
    expect(response.headers.get("set-cookie")).toContain(
      `${emailCodeAuthCookieName}=owner%40example.com`,
    );
  });

  it("sends the visitor's CAPTCHA token to Supabase when CAPTCHA is configured", async () => {
    vi.stubEnv("WALLIE_HCAPTCHA_SITE_KEY", "site-key");
    mocked.createSupabaseServerClient.mockResolvedValue({
      auth: { signInWithOtp: mocked.signInWithOtp },
    });
    mocked.signInWithOtp.mockResolvedValue({ error: null });

    const response = await POST(
      createEmailRequest({ email: "owner@example.com", captchaToken: " visitor-token " }),
    );

    expect(mocked.signInWithOtp).toHaveBeenCalledWith({
      email: "owner@example.com",
      options: {
        captchaToken: "visitor-token",
        emailRedirectTo: "https://wallie.dev/auth/confirm?next=%2F",
      },
    });
    expect(new URL(response.headers.get("location")!).searchParams.get("status")).toBe(
      "check_email",
    );
  });

  it("refuses a send without a CAPTCHA token before calling Supabase", async () => {
    vi.stubEnv("WALLIE_HCAPTCHA_SITE_KEY", "site-key");

    const response = await POST(createEmailRequest({ email: "Owner@Example.com" }));

    expect(mocked.createSupabaseServerClient).not.toHaveBeenCalled();
    expect(mocked.signInWithOtp).not.toHaveBeenCalled();
    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("error")).toBe("captcha_failed");
    expect(response.cookies.get(emailSignInRetryCookieName)?.value).toBe(
      `${location.searchParams.get("retry")}:owner@example.com`,
    );
    expect(response.cookies.get(emailCodeAuthCookieName)).toBeUndefined();
  });

  it("reports a token Supabase rejects as a CAPTCHA failure", async () => {
    vi.stubEnv("WALLIE_HCAPTCHA_SITE_KEY", "site-key");
    mocked.createSupabaseServerClient.mockResolvedValue({
      auth: { signInWithOtp: mocked.signInWithOtp },
    });
    mocked.signInWithOtp.mockResolvedValue({
      error: { code: "captcha_failed", message: "captcha protection: request disallowed" },
    });

    const response = await POST(
      createEmailRequest({ email: "owner@example.com", captchaToken: "stale-token" }),
    );

    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("error")).toBe("captcha_failed");
    expect(response.cookies.get(emailCodeAuthCookieName)).toBeUndefined();
  });

  it("ignores a submitted CAPTCHA token when CAPTCHA is not configured", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({
      auth: { signInWithOtp: mocked.signInWithOtp },
    });
    mocked.signInWithOtp.mockResolvedValue({ error: null });

    await POST(createEmailRequest({ email: "owner@example.com", captchaToken: "unused" }));

    expect(mocked.signInWithOtp).toHaveBeenCalledWith({
      email: "owner@example.com",
      options: { emailRedirectTo: "https://wallie.dev/auth/confirm?next=%2F" },
    });
  });

  it("keeps the editable retry address without starting a pending code request when send fails", async () => {
    mocked.createSupabaseServerClient.mockResolvedValue({
      auth: {
        signInWithOtp: mocked.signInWithOtp,
      },
    });
    mocked.signInWithOtp.mockResolvedValue({
      error: { message: "Email rate limit exceeded" },
    });

    const response = await POST(
      createEmailRequest({
        email: "Owner@Example.com",
        next: "/w/acme",
      }),
    );

    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/w/acme");
    expect(location.searchParams.get("error")).toBe("email_sign_in_failed");
    expect(location.searchParams.get("retry")).toBeTruthy();
    expect(location.href).not.toContain("example.com");
    expect(response.cookies.get(emailSignInRetryCookieName)?.value).toBe(
      `${location.searchParams.get("retry")}:owner@example.com`,
    );
    expect(response.cookies.get(emailCodeAuthCookieName)).toBeUndefined();
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    expect(response.headers.get("set-cookie")).not.toContain("Email rate limit exceeded");
  });

  it("returns every sign-up redirect to the sign-up entry with its return path", async () => {
    vi.stubEnv("WALLIE_HCAPTCHA_SITE_KEY", "site-key");
    const missingEmail = new URL(
      (await POST(createEmailRequest({ email: "", mode: "signup", next: "/w/acme" }))).headers.get(
        "location",
      )!,
    );
    const missingCaptcha = new URL(
      (
        await POST(
          createEmailRequest({ email: "new@example.com", mode: "signup", next: "/w/acme" }),
        )
      ).headers.get("location")!,
    );
    mocked.createSupabaseServerClient.mockResolvedValue({
      auth: { signInWithOtp: mocked.signInWithOtp },
    });
    mocked.signInWithOtp.mockResolvedValueOnce({ error: { message: "Signups not allowed" } });
    const failedSend = new URL(
      (
        await POST(
          createEmailRequest({
            captchaToken: "token",
            email: "new@example.com",
            mode: "signup",
            next: "/w/acme",
          }),
        )
      ).headers.get("location")!,
    );

    for (const [location, error] of [
      [missingEmail, "email_sign_in_failed"],
      [missingCaptcha, "captcha_failed"],
      [failedSend, "email_sign_in_failed"],
    ] as const) {
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("mode")).toBe("signup");
      expect(location.searchParams.get("next")).toBe("/w/acme");
      expect(location.searchParams.get("error")).toBe(error);
    }

    mocked.signInWithOtp.mockResolvedValueOnce({ error: null });
    const sent = await POST(
      createEmailRequest({
        captchaToken: "token",
        email: "new@example.com",
        mode: "signup",
        next: "/w/acme",
      }),
    );
    expect(sent.headers.get("location")).toBe(
      "http://localhost:3000/login?mode=signup&next=%2Fw%2Facme&status=check_email",
    );
  });

  it("ignores an unknown mode and returns to sign-in", async () => {
    const response = await POST(createEmailRequest({ email: "", mode: "admin", next: "/w/acme" }));

    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/login?next=%2Fw%2Facme&error=email_sign_in_failed",
    );
  });
});
