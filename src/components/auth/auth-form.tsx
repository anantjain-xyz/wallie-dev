"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { HCaptchaField, type CaptchaState } from "@/components/auth/hcaptcha-field";

const captchaPendingLabel = "Running security check…";
const captchaFailedMessage =
  "The security check couldn’t run. Turn off content blockers for this page, reload, and try again.";

const captchaNoticeLinkClassName =
  "underline decoration-border-strong underline-offset-4 hover:text-foreground";

type AuthFormProps = {
  action: string;
  ariaLabelledBy?: string;
  /** hCaptcha site key. When set, submitting runs the check and sends its `captchaToken`. */
  captchaSiteKey?: string | null;
  children: ReactNode;
  className?: string;
  feedback?: {
    kind: "error" | "status";
    message: string;
  } | null;
  method?: "post";
  pendingLabel: string;
  submitClassName?: string;
  submitLabel: string;
};

export function AuthForm({
  action,
  ariaLabelledBy,
  captchaSiteKey,
  children,
  className,
  feedback,
  method = "post",
  pendingLabel,
  submitClassName = "ui-button-primary min-h-11 w-full",
  submitLabel,
}: AuthFormProps) {
  const [pending, setPending] = useState(false);
  const [captcha, setCaptcha] = useState<CaptchaState>({ status: "pending" });
  // The visitor submitted: run the security check, then send once it passes.
  const [submitAfterCaptcha, setSubmitAfterCaptcha] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const pendingStatusId = useId();
  const waitingForCaptcha = submitAfterCaptcha && captcha.status === "pending";
  const busyLabel = pending ? pendingLabel : waitingForCaptcha ? captchaPendingLabel : null;

  useEffect(() => {
    if (feedback?.kind === "error") {
      feedbackRef.current?.focus();
    }
  }, [feedback]);

  const handleCaptchaChange = useCallback((next: CaptchaState) => {
    setCaptcha(next);
    if (next.status === "failed") setSubmitAfterCaptcha(false);
  }, []);
  const handleCaptchaDismiss = useCallback(() => setSubmitAfterCaptcha(false), []);

  useEffect(() => {
    // The hidden token field is already committed when this effect runs.
    if (submitAfterCaptcha && captcha.status === "ready") formRef.current?.requestSubmit();
  }, [captcha, submitAfterCaptcha]);

  const submitButton = (
    <button
      type="submit"
      className={submitClassName}
      aria-describedby={pendingStatusId}
      disabled={busyLabel !== null}
    >
      {busyLabel ?? submitLabel}
    </button>
  );

  return (
    <form
      ref={formRef}
      action={action}
      method={method}
      className={className}
      aria-busy={pending || waitingForCaptcha}
      aria-labelledby={ariaLabelledBy}
      onSubmit={(event) => {
        if (pending) {
          event.preventDefault();
          return;
        }

        if (captchaSiteKey && captcha.status !== "ready") {
          event.preventDefault();
          setSubmitAfterCaptcha(captcha.status === "pending");
          return;
        }

        setSubmitAfterCaptcha(false);
        setPending(true);
      }}
    >
      {feedback ? (
        <div
          ref={feedbackRef}
          role={feedback.kind === "error" ? "alert" : "status"}
          tabIndex={feedback.kind === "error" ? -1 : undefined}
          className={
            feedback.kind === "error"
              ? "rounded-[6px] border border-danger/20 bg-danger-soft px-3 py-2.5 text-sm leading-5 text-danger outline-none focus-visible:ring-2 focus-visible:ring-danger/30"
              : "rounded-[6px] border border-border bg-accent-soft px-3 py-2.5 text-sm leading-5 text-foreground"
          }
        >
          {feedback.message}
        </div>
      ) : null}

      <fieldset className="contents">
        {children}
        {captchaSiteKey ? (
          // One layout item, so the invisible widget adds no gap above the button.
          <div className="grid">
            <input
              type="hidden"
              name="captchaToken"
              value={captcha.status === "ready" ? captcha.token : ""}
            />
            <HCaptchaField
              challengeRequested={submitAfterCaptcha}
              onChange={handleCaptchaChange}
              onDismiss={handleCaptchaDismiss}
              siteKey={captchaSiteKey}
            />
            {captcha.status === "failed" ? (
              <p role="alert" className="mb-3 text-sm leading-5 text-danger">
                {captchaFailedMessage}
              </p>
            ) : null}
            {submitButton}
            {/* hCaptcha requires this notice wherever its widget is invisible. */}
            <p className="type-secondary mt-3 text-muted">
              Protected by hCaptcha. Its{" "}
              <a className={captchaNoticeLinkClassName} href="https://www.hcaptcha.com/privacy">
                Privacy Policy
              </a>{" "}
              and{" "}
              <a className={captchaNoticeLinkClassName} href="https://www.hcaptcha.com/terms">
                Terms of Service
              </a>{" "}
              apply.
            </p>
          </div>
        ) : (
          submitButton
        )}
      </fieldset>
      <span id={pendingStatusId} role="status" aria-live="polite" className="sr-only">
        {busyLabel ?? ""}
      </span>
    </form>
  );
}
