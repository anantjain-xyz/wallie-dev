import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AuthEntryPanel } from "@/components/auth/auth-entry-panel";

function countMatches(value: string, pattern: string) {
  return value.split(pattern).length - 1;
}

function renderPanel(props: Partial<Parameters<typeof AuthEntryPanel>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(AuthEntryPanel, {
      next: "/w/acme",
      ...props,
    }),
  );
}

describe("AuthEntryPanel", () => {
  it("hides the email code form until code has been requested", () => {
    const html = renderPanel();

    expect(html).not.toContain("Check your email");
    expect(html).not.toContain("Verify code");
    expect(html).not.toContain("Request a new email");
    expect(html).not.toContain('name="tokenDigit"');
  });

  it("presents a single page heading, context, visible email label, and method", () => {
    const html = renderPanel();

    expect(countMatches(html, "<h1")).toBe(1);
    expect(html).toContain("Sign in to Wallie");
    expect(html).toContain("Sign in to continue to the page you opened.");
    expect(html).not.toContain("Sign in with email");
    expect(html).toContain("Email address");
    expect(html).toContain("Send sign-in email");
    expect(html).toContain("a link and a 6-digit code");
    expect(html).toContain('aria-describedby="email-delivery"');
    expect(html).toContain('autoComplete="email"');
    expect(html).toContain('inputMode="email"');
    expect(html).toContain('class="grid gap-4"');
    expect(html).toContain("ui-button-primary min-h-11 w-full");
    expect(html).toContain("Back to Wallie");
  });

  it("links a new visitor from sign-in to sign-up, keeping the return path", () => {
    expect(renderPanel()).toContain("New to Wallie? ");
    expect(renderPanel()).toContain('href="/login?mode=signup&amp;next=%2Fw%2Facme"');
    expect(renderPanel()).toContain(">Create an account</a>");
    expect(renderPanel({ next: "/" })).toContain('href="/login?mode=signup"');
    expect(renderPanel()).not.toContain('name="mode"');
  });

  it("asks for an email to create an account in sign-up mode", () => {
    const html = renderPanel({ mode: "signup" });

    expect(countMatches(html, "<h1")).toBe(1);
    expect(html).toMatch(/<h1[^>]*>Create your Wallie account<\/h1>/);
    expect(html).toContain("Enter your email. We’ll send a link and a 6\u2011digit code.");
    expect(html).not.toContain("Sign in to continue to the page you opened.");
    expect(html).toContain("Email address");
    expect(html).toContain("No password needed.");
    expect(countMatches(html, "digit code")).toBe(1);
    expect(html).toContain("Continue with email");
    expect(html).not.toContain("Send sign-in email");
    expect(html).toContain('name="next" value="/w/acme"');
    expect(html).toContain('name="mode" value="signup"');
    expect(html).toContain("Already have an account? ");
    expect(html).toContain('href="/login?next=%2Fw%2Facme"');
    expect(html).toContain(">Sign in</a>");
    expect(html).not.toContain("Create an account");
    expect(renderPanel({ mode: "signup", next: "/" })).toContain('href="/login"');
  });

  it("keeps sign-up mode on the code step's way back", () => {
    const html = renderPanel({ canUseEmailCode: true, mode: "signup", statusCode: "check_email" });

    expect(html).toMatch(/<h1[^>]*>Check your email<\/h1>/);
    expect(html).toContain('action="/auth/code"');
    expect(html).toContain('name="mode" value="signup"');
    expect(html).toContain('href="/login?mode=signup&amp;next=%2Fw%2Facme"');
    expect(html).not.toContain("Already have an account?");
    expect(countMatches(html, "<a ")).toBe(1);
  });

  it("shows send failures in sign-up mode without leaving it", () => {
    const html = renderPanel({
      errorCode: "email_sign_in_failed",
      mode: "signup",
      retryEmail: "retry@example.test",
    });

    expect(html).toContain("Create your Wallie account");
    expect(html).toContain('role="alert" tabindex="-1"');
    expect(html).toContain('value="retry@example.test"');
    expect(html).toContain('name="mode" value="signup"');
  });

  it("explains the invited account without showing an address", () => {
    const html = renderPanel({ next: "/invite/fixture" });
    expect(html).toContain("Sign in with the email address that received the invitation.");
    expect(html).toContain('name="next" value="/invite/fixture"');
    expect(html).not.toContain("continue to the page you opened");
    expect(html).not.toContain("Create an account");
  });

  it("keeps the invitation copy in sign-up mode", () => {
    const html = renderPanel({ mode: "signup", next: "/invite/fixture" });

    expect(html).toContain("Sign in to Wallie");
    expect(html).toContain("Sign in with the email address that received the invitation.");
    expect(html).toContain("Send sign-in email");
    expect(html).not.toContain("Create your Wallie account");
    expect(html).not.toContain('name="mode"');
    expect(html).not.toContain("Already have an account?");
  });

  it("does not render social auth options", () => {
    const html = renderPanel();

    expect(html).not.toContain("Continue with Google");
    expect(html).not.toContain("Continue with GitHub");
    expect(html).not.toContain("/auth/oauth");
  });

  it("shows six code inputs without exposing the email form after sending email auth", () => {
    const html = renderPanel({
      canUseEmailCode: true,
      statusCode: "check_email",
    });

    expect(countMatches(html, "<h1")).toBe(1);
    expect(html).toMatch(/<h1[^>]*>Check your email<\/h1>/);
    expect(html).not.toContain("Sign in to Wallie");
    expect(html).toContain("Sign-in code");
    expect(html).toContain('aria-label="Six-digit sign-in code"');
    expect(html).toContain("Verify code");
    expect(html).toContain("ui-button-primary min-h-11 w-full");
    expect(html).toContain("Use a different email");
    expect(html).toContain('href="/login?next=%2Fw%2Facme"');
    expect(html).not.toContain('name="mode"');
    expect(html).not.toContain("Back to Wallie");
    expect(countMatches(html, "<a ")).toBe(1);
    expect(countMatches(html, 'name="tokenDigit"')).toBe(6);
    expect(countMatches(html, 'aria-label="Digit ')).toBe(6);
    expect(countMatches(html, 'inputMode="numeric"')).toBe(6);
    expect(countMatches(html, 'pattern="[0-9]*"')).toBe(6);
    expect(countMatches(html, 'maxLength="1"')).toBe(6);
    expect(html).toContain("Open the sign-in link in your email, or enter the 6-digit code below.");
    expect(html).not.toContain("Check your inbox for a secure sign-in link");
    expect(html).toContain('autoComplete="one-time-code"');
    expect(countMatches(html, 'autoComplete="off"')).toBe(5);
    expect(html).not.toContain("Send sign-in email");
    expect(html).not.toContain('name="email"');
    expect(html).not.toContain('type="email"');
    expect(html).not.toContain("you@company.com");
    expect(html).not.toContain("owner@example.com");
  });

  it("keeps check-email guidance visible when the continuation cookie is absent", () => {
    const html = renderPanel({ statusCode: "check_email" });

    expect(html).toContain("This browser can’t verify that code.");
    expect(html).toContain("Use the link in your email");
    expect(html).toContain("Send sign-in email");
    expect(html).toContain('role="status"');
    expect(html).toContain('name="email"');
    expect(html).not.toContain('name="tokenDigit"');
  });

  it("keeps the email code form visible for failed code retries", () => {
    const html = renderPanel({
      canUseEmailCode: true,
      errorCode: "email_code_failed",
    });

    expect(html).toContain("Check your email");
    expect(html).toContain("That code didn’t work.");
    expect(html).toContain("Use a different email");
    expect(html).toContain("Verify code");
    expect(html).toContain('role="alert" tabindex="-1"');
    expect(countMatches(html, 'name="tokenDigit"')).toBe(6);
    expect(html).not.toContain("Send sign-in email");
    expect(html).not.toContain('name="email"');
    expect(html).not.toContain('type="email"');
  });

  it("keeps the email code form visible after link failures when email is stored", () => {
    const html = renderPanel({
      canUseEmailCode: true,
      errorCode: "auth_confirmation_failed",
    });

    expect(countMatches(html, 'name="tokenDigit"')).toBe(6);
    expect(html).toContain("Use a different email");
    expect(html).toContain("That sign-in link didn’t work. Try the code from the email.");
    expect(html).not.toContain("Send sign-in email");
    expect(html).not.toContain('name="email"');
  });

  it("adds the CAPTCHA to the email form only", () => {
    expect(renderPanel()).not.toContain('name="captchaToken"');
    expect(renderPanel({ captchaSiteKey: "site-key" })).toContain('name="captchaToken"');
    expect(
      renderPanel({ canUseEmailCode: true, captchaSiteKey: "site-key", statusCode: "check_email" }),
    ).not.toContain('name="captchaToken"');
  });

  it("renders the hCaptcha notice once beneath the card on the email step", () => {
    const html = renderPanel({ captchaSiteKey: "site-key" });

    expect(countMatches(html, "Protected by hCaptcha.")).toBe(1);
    expect(html.indexOf("Protected by hCaptcha.")).toBeGreaterThan(html.indexOf("</form>"));
    expect(html).toContain('href="https://www.hcaptcha.com/privacy"');
    expect(html).toContain('href="https://www.hcaptcha.com/terms"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("omits the hCaptcha notice without a site key or on the code step", () => {
    expect(renderPanel()).not.toContain("Protected by hCaptcha.");
    expect(
      renderPanel({ canUseEmailCode: true, captchaSiteKey: "site-key", statusCode: "check_email" }),
    ).not.toContain("Protected by hCaptcha.");
  });

  it("offers the same address again after a failed security check", () => {
    const html = renderPanel({ errorCode: "captcha_failed", retryEmail: "retry@example.test" });

    expect(html).toContain("The security check didn’t finish.");
    expect(html).toContain('value="retry@example.test"');
  });

  it("returns send failures to the original email form", () => {
    const html = renderPanel({
      canUseEmailCode: true,
      errorCode: "email_sign_in_failed",
      retryEmail: "retry@example.test",
    });

    expect(html).toContain("We couldn’t send the sign-in email.");
    expect(html).toContain("Send sign-in email");
    expect(html).toContain('role="alert" tabindex="-1"');
    expect(html).toContain('name="email"');
    expect(html).toContain('value="retry@example.test"');
    expect(html).not.toContain('name="tokenDigit"');
    expect(html).not.toContain("Request a new email");
  });

  it("does not show the email code form on fallback errors without stored email", () => {
    const html = renderPanel({
      errorCode: "auth_confirmation_failed",
    });

    expect(html).not.toContain('name="tokenDigit"');
    expect(html).not.toContain("Verify code");
  });

  it("offers only available recovery options for a failed code without a pending email", () => {
    const html = renderPanel({ errorCode: "email_code_failed" });

    expect(html).toContain("This browser can’t verify that code.");
    expect(html).toContain("Send sign-in email");
    expect(html).not.toContain("Check all 6 digits");
    expect(html).not.toContain('name="tokenDigit"');
  });
});
