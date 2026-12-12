import Link from "next/link";

import { AuthForm } from "@/components/auth/auth-form";
import { EmailCodeInputs } from "@/components/auth/email-code-inputs";
import { HCaptchaNotice } from "@/components/auth/hcaptcha-notice";
import { Wallie } from "@/components/shared/wallie";
import { BackLink } from "@/components/ui/back-link";
import { isWorkspaceInvitationPath } from "@/lib/auth";
import { type AuthEntryMode, loginPath, signupPath } from "@/lib/routes";

const signInIncomplete = "Sign-in didn’t finish. Request a new sign-in email.";
const authErrorMessages = {
  auth_callback_failed: signInIncomplete,
  auth_confirmation_failed: "That sign-in link didn’t work. Request a new email.",
  captcha_failed: "The security check didn’t finish. Try sending the sign-in email again.",
  email_code_failed: "That code didn’t work. Check all 6 digits or request a new email.",
  email_sign_in_failed: "We couldn’t send the sign-in email. Check your address and try again.",
  invalid_provider: "That sign-in method isn’t available. Use your email to sign in.",
  oauth_sign_in_failed: "That sign-in method couldn’t start. Use your email to sign in.",
} as const;

/** Errors from a failed send, after which the form offers the same address again. */
export const emailSendErrorCodes: ReadonlySet<string> = new Set([
  "captcha_failed",
  "email_sign_in_failed",
]);

type AuthEntryPanelProps = {
  canUseEmailCode?: boolean;
  captchaSiteKey?: string | null;
  errorCode?: string | null;
  mode?: AuthEntryMode;
  next: string;
  retryEmail?: string;
  statusCode?: string | null;
};

const crossLinkClassName =
  "relative rounded-content font-medium text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-1/2 pointer-coarse:after:h-11 pointer-coarse:after:-translate-y-1/2";

const emailCodeFallbackErrors = new Set(["auth_confirmation_failed", "email_code_failed"]);

export function AuthEntryPanel({
  canUseEmailCode = false,
  captchaSiteKey,
  errorCode,
  mode = "signin",
  next,
  retryEmail,
  statusCode,
}: AuthEntryPanelProps) {
  const isInvitation = isWorkspaceInvitationPath(next);
  // Invitation copy wins: an invited email signs in, whichever entry it came from.
  const isSignUp = mode === "signup" && !isInvitation;
  const crossLinkNext = next === "/" ? undefined : next;
  const showEmailCodeForm =
    canUseEmailCode &&
    (errorCode ? emailCodeFallbackErrors.has(errorCode) : statusCode === "check_email");
  const missingContinuation =
    !canUseEmailCode && (statusCode === "check_email" || errorCode === "email_code_failed");
  const continuationMessage =
    "This browser can’t verify that code. Use the link in your email or request a new sign-in email here.";
  let errorMessage = null;
  if (errorCode === "email_code_failed" && missingContinuation) {
    errorMessage = continuationMessage;
  } else if (errorCode === "auth_confirmation_failed" && showEmailCodeForm) {
    errorMessage = "That sign-in link didn’t work. Try the code from the email.";
  } else if (errorCode) {
    errorMessage = Object.hasOwn(authErrorMessages, errorCode)
      ? authErrorMessages[errorCode as keyof typeof authErrorMessages]
      : signInIncomplete;
  }
  const feedback = errorMessage
    ? { kind: "error" as const, message: errorMessage }
    : missingContinuation
      ? { kind: "status" as const, message: continuationMessage }
      : null;
  const nextMessage = isInvitation
    ? "Sign in with the email address that received the invitation."
    : isSignUp
      ? // A non-breaking hyphen (U+2011) keeps the code length on one line in the narrow card.
        "Enter your email. We’ll send a link and a 6\u2011digit code."
      : next !== "/"
        ? "Sign in to continue to the page you opened."
        : null;

  return (
    <div className="w-full max-w-[28.5rem]">
      <div className="overflow-hidden rounded-content border border-border bg-sheet">
        <div className="p-5 sm:p-7">
          <header className="mb-5 space-y-2 border-b border-border pb-4">
            <Wallie mood="hello" className="mb-3 h-14 w-[60px] text-accent" />
            <h1 id="sign-in-heading" className="type-page-title">
              {showEmailCodeForm
                ? "Check your email"
                : isSignUp
                  ? "Create your Wallie account"
                  : "Sign in to Wallie"}
            </h1>
            {showEmailCodeForm ? (
              <p className="type-body text-pretty text-foreground">
                Open the sign-in link in your email, or enter the 6-digit code below.
              </p>
            ) : nextMessage ? (
              <p className="type-body text-pretty text-muted">{nextMessage}</p>
            ) : null}
          </header>

          {showEmailCodeForm ? (
            <>
              <AuthForm
                action="/auth/code"
                ariaLabelledBy="sign-in-heading"
                className="email-code-form grid gap-4"
                feedback={feedback}
                pendingLabel="Verifying code…"
                submitLabel="Verify code"
              >
                <input type="hidden" name="next" value={next} />
                {isSignUp ? <input type="hidden" name="mode" value="signup" /> : null}
                <EmailCodeInputs />
              </AuthForm>
            </>
          ) : (
            <>
              <AuthForm
                action="/auth/email"
                ariaLabelledBy="sign-in-heading"
                captchaSiteKey={captchaSiteKey}
                className="grid gap-4"
                feedback={feedback}
                pendingLabel={isSignUp ? "Sending email…" : "Sending sign-in email…"}
                showCaptchaNotice={false}
                submitLabel={isSignUp ? "Continue with email" : "Send sign-in email"}
              >
                <input type="hidden" name="next" value={next} />
                {isSignUp ? <input type="hidden" name="mode" value="signup" /> : null}
                <div>
                  <label className="block">
                    <span className="ui-label mb-1.5 block text-foreground">Email address</span>
                    <input
                      aria-describedby="email-delivery"
                      type="email"
                      name="email"
                      defaultValue={
                        errorCode && emailSendErrorCodes.has(errorCode) ? retryEmail : undefined
                      }
                      required
                      autoComplete="email"
                      inputMode="email"
                      placeholder="you@company.com"
                      spellCheck={false}
                      className="ui-input min-h-11"
                    />
                  </label>
                  <p id="email-delivery" className="mt-1.5 text-xs leading-4 text-muted">
                    {isSignUp
                      ? "No password needed."
                      : "We’ll send a link and a 6-digit code. No password needed."}
                  </p>
                </div>
              </AuthForm>
              {isInvitation ? null : (
                <p className="type-body mt-5 text-muted">
                  {isSignUp ? "Already have an account? " : "New to Wallie? "}
                  <Link
                    className={crossLinkClassName}
                    href={isSignUp ? loginPath(crossLinkNext) : signupPath(crossLinkNext)}
                    prefetch={false}
                  >
                    {isSignUp ? "Sign in" : "Create an account"}
                  </Link>
                </p>
              )}
            </>
          )}
        </div>
        <div className="border-t border-border bg-control-hover/50 px-5 py-2.5 sm:px-7">
          {/* One way back per step: the code step returns to email entry, where Back to Wallie lives. */}
          <BackLink
            href={showEmailCodeForm ? (isSignUp ? signupPath(next) : loginPath(next)) : "/"}
            className="ui-touch-target inline-flex min-h-11 w-fit items-center rounded-content text-[13px] font-medium text-muted transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:min-h-8"
          >
            {showEmailCodeForm ? "Use a different email" : "Back to Wallie"}
          </BackLink>
        </div>
      </div>
      {!showEmailCodeForm && captchaSiteKey ? (
        <HCaptchaNotice className="mt-4 text-center" />
      ) : null}
    </div>
  );
}
