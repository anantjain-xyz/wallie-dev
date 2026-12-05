"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { HCaptchaField } from "@/components/auth/hcaptcha-field";

const captchaPendingLabel = "Running security check…";
const captchaFailedMessage =
  "The security check couldn’t run. Try again, or turn off content blockers for this page and reload.";
const captchaTimedOutMessage =
  "The security check didn’t respond in time. Try again, or turn off content blockers for this page and reload.";

const captchaStartTimeoutMs = 15_000;
const captchaOpenTimeoutMs = 180_000;

const captchaNoticeLinkClassName =
  "underline decoration-border-strong underline-offset-4 hover:text-foreground";

type CaptchaFlowState =
  | { status: "idle" }
  | { challengeOpen: boolean; requestId: number; status: "checking" }
  | { requestId: number | null; status: "ready"; token: string }
  | { reason: "error" | "timeout"; retrySubmits: boolean; status: "failed" };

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
  const [captcha, setCaptcha] = useState<CaptchaFlowState>({ status: "idle" });
  const [retryCount, setRetryCount] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);
  const submittedRequestIdRef = useRef<number | null>(null);
  const pendingStatusId = useId();
  const waitingForCaptcha = captcha.status === "checking";
  const busyLabel = pending ? pendingLabel : waitingForCaptcha ? captchaPendingLabel : null;

  useEffect(() => {
    if (feedback?.kind === "error") {
      feedbackRef.current?.focus();
    }
  }, [feedback]);

  const startCaptchaCheck = useCallback((options: { retry: boolean }) => {
    const nextRequestId = requestIdRef.current + 1;
    requestIdRef.current = nextRequestId;
    if (options.retry) {
      setRetryCount((count) => count + 1);
    }
    setCaptcha({ challengeOpen: false, requestId: nextRequestId, status: "checking" });
  }, []);

  const handleCaptchaToken = useCallback((token: string) => {
    setCaptcha((current) => ({
      requestId: current.status === "checking" ? current.requestId : null,
      status: "ready",
      token,
    }));
  }, []);

  const handleCaptchaOpen = useCallback(() => {
    setCaptcha((current) =>
      current.status === "checking" && !current.challengeOpen
        ? { ...current, challengeOpen: true }
        : current,
    );
  }, []);

  const handleCaptchaDismiss = useCallback(() => {
    setCaptcha((current) => (current.status === "checking" ? { status: "idle" } : current));
  }, []);

  const handleCaptchaExpire = useCallback(() => {
    setCaptcha((current) => (current.status === "ready" ? { status: "idle" } : current));
  }, []);

  const handleCaptchaReset = useCallback(() => {
    setCaptcha((current) => (current.status === "ready" ? { status: "idle" } : current));
  }, []);

  const handleCaptchaError = useCallback(() => {
    setCaptcha((current) => ({
      reason: "error",
      retrySubmits:
        current.status === "checking" || (current.status === "failed" && current.retrySubmits),
      status: "failed",
    }));
  }, []);

  const handleCaptchaRetry = useCallback(() => {
    if (captcha.status !== "failed") return;
    if (captcha.retrySubmits && (formRef.current?.reportValidity() ?? true)) {
      startCaptchaCheck({ retry: true });
      return;
    }
    setRetryCount((count) => count + 1);
    setCaptcha({ status: "idle" });
  }, [captcha, startCaptchaCheck]);

  useEffect(() => {
    // The hidden token field is already committed when this effect runs.
    // Record the consumed request before calling requestSubmit so a browser-
    // blocked submit (e.g. invalid email edited while checking) cannot leave
    // stale deferred-submit intent behind.
    if (
      captcha.status !== "ready" ||
      captcha.requestId === null ||
      submittedRequestIdRef.current === captcha.requestId
    ) {
      return;
    }
    submittedRequestIdRef.current = captcha.requestId;
    formRef.current?.requestSubmit();
  }, [captcha]);

  useEffect(() => {
    if (captcha.status !== "checking") return;
    const timeoutMs = captcha.challengeOpen ? captchaOpenTimeoutMs : captchaStartTimeoutMs;
    const timer = window.setTimeout(() => {
      setCaptcha((current) =>
        current.status === "checking" && current.requestId === captcha.requestId
          ? { reason: "timeout", retrySubmits: true, status: "failed" }
          : current,
      );
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [captcha]);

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
        if (pending || waitingForCaptcha) {
          event.preventDefault();
          return;
        }

        if (captchaSiteKey && captcha.status !== "ready") {
          event.preventDefault();
          startCaptchaCheck({ retry: captcha.status === "failed" });
          return;
        }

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
              challengeRequestId={captcha.status === "checking" ? captcha.requestId : null}
              onDismiss={handleCaptchaDismiss}
              onError={handleCaptchaError}
              onExpire={handleCaptchaExpire}
              onOpen={handleCaptchaOpen}
              onReset={handleCaptchaReset}
              onToken={handleCaptchaToken}
              retryCount={retryCount}
              siteKey={captchaSiteKey}
            />
            {captcha.status === "failed" ? (
              <div
                role="alert"
                className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm leading-5 text-danger"
              >
                <p>
                  {captcha.reason === "timeout" ? captchaTimedOutMessage : captchaFailedMessage}
                </p>
                <button
                  type="button"
                  onClick={handleCaptchaRetry}
                  className="font-medium underline decoration-danger/50 underline-offset-4 hover:decoration-danger focus-visible:rounded-[4px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Try security check again
                </button>
              </div>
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
