"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";

const hcaptchaOnLoadCallback = "__wallieHCaptchaOnLoad";
// `recaptchacompat=off` keeps hCaptcha from adding reCAPTCHA-named form fields.
const hcaptchaScriptBaseUrl = `https://js.hcaptcha.com/1/api.js?onload=${hcaptchaOnLoadCallback}&render=explicit&recaptchacompat=off`;

type HCaptchaRenderOptions = {
  callback: (token: string) => void;
  "chalexpired-callback": () => void;
  "close-callback": () => void;
  "error-callback": () => void;
  "expired-callback": () => void;
  "open-callback": () => void;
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
    __wallieHCaptchaOnLoad?: () => void;
    hcaptcha?: HCaptchaApi;
  }
}

// Tracks window.hcaptcha instances whose SDK setup has already completed via
// hCaptcha's `onload` callback (or an already-loaded remount). Keyed by object
// identity so tests installing a fresh stub never inherit stale readiness.
const readyApis = new WeakSet<HCaptchaApi>();
const onLoadListeners = new Set<() => void>();

function handleGlobalHCaptchaOnLoad() {
  if (typeof window !== "undefined" && window.hcaptcha) {
    readyApis.add(window.hcaptcha);
  }
  for (const listener of onLoadListeners) {
    listener();
  }
}

function ensureGlobalHCaptchaOnLoad() {
  if (typeof window === "undefined") return;
  window[hcaptchaOnLoadCallback] = handleGlobalHCaptchaOnLoad;
}

ensureGlobalHCaptchaOnLoad();

function HCaptchaOnLoadRegistrar({
  onError,
  onReady,
}: {
  onError: () => void;
  onReady: () => void;
}) {
  useEffect(() => {
    const handleOnLoad = () => {
      if (window.hcaptcha) {
        readyApis.add(window.hcaptcha);
        onReady();
      } else {
        onError();
      }
    };
    ensureGlobalHCaptchaOnLoad();
    onLoadListeners.add(handleOnLoad);
    if (window.hcaptcha && readyApis.has(window.hcaptcha)) {
      onReady();
    }
    return () => {
      onLoadListeners.delete(handleOnLoad);
    };
  }, [onError, onReady]);

  return null;
}

function HCaptchaScriptLoader({
  attempt,
  onError,
  onReady,
}: {
  attempt: number;
  onError: () => void;
  onReady: () => void;
}) {
  const loadedInThisMountRef = useRef(false);
  const src = attempt === 0 ? hcaptchaScriptBaseUrl : `${hcaptchaScriptBaseUrl}&retry=${attempt}`;

  return (
    <>
      <HCaptchaOnLoadRegistrar onError={onError} onReady={onReady} />
      <Script
        src={src}
        onLoad={() => {
          loadedInThisMountRef.current = true;
        }}
        onReady={() => {
          // On remounts where next/script already cached the script, onLoad is
          // skipped and hCaptcha will not fire its onload callback again.
          if (loadedInThisMountRef.current) return;
          if (window.hcaptcha) {
            readyApis.add(window.hcaptcha);
            onReady();
          } else {
            onError();
          }
        }}
        onError={onError}
      />
    </>
  );
}

type HCaptchaFieldProps = {
  /** Monotonic ID for an active check request, or null when idle. */
  challengeRequestId: number | null;
  /** The visitor closed the challenge or let it time out. Must be stable. */
  onDismiss: () => void;
  /** The script or widget failed and cannot continue. Must be stable. */
  onError: () => void;
  /** A previously issued token expired. Must be stable. */
  onExpire: () => void;
  /** hCaptcha opened an interactive challenge for the visitor. Must be stable. */
  onOpen: () => void;
  /** The rendered widget was torn down and any prior token is no longer valid. Must be stable. */
  onReset: () => void;
  /** The visitor passed the check with this token. Must be stable. */
  onToken: (token: string) => void;
  /** Incremented on explicit retries to reload a failed script or recreate a failed widget. */
  retryCount: number;
  siteKey: string;
};

/**
 * Invisible hCaptcha: nothing is shown until a check is requested, and then
 * only when hCaptcha decides the visitor has to solve a challenge.
 */
export function HCaptchaField({
  challengeRequestId,
  onDismiss,
  onError,
  onExpire,
  onOpen,
  onReset,
  onToken,
  retryCount,
  siteKey,
}: HCaptchaFieldProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const executedRequestIdRef = useRef<number | null>(null);
  const [scriptReady, setScriptReady] = useState(false);

  const handleScriptReady = useCallback(() => {
    setScriptReady(true);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!scriptReady || !container) return;
    const hcaptcha = window.hcaptcha;
    if (!hcaptcha) {
      onError();
      return;
    }

    let widgetId: string;
    try {
      widgetId = hcaptcha.render(container, {
        callback: onToken,
        "chalexpired-callback": onDismiss,
        "close-callback": onDismiss,
        "error-callback": onError,
        "expired-callback": onExpire,
        "open-callback": onOpen,
        sitekey: siteKey,
        size: "invisible",
      });
    } catch {
      onError();
      return;
    }
    widgetIdRef.current = widgetId;

    return () => {
      widgetIdRef.current = null;
      executedRequestIdRef.current = null;
      try {
        hcaptcha.remove(widgetId);
      } catch {
        // Ignore cleanup failures if the SDK already tore down the widget.
      }
      onReset();
    };
  }, [onDismiss, onError, onExpire, onOpen, onReset, onToken, retryCount, scriptReady, siteKey]);

  // Declared after the render effect so a request made before the script
  // loaded (or after a retry) runs in the same pass that creates the widget.
  useEffect(() => {
    if (
      challengeRequestId === null ||
      !scriptReady ||
      !widgetIdRef.current ||
      executedRequestIdRef.current === challengeRequestId
    ) {
      return;
    }

    const hcaptcha = window.hcaptcha;
    if (!hcaptcha) {
      onError();
      return;
    }

    executedRequestIdRef.current = challengeRequestId;
    try {
      hcaptcha.execute(widgetIdRef.current);
    } catch {
      onError();
    }
  }, [challengeRequestId, onError, retryCount, scriptReady]);

  return (
    <>
      {!scriptReady ? (
        <HCaptchaScriptLoader
          key={retryCount}
          attempt={retryCount}
          onError={onError}
          onReady={handleScriptReady}
        />
      ) : null}
      <div ref={containerRef} />
    </>
  );
}
