"use client";

import Script from "next/script";
import { useEffect, useRef, useState } from "react";

// `recaptchacompat=off` keeps hCaptcha from adding reCAPTCHA-named form fields.
const hcaptchaScriptUrl = "https://js.hcaptcha.com/1/api.js?render=explicit&recaptchacompat=off";

export type CaptchaState =
  | { status: "pending" }
  | { status: "ready"; token: string }
  | { status: "failed" };

type HCaptchaRenderOptions = {
  callback: (token: string) => void;
  "chalexpired-callback": () => void;
  "close-callback": () => void;
  "error-callback": () => void;
  "expired-callback": () => void;
  sitekey: string;
  size: "invisible";
};

type HCaptchaApi = {
  execute: (widgetId: string) => void;
  remove: (widgetId: string) => void;
  render: (container: HTMLElement, options: HCaptchaRenderOptions) => string;
};

declare global {
  interface Window {
    hcaptcha?: HCaptchaApi;
  }
}

type HCaptchaFieldProps = {
  /** Run the check now. It starts as soon as the widget has loaded. */
  challengeRequested: boolean;
  /** Must be referentially stable, e.g. wrapped in `useCallback`. */
  onChange: (state: CaptchaState) => void;
  /** The visitor closed the challenge or let it time out. Must be stable. */
  onDismiss: () => void;
  siteKey: string;
};

/**
 * Invisible hCaptcha: nothing is shown until a check is requested, and then
 * only when hCaptcha decides the visitor has to solve a challenge.
 */
export function HCaptchaField({
  challengeRequested,
  onChange,
  onDismiss,
  siteKey,
}: HCaptchaFieldProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [scriptReady, setScriptReady] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    const hcaptcha = window.hcaptcha;
    if (!scriptReady || !container) return;
    if (!hcaptcha) {
      onChange({ status: "failed" });
      return;
    }

    const widgetId = hcaptcha.render(container, {
      callback: (token) => onChange({ status: "ready", token }),
      "chalexpired-callback": onDismiss,
      "close-callback": onDismiss,
      "error-callback": () => onChange({ status: "failed" }),
      "expired-callback": () => onChange({ status: "pending" }),
      sitekey: siteKey,
      size: "invisible",
    });
    widgetIdRef.current = widgetId;

    return () => {
      widgetIdRef.current = null;
      hcaptcha.remove(widgetId);
      onChange({ status: "pending" });
    };
  }, [onChange, onDismiss, scriptReady, siteKey]);

  // Declared after the render effect so a request made before the script
  // loaded runs in the same pass that creates the widget.
  useEffect(() => {
    if (challengeRequested && scriptReady && widgetIdRef.current) {
      window.hcaptcha?.execute(widgetIdRef.current);
    }
  }, [challengeRequested, scriptReady]);

  return (
    <>
      <Script
        src={hcaptchaScriptUrl}
        onReady={() => setScriptReady(true)}
        onError={() => onChange({ status: "failed" })}
      />
      <div ref={containerRef} />
    </>
  );
}
