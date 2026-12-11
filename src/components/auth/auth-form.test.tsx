// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const script = vi.hoisted(() => ({
  callbackDefinedBeforeLoad: [] as boolean[],
  deferOnLoad: false,
  mode: "load" as "cached" | "error" | "hang" | "load",
  srcs: [] as string[],
}));

// Stands in for next/script loading hCaptcha: simulates first load (onLoad +
// onReady + onload callback), cached remount (onReady only), error, or hang.
vi.mock("next/script", () => ({
  default: function Script({
    onError,
    onLoad,
    onReady,
    src,
  }: {
    onError?: () => void;
    onLoad?: () => void;
    onReady?: () => void;
    src?: string;
  }) {
    // Like the real loader, report once per mount whatever the handlers' identity.
    const propsRef = useRef({ onError, onLoad, onReady, src });
    useEffect(() => {
      const {
        onError: handleError,
        onLoad: handleLoad,
        onReady: handleReady,
        src: scriptSrc,
      } = propsRef.current;
      if (scriptSrc) script.srcs.push(scriptSrc);
      const onloadName = scriptSrc ? new URL(scriptSrc).searchParams.get("onload") : null;
      const globalCallback = onloadName
        ? (window as unknown as Record<string, unknown>)[onloadName]
        : undefined;
      script.callbackDefinedBeforeLoad.push(typeof globalCallback === "function");

      if (script.mode === "hang") return;
      if (script.mode === "error") {
        handleError?.();
        return;
      }
      if (script.mode === "cached") {
        handleReady?.();
        return;
      }

      handleLoad?.();
      handleReady?.();
      if (!script.deferOnLoad && typeof globalCallback === "function") {
        (globalCallback as () => void)();
      }
    }, []);
    return null;
  },
}));

import { AuthForm } from "@/components/auth/auth-form";

type WidgetOptions = {
  callback: (token: string) => void;
  "chalexpired-callback": () => void;
  "close-callback": () => void;
  "error-callback": () => void;
  "expired-callback": () => void;
  "open-callback": () => void;
  sitekey: string;
  size: string;
};

function installHCaptcha(options?: { failRenders?: number }) {
  const widgets: WidgetOptions[] = [];
  const execute = vi.fn();
  const remove = vi.fn();
  let remainingRenderFailures = options?.failRenders ?? 0;
  window.hcaptcha = {
    execute,
    remove,
    render: (_container, widgetOptions) => {
      if (remainingRenderFailures > 0) {
        remainingRenderFailures -= 1;
        throw new Error("hCaptcha render failed");
      }
      widgets.push(widgetOptions);
      return `widget-${widgets.length}`;
    },
  };
  return { execute, remove, widgets };
}

function renderCaptchaForm() {
  const requestSubmit = vi
    .spyOn(HTMLFormElement.prototype, "requestSubmit")
    .mockImplementation(() => {});
  const view = render(
    <AuthForm
      action="/auth/email"
      captchaSiteKey="site-key"
      pendingLabel="Sending sign-in email…"
      submitLabel="Send sign-in email"
    >
      <input name="email" defaultValue="owner@example.com" />
    </AuthForm>,
  );
  const form = view.container.querySelector("form")!;
  return {
    ...view,
    form,
    requestSubmit,
    token: () => new FormData(form).get("captchaToken"),
  };
}

describe("AuthForm", () => {
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    script.callbackDefinedBeforeLoad = [];
    script.deferOnLoad = false;
    script.mode = "load";
    script.srcs = [];
    delete window.hcaptcha;
    delete window.__wallieHCaptchaOnLoad;
    vi.restoreAllMocks();
  });

  it("runs the security check on submit and sends the form with its token", async () => {
    const { execute, widgets } = installHCaptcha();
    const { form, requestSubmit, token } = renderCaptchaForm();

    expect(script.callbackDefinedBeforeLoad).toEqual([true]);
    expect(script.srcs[0]).toBe(
      "https://js.hcaptcha.com/1/api.js?onload=__wallieHCaptchaOnLoad&render=explicit&recaptchacompat=off",
    );
    expect(widgets).toHaveLength(1);
    expect(widgets[0]).toMatchObject({ sitekey: "site-key", size: "invisible" });
    expect(execute).not.toHaveBeenCalled();

    expect(fireEvent.submit(form)).toBe(false);
    expect(execute).toHaveBeenCalledExactlyOnceWith("widget-1");
    const button = screen.getByRole("button", { name: "Running security check…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(form.getAttribute("aria-busy")).toBe("true");
    expect(requestSubmit).not.toHaveBeenCalled();

    act(() => widgets[0]!.callback("visitor-token"));
    await waitFor(() => expect(requestSubmit).toHaveBeenCalledTimes(1));
    expect(token()).toBe("visitor-token");

    // The resubmission carries the token, so it goes through.
    expect(fireEvent.submit(form)).toBe(true);
    expect(screen.getByRole("button", { name: "Sending sign-in email…" })).toBeTruthy();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("waits for hCaptcha's onload callback before rendering and executes a queued submit once ready", () => {
    script.deferOnLoad = true;
    const { execute, widgets } = installHCaptcha();
    const { form } = renderCaptchaForm();

    expect(script.callbackDefinedBeforeLoad).toEqual([true]);
    expect(widgets).toHaveLength(0);

    // Submitting while SDK setup is still running holds the form busy.
    expect(fireEvent.submit(form)).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Running security check…" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(execute).not.toHaveBeenCalled();

    // hCaptcha signals readiness via the global onload callback.
    act(() => window.__wallieHCaptchaOnLoad?.());

    expect(widgets).toHaveLength(1);
    expect(execute).toHaveBeenCalledExactlyOnceWith("widget-1");
  });

  it("renders immediately when the hCaptcha script is already cached on mount", () => {
    script.mode = "cached";
    const { widgets } = installHCaptcha();
    renderCaptchaForm();

    expect(widgets).toHaveLength(1);
  });

  it.each(["close-callback", "chalexpired-callback"] as const)(
    "lets the visitor try again after %s",
    (dismissal) => {
      const { execute, widgets } = installHCaptcha();
      const { form, requestSubmit } = renderCaptchaForm();

      fireEvent.submit(form);
      act(() => widgets[0]![dismissal]());

      expect(screen.getByRole("button", { name: "Send sign-in email" })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(requestSubmit).not.toHaveBeenCalled();

      fireEvent.submit(form);
      expect(execute).toHaveBeenCalledTimes(2);
    },
  );

  it("runs the check again when a token expired before it was sent", () => {
    const { execute, widgets } = installHCaptcha();
    const { form, token } = renderCaptchaForm();

    fireEvent.submit(form);
    act(() => widgets[0]!["close-callback"]());
    act(() => widgets[0]!.callback("first-token"));
    act(() => widgets[0]!["expired-callback"]());
    expect(token()).toBe("");

    expect(fireEvent.submit(form)).toBe(false);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("stays usable after a blocked deferred submit and subsequent token expiry", async () => {
    const { execute, widgets } = installHCaptcha();
    const { form, requestSubmit, token } = renderCaptchaForm();

    fireEvent.submit(form);
    expect(execute).toHaveBeenCalledTimes(1);

    // Token arrives and triggers requestSubmit(), which here simulates being
    // blocked by native constraint validation (no submit event dispatched).
    act(() => widgets[0]!.callback("first-token"));
    await waitFor(() => expect(requestSubmit).toHaveBeenCalledTimes(1));
    expect(token()).toBe("first-token");

    // When that unused token later expires, the button must not become disabled.
    act(() => widgets[0]!["expired-callback"]());
    expect(token()).toBe("");
    const button = screen.getByRole("button", { name: "Send sign-in email" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(form.getAttribute("aria-busy")).toBe("false");

    // Submitting again starts a fresh check and submits once the new token arrives.
    expect(fireEvent.submit(form)).toBe(false);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(
      (screen.getByRole("button", { name: "Running security check…" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    act(() => widgets[0]!.callback("second-token"));
    await waitFor(() => expect(requestSubmit).toHaveBeenCalledTimes(2));
    expect(token()).toBe("second-token");
  });

  it("explains a failed security check and starts a fresh check on resubmit or explicit retry", async () => {
    const { execute, remove, widgets } = installHCaptcha();
    const { form, requestSubmit, token } = renderCaptchaForm();

    fireEvent.submit(form);
    act(() => widgets[0]!["error-callback"]());

    expect(screen.getByRole("alert").textContent).toContain("security check couldn’t run");
    expect(screen.getByRole("button", { name: "Send sign-in email" })).toBeTruthy();

    // Resubmitting does not bypass the check; it recreates the widget and runs a fresh check.
    expect(fireEvent.submit(form)).toBe(false);
    expect(requestSubmit).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledWith("widget-1");
    expect(widgets).toHaveLength(2);
    expect(execute).toHaveBeenLastCalledWith("widget-2");

    // If that check also errors, the explicit retry button starts another fresh check.
    act(() => widgets[1]!["error-callback"]());
    fireEvent.click(screen.getByRole("button", { name: "Try security check again" }));
    expect(remove).toHaveBeenCalledWith("widget-2");
    expect(widgets).toHaveLength(3);
    expect(execute).toHaveBeenLastCalledWith("widget-3");

    act(() => widgets[2]!.callback("recovered-token"));
    await waitFor(() => expect(requestSubmit).toHaveBeenCalledTimes(1));
    expect(token()).toBe("recovered-token");
  });

  it("recovers when hCaptcha render throws and the visitor retries", () => {
    const { execute, widgets } = installHCaptcha({ failRenders: 1 });
    const { form } = renderCaptchaForm();

    expect(screen.getByRole("alert").textContent).toContain("security check couldn’t run");
    expect(widgets).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Try security check again" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(widgets).toHaveLength(1);

    expect(fireEvent.submit(form)).toBe(false);
    expect(execute).toHaveBeenCalledExactlyOnceWith("widget-1");
  });

  it("explains a blocked hCaptcha script and retries loading it when asked", async () => {
    script.mode = "error";
    const { form, requestSubmit, token } = renderCaptchaForm();

    expect(screen.getByRole("alert").textContent).toContain("content blockers");
    expect(fireEvent.submit(form)).toBe(false);
    expect(script.srcs).toHaveLength(2);
    expect(script.srcs[1]).toContain("&retry=1");

    // Unblock the script and retry via the explicit action.
    script.mode = "load";
    const { execute, widgets } = installHCaptcha();
    fireEvent.click(screen.getByRole("button", { name: "Try security check again" }));

    expect(script.srcs).toHaveLength(3);
    expect(script.srcs[2]).toContain("&retry=2");
    expect(widgets).toHaveLength(1);
    expect(execute).toHaveBeenCalledExactlyOnceWith("widget-1");

    act(() => widgets[0]!.callback("unblocked-token"));
    await waitFor(() => expect(requestSubmit).toHaveBeenCalledTimes(1));
    expect(token()).toBe("unblocked-token");
  });

  it("bounds an unresponsive check with a timeout and lets the visitor retry", () => {
    vi.useFakeTimers();
    const { execute, remove, widgets } = installHCaptcha();
    const { form, requestSubmit, token } = renderCaptchaForm();

    fireEvent.submit(form);
    expect(
      (screen.getByRole("button", { name: "Running security check…" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(screen.getByRole("alert").textContent).toContain("didn’t respond in time");
    const submitButton = screen.getByRole("button", {
      name: "Send sign-in email",
    }) as HTMLButtonElement;
    expect(submitButton.disabled).toBe(false);
    expect(form.getAttribute("aria-busy")).toBe("false");
    expect(requestSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Try security check again" }));
    expect(remove).toHaveBeenCalledWith("widget-1");
    expect(execute).toHaveBeenLastCalledWith("widget-2");

    act(() => widgets[1]!.callback("after-timeout-token"));
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(token()).toBe("after-timeout-token");
  });

  it("times out a hung hCaptcha script load and reloads the script on retry", () => {
    vi.useFakeTimers();
    script.mode = "hang";
    const { form, requestSubmit, token } = renderCaptchaForm();

    expect(fireEvent.submit(form)).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Running security check…" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    act(() => {
      vi.advanceTimersByTime(15_000);
    });

    expect(screen.getByRole("alert").textContent).toContain("didn’t respond in time");
    expect(
      (screen.getByRole("button", { name: "Send sign-in email" }) as HTMLButtonElement).disabled,
    ).toBe(false);

    script.mode = "load";
    const { execute, widgets } = installHCaptcha();
    fireEvent.click(screen.getByRole("button", { name: "Try security check again" }));

    expect(script.srcs).toHaveLength(2);
    expect(script.srcs[1]).toContain("&retry=1");
    expect(widgets).toHaveLength(1);
    expect(execute).toHaveBeenCalledExactlyOnceWith("widget-1");

    act(() => widgets[0]!.callback("reloaded-script-token"));
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(token()).toBe("reloaded-script-token");
  });

  it("keeps an open interactive challenge alive past the startup timeout", () => {
    vi.useFakeTimers();
    const { widgets } = installHCaptcha();
    const { form, requestSubmit, token } = renderCaptchaForm();

    fireEvent.submit(form);
    act(() => widgets[0]!["open-callback"]());

    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Running security check…" })).toBeTruthy();

    act(() => widgets[0]!.callback("interactive-token"));
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(token()).toBe("interactive-token");
  });

  it("shows the hCaptcha notice its invisible widget requires", () => {
    installHCaptcha();
    const { container } = renderCaptchaForm();

    expect(container.textContent).toContain("Protected by hCaptcha.");
    expect(container.querySelector('a[href="https://www.hcaptcha.com/privacy"]')).toBeTruthy();
    expect(container.querySelector('a[href="https://www.hcaptcha.com/terms"]')).toBeTruthy();
  });

  it("can suppress the inline hCaptcha notice when the page renders it elsewhere", () => {
    installHCaptcha();
    const { container } = render(
      <AuthForm
        action="/auth/email"
        captchaSiteKey="site-key"
        pendingLabel="Sending sign-in email…"
        showCaptchaNotice={false}
        submitLabel="Send sign-in email"
      >
        <input name="email" defaultValue="owner@example.com" />
      </AuthForm>,
    );

    expect(container.textContent).not.toContain("Protected by hCaptcha.");
    expect(container.querySelector('[name="captchaToken"]')).toBeTruthy();
  });

  it("frames a failed security check in the shared danger alert surface", () => {
    const { widgets } = installHCaptcha();
    const { form } = renderCaptchaForm();

    fireEvent.submit(form);
    act(() => widgets[0]!["error-callback"]());

    const alert = screen.getByRole("alert");
    expect(alert.className).toContain("rounded-content");
    expect(alert.className).toContain("border-danger/20");
    expect(alert.className).toContain("bg-danger-soft");
  });

  it("removes the widget when the form unmounts", () => {
    const { remove } = installHCaptcha();
    const { unmount } = renderCaptchaForm();

    unmount();
    expect(remove).toHaveBeenCalledWith("widget-1");
  });

  it("renders no CAPTCHA field without a site key", () => {
    const { container } = render(
      <AuthForm action="/auth/code" pendingLabel="Verifying code…" submitLabel="Verify code">
        <input name="token" />
      </AuthForm>,
    );

    expect(container.querySelector('[name="captchaToken"]')).toBeNull();
    expect(container.textContent).not.toContain("hCaptcha");
    expect(fireEvent.submit(container.querySelector("form")!)).toBe(true);
  });

  it("announces and disables the initiating form while it submits", () => {
    const { container } = render(
      <AuthForm
        action="/auth/email"
        pendingLabel="Sending secure sign-in email…"
        submitLabel="Send secure email"
      >
        <input name="email" defaultValue="owner@example.com" />
      </AuthForm>,
    );

    const form = container.querySelector("form")!;
    fireEvent.submit(form);

    const button = screen.getByRole("button", { name: "Sending secure sign-in email…" });
    expect((button.closest("fieldset") as HTMLFieldSetElement).disabled).toBe(false);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(new FormData(form).get("email")).toBe("owner@example.com");
    expect(screen.getByRole("status").textContent).toBe("Sending secure sign-in email…");
    expect(container.querySelector("form")?.getAttribute("aria-busy")).toBe("true");
    expect(fireEvent.submit(form)).toBe(false);
  });

  it("focuses an actionable error summary for retry", async () => {
    render(
      <AuthForm
        action="/auth/code"
        feedback={{ kind: "error", message: "Check the code and try again." }}
        pendingLabel="Verifying code…"
        submitLabel="Try code again"
      >
        <input name="token" />
      </AuthForm>,
    );

    const alert = screen.getByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(alert.getAttribute("tabindex")).toBe("-1");
    const button = screen.getByRole("button", { name: "Try code again" });
    expect((button.closest("fieldset") as HTMLFieldSetElement).disabled).toBe(false);
  });
});
