import Link from "next/link";

import { AuthForm } from "@/components/auth/auth-form";
import { EmailCodeInputs } from "@/components/auth/email-code-inputs";
import { WallieMark } from "@/components/shared/wallie-mark";
import { BackLink } from "@/components/ui/back-link";
import { isWorkspaceInvitationPath } from "@/lib/auth";
import { loginPath } from "@/lib/routes";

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
  next: string;
  retryEmail?: string;
  statusCode?: string | null;
};

const emailCodeFallbackErrors = new Set(["auth_confirmation_failed", "email_code_failed"]);

export function AuthEntryPanel({
  canUseEmailCode = false,
  captchaSiteKey,
  errorCode,
  next,
  retryEmail,
  statusCode,
}: AuthEntryPanelProps) {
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
  const nextMessage = isWorkspaceInvitationPath(next)
    ? "Sign in with the email address that received the invitation."
    : next !== "/"
      ? "Sign in to continue to the page you opened."
      : null;

  return (
    <div className="w-full max-w-[28.5rem] rounded-[6px] border border-border bg-sheet p-4 sm:p-7">
      <header className="mb-5 space-y-2 border-b border-border pb-4">
        <WallieMark className="mb-3 size-8 text-foreground" />
        <h1 id="sign-in-heading" className="type-page-title">
          {showEmailCodeForm ? "Check your email" : "Sign in to Wallie"}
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
            <EmailCodeInputs />
          </AuthForm>
          <Link
            href={loginPath(next)}
            className="ui-touch-target mt-1 inline-flex min-h-11 items-center rounded-[6px] text-sm font-medium text-foreground underline decoration-border-strong underline-offset-4 hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Back to email entry
          </Link>
        </>
      ) : (
        <>
          <AuthForm
            action="/auth/email"
            ariaLabelledBy="sign-in-heading"
            captchaSiteKey={captchaSiteKey}
            className="grid gap-3"
            feedback={feedback}
            pendingLabel="Sending sign-in email…"
            submitLabel="Send sign-in email"
          >
            <input type="hidden" name="next" value={next} />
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
            <p id="email-delivery" className="type-secondary text-muted">
              We’ll send a link and a 6-digit code. No password needed.
            </p>
          </AuthForm>
        </>
      )}
      <BackLink
        href="/"
        className="ui-touch-target mt-4 min-h-11 w-fit rounded-[6px] text-sm text-muted underline decoration-border-strong underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Back to Wallie
      </BackLink>
    </div>
  );
}
