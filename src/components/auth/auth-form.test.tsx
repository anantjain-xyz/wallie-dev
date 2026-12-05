// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const script = vi.hoisted(() => ({ fails: false }));

// Stands in for the hCaptcha loader: reports the script as loaded or blocked.
vi.mock("next/script", () => ({
  default: function Script({ onError, onReady }: { onError?: () => void; onReady?: () => void }) {
    // Like the real loader, report once per mount whatever the handlers' identity.
    const handlers = useRef({ onError, onReady });
    useEffect(() => {
      if (script.fails) handlers.current.onError?.();
      else handlers.current.onReady?.();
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
  sitekey: string;
  size: string;
};

function installHCaptcha() {
  const widgets: WidgetOptions[] = [];
  const execute = vi.fn();
  const remove = vi.fn();
  window.hcaptcha = {
    execute,
    remove,
    render: (_container, options) => {
      widgets.push(options);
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
    cleanup();
    script.fails = false;
    delete window.hcaptcha;
    vi.restoreAllMocks();
  });

  it("runs the security check on submit and sends the form with its token", async () => {
    const { execute, widgets } = installHCaptcha();
    const { form, requestSubmit, token } = renderCaptchaForm();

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

  it("explains a failed security check and cancels the held submit", () => {
    const { widgets } = installHCaptcha();
    const { form, requestSubmit } = renderCaptchaForm();

    fireEvent.submit(form);
    act(() => widgets[0]!["error-callback"]());

    expect(screen.getByRole("alert").textContent).toContain("security check couldn’t run");
    expect(screen.getByRole("button", { name: "Send sign-in email" })).toBeTruthy();
    expect(fireEvent.submit(form)).toBe(false);
    expect(requestSubmit).not.toHaveBeenCalled();
  });

  it("explains a blocked hCaptcha script", () => {
    script.fails = true;
    const { form } = renderCaptchaForm();

    expect(screen.getByRole("alert").textContent).toContain("content blockers");
    expect(fireEvent.submit(form)).toBe(false);
  });

  it("shows the hCaptcha notice its invisible widget requires", () => {
    installHCaptcha();
    const { container } = renderCaptchaForm();

    expect(container.textContent).toContain("Protected by hCaptcha.");
    expect(container.querySelector('a[href="https://www.hcaptcha.com/privacy"]')).toBeTruthy();
    expect(container.querySelector('a[href="https://www.hcaptcha.com/terms"]')).toBeTruthy();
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
