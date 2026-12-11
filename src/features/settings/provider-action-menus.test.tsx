// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SelectField } from "@/components/ui/select";
import { ClaudeCodeConnectionPanel } from "@/features/settings/claude-code-connection-panel";
import { CodexConnectionPanel } from "@/features/settings/codex-connection-panel";
import { CursorConnectionPanel } from "@/features/settings/cursor-connection-panel";
import { OpenCodeConnectionPanel } from "@/features/settings/opencode-connection-panel";
import { ACCESS_REQUEST_TIMEOUT_MS } from "@/features/settings/access-request-deadline";
import { useProviderRemoval } from "@/features/settings/provider-removal";

const generation = "11111111-1111-4111-8111-111111111111";
const replacementGeneration = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  class ResizeObserverStub {
    disconnect() {}
    observe() {}
    unobserve() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("PointerEvent", MouseEvent);
  Object.defineProperty(HTMLElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function expectNotIsolated(element: HTMLElement) {
  expect(element.closest("[aria-hidden='true']")).toBeNull();
  expect(element.closest("[inert]")).toBeNull();
}

function SurroundingSettings({ children }: { children: ReactNode }) {
  return (
    <div data-testid="application">
      <h2>Agent</h2>
      <p>Provider</p>
      {children}
      <p>Concurrency</p>
    </div>
  );
}

describe("settings selects", () => {
  it("does not hide Settings when the Agent provider SelectField is open", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <OverlayProvider>
        <SurroundingSettings>
          <SelectField
            label="Agent provider"
            onValueChange={onValueChange}
            options={[
              { label: "Codex", value: "codex" },
              { label: "Claude Code", value: "claude_code" },
            ]}
            value="codex"
          />
        </SurroundingSettings>
      </OverlayProvider>,
    );

    await user.click(screen.getByRole("combobox", { name: "Agent provider" }));
    expect(await screen.findByRole("listbox", { name: "Agent provider" })).toBeVisible();
    expect(screen.getByRole("option", { name: "Claude Code" })).toBeVisible();

    expectNotIsolated(screen.getByTestId("application"));
    expectNotIsolated(screen.getByRole("heading", { name: "Agent" }));
    expectNotIsolated(screen.getByText("Provider"));
    expectNotIsolated(screen.getByText("Concurrency"));
    expect(screen.getByText("Provider")).toBeVisible();
    expect(screen.getByText("Concurrency")).toBeVisible();

    await user.click(screen.getByText("Concurrency"));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onValueChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("combobox", { name: "Agent provider" }));
    await user.click(await screen.findByRole("option", { name: "Claude Code" }));
    expect(onValueChange).toHaveBeenCalledWith("claude_code");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(screen.getByRole("combobox", { name: "Agent provider" })).toBeVisible();
    expectNotIsolated(screen.getByTestId("application"));
  });
});

describe("provider action menus", () => {
  const providers = [
    {
      action: "Remove API key",
      endpoint: "/api/codex/connection",
      fallback: () => screen.getByRole("button", { name: "OpenAI API key" }),
      keep: "Keep key",
      label: "Codex credential actions",
      target: "Remove your OpenAI API key?",
      pending: "Removing…",
      response: {
        connected: true,
        credentialType: "platform_api_key",
        updatedAt: "2026-07-18T12:00:00.000Z",
      },
      surrounding: ["Key saved", "OpenAI API key"],
      view: <CodexConnectionPanel />,
    },
    {
      action: "Remove access token",
      endpoint: "/api/codex/connection",
      fallback: () => screen.getByRole("button", { name: /Codex access token/ }),
      keep: "Keep token",
      label: "Codex credential actions",
      pending: "Removing…",
      response: { connected: true, credentialType: "codex_access_token" },
      surrounding: ["Token saved"],
      target: "Remove your Codex access token?",
      view: <CodexConnectionPanel />,
    },
    {
      action: "Disconnect ChatGPT",
      endpoint: "/api/codex/connection",
      fallback: () => screen.getByRole("button", { name: "ChatGPT subscription" }),
      keep: "Keep connection",
      label: "Codex credential actions",
      pending: "Disconnecting…",
      response: {
        accountEmail: "chatgpt@example.test",
        connected: true,
        credentialType: "chatgpt_auth_json",
      },
      surrounding: ["Signed in as chatgpt@example.test", "Connected"],
      target: "Disconnect ChatGPT?",
      view: <CodexConnectionPanel />,
    },
    {
      action: "Remove API key",
      endpoint: "/api/claude-code/connection",
      fallback: () => screen.getByLabelText("Anthropic API key"),
      keep: "Keep key",
      label: "Claude Code credential actions",
      pending: "Removing…",
      response: { connected: true, updatedAt: "2026-07-18T12:00:00.000Z" },
      surrounding: ["Key saved", "Anthropic API key"],
      target: "Remove your Anthropic API key?",
      view: <ClaudeCodeConnectionPanel />,
    },
    {
      action: "Disconnect Cursor",
      endpoint: "/api/cursor/connection",
      fallback: () => screen.getByRole("button", { name: "Sign in with Cursor" }),
      keep: "Keep connection",
      label: "Cursor credential actions",
      pending: "Disconnecting…",
      response: {
        accountEmail: "cursor@example.test",
        connected: false,
        expired: true,
      },
      surrounding: ["cursor@example.test", "Expired"],
      target: "Disconnect Cursor?",
      view: <CursorConnectionPanel />,
    },
    {
      action: "Remove API key",
      endpoint: "/api/opencode/connection",
      fallback: () => screen.getByLabelText("OpenCode Zen API key"),
      keep: "Keep key",
      label: "OpenCode Zen credential actions",
      pending: "Removing…",
      response: { connected: true },
      surrounding: ["Key saved", "OpenCode Zen API key"],
      target: "Remove your OpenCode Zen API key?",
      view: <OpenCodeConnectionPanel />,
    },
    {
      action: "Remove API key",
      endpoint: "/api/opencode/providers/opencode-go",
      fallback: () => screen.getByLabelText("Provider API key"),
      keep: "Keep key",
      label: "OpenCode Go (opencode-go) credential actions",
      pending: "Removing…",
      response: {
        connected: false,
        providers: [
          {
            credentialTag: replacementGeneration,
            providerId: "openrouter",
            updatedAt: "2026-07-18T12:00:00.000Z",
          },
          {
            credentialTag: generation,
            providerId: "opencode-go",
            updatedAt: "2026-07-18T12:00:00.000Z",
          },
        ],
      },
      surrounding: ["OpenCode Go", "Key saved"],
      target: "Remove your OpenCode Go (opencode-go) API key?",
      view: <OpenCodeConnectionPanel />,
    },
  ];

  it.each(providers)(
    "opens $label on its first enabled item without hiding Settings",
    async ({ action, label, response, surrounding, view }) => {
      const fetchMock = vi.fn().mockResolvedValue(
        Response.json({
          checkedAt: new Date().toISOString(),
          credentialTag: generation,
          ...response,
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const user = userEvent.setup();
      render(
        <OverlayProvider>
          <SurroundingSettings>{view}</SurroundingSettings>
        </OverlayProvider>,
      );

      const trigger = await screen.findByRole("button", { name: label });
      await user.click(trigger);
      expect(await screen.findByRole("menu", { name: label })).toBeVisible();
      expect(screen.getByRole("menuitem", { name: action })).toHaveFocus();

      expectNotIsolated(screen.getByTestId("application"));
      expectNotIsolated(screen.getByRole("heading", { name: "Agent" }));
      expectNotIsolated(screen.getByText("Provider"));
      expectNotIsolated(screen.getByText("Concurrency"));
      for (const copy of surrounding) {
        expectNotIsolated(screen.getAllByText(copy)[0]);
      }

      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menu", { name: label })).toBeNull());
      expect(trigger).toHaveFocus();

      await user.click(trigger);
      expect(await screen.findByRole("menu", { name: label })).toBeVisible();
      await user.click(screen.getByText("Concurrency"));
      await waitFor(() => expect(screen.queryByRole("menu", { name: label })).toBeNull());
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    },
  );

  it.each(providers)(
    "confirms $target before sending the exact deletion and retains the row on failure",
    async ({
      action,
      endpoint,
      fallback,
      keep,
      label,
      pending,
      response,
      surrounding,
      target,
      view,
    }) => {
      let finishRemoval: (receipt: Response) => void = () => {};
      const tag = endpoint === "/api/codex/connection" ? `${generation}.1` : generation;
      const saved = {
        checkedAt: new Date().toISOString(),
        credentialTag: tag,
        ...response,
      };
      let removed = false;
      const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "DELETE"
          ? new Promise<Response>((resolve) => {
              finishRemoval = resolve;
            })
          : Promise.resolve(
              Response.json(
                removed
                  ? {
                      ...saved,
                      connected: false,
                      providers: saved.providers?.filter(
                        ({ providerId }) => providerId !== "opencode-go",
                      ),
                    }
                  : saved,
              ),
            ),
      );
      vi.stubGlobal("fetch", fetchMock);
      const user = userEvent.setup();
      render(
        <OverlayProvider>
          <SurroundingSettings>{view}</SurroundingSettings>
        </OverlayProvider>,
      );

      const trigger = await screen.findByRole("button", { name: label });
      const deletions = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE");
      async function showConfirmation() {
        await user.click(trigger);
        await user.click(await screen.findByRole("menuitem", { name: action }));
        return screen.findByRole("alertdialog", { name: target });
      }

      let dialog = await showConfirmation();
      expect(deletions()).toHaveLength(0);
      expect(dialog).toHaveAccessibleDescription(expect.stringContaining("your Wallie account"));
      if ("accountEmail" in response) expect(dialog).toHaveTextContent(response.accountEmail!);
      if (endpoint.includes("/providers/")) expect(dialog).toHaveTextContent("opencode-go/");
      expect(within(dialog).getByRole("button", { name: keep })).toHaveFocus();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(deletions()).toHaveLength(0);

      dialog = await showConfirmation();
      await user.click(within(dialog).getByRole("button", { name: action }));
      expect(deletions()).toEqual([
        [
          endpoint,
          expect.objectContaining({
            headers: { "If-Match": `"${tag}"` },
            method: "DELETE",
          }),
        ],
      ]);
      expect(dialog).toHaveAttribute("aria-busy", "true");
      expect(within(dialog).getByRole("button", { name: pending })).toBeDisabled();
      expect(within(dialog).getByRole("button", { name: keep })).toBeDisabled();
      expect(screen.getAllByText(surrounding[0])[0]).toBeVisible();
      await user.keyboard("{Escape}");
      expect(dialog).toBeInTheDocument();

      finishRemoval(Response.json({ error: "fixture internal detail" }, { status: 503 }));
      expect(await within(dialog).findByRole("alert")).toHaveTextContent("couldn’t confirm");
      expect(dialog).not.toHaveTextContent("fixture internal detail");
      expect(within(dialog).queryByRole("button", { name: action })).not.toBeInTheDocument();
      await user.click(within(dialog).getByRole("button", { name: "Close and check access" }));
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(fetchMock.mock.calls.filter(([, init]) => !init?.method)).toHaveLength(2);
      expect(deletions()).toHaveLength(1);
      expect(screen.getAllByText(surrounding[0])[0]).toBeVisible();

      dialog = await showConfirmation();
      await user.click(within(dialog).getByRole("button", { name: action }));
      expect(deletions()).toHaveLength(2);
      removed = true;
      finishRemoval(new Response(null, { status: 204 }));
      await waitFor(() => expect(fallback()).toHaveFocus());
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(trigger).not.toBeInTheDocument();
      if (endpoint.includes("/providers/")) expect(screen.getByText("OpenRouter")).toBeVisible();
    },
  );

  it("checks a wizard seed without a version and names the account it actually read", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        accountEmail: "confirmed@example.test",
        checkedAt: new Date().toISOString(),
        connected: true,
        credentialTag: generation,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <OverlayProvider>
        <CursorConnectionPanel
          initialStatus={{
            accountEmail: "cached@example.test",
            checkedAt: new Date().toISOString(),
            connected: true,
          }}
        />
      </OverlayProvider>,
    );
    const menu = screen.getByRole("button", { name: "Cursor credential actions" });
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(menu);
    await user.click(screen.getByRole("menuitem", { name: "Disconnect Cursor" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect Cursor?" });
    expect(dialog).toHaveAccessibleDescription(expect.stringContaining("confirmed@example.test"));
    expect(dialog).not.toHaveTextContent("cached@example.test");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("holds the Claude Code mutation lock from checking a legacy seed through confirmation", async () => {
    const checked = Promise.withResolvers<{ credentialTag?: string }>();
    const refresh = vi.fn(() => checked.promise);
    const lock = { current: true };
    const { result } = renderHook(() =>
      useProviderRemoval<{ credentialTag?: string }>("Claude Code", {}, refresh, lock),
    );
    const request = () =>
      result.current.request(
        ({ credentialTag }) => ({
          action: "key",
          description: "Remove the saved key from your Wallie account.",
          endpoint: "/api/claude-code/connection",
          fallbackFocusRef: { current: null },
          onRemoved: vi.fn(),
          successMessage: "Anthropic API key removed.",
          tag: credentialTag,
          title: "Remove your Anthropic API key?",
        }),
        null,
      );

    await act(request);
    expect(refresh).not.toHaveBeenCalled();
    lock.current = false;
    let pending: Promise<void>;
    await act(async () => {
      pending = request();
    });
    expect(result.current.checking).toBe(true);
    expect(lock.current).toBe(true);
    await act(async () => {
      checked.resolve({ credentialTag: generation });
      await pending;
    });
    expect(result.current.dialog?.props.open).toBe(true);
    expect(lock.current).toBe(true);
    await act(async () => result.current.dialog?.props.onOpenChange(false));
    expect(lock.current).toBe(false);
  });

  it("keeps newer Cursor status when an older successful removal receipt arrives", async () => {
    const user = userEvent.setup();
    const deleted = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(deleted.promise));
    const change = vi.fn();
    const original = {
      accountEmail: "original@example.test",
      checkedAt: new Date().toISOString(),
      connected: true,
      credentialTag: generation,
    };
    const view = (status: typeof original) => (
      <OverlayProvider>
        <CursorConnectionPanel initialStatus={status} onStatusChange={change} />
      </OverlayProvider>
    );
    const { rerender } = render(view(original));
    await user.click(screen.getByRole("button", { name: "Cursor credential actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Disconnect Cursor" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Disconnect Cursor?" });
    await user.click(within(dialog).getByRole("button", { name: "Disconnect Cursor" }));
    rerender(
      view({
        ...original,
        accountEmail: "newer@example.test",
        credentialTag: replacementGeneration,
      }),
    );
    await act(async () => deleted.resolve(new Response(null, { status: 204 })));
    expect(screen.getByText("newer@example.test")).toBeVisible();
    expect(screen.queryByText("Not connected")).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it("requires fresh confirmation when another tab replaces the named Cursor account", async () => {
    const user = userEvent.setup();
    const saved = {
      accountEmail: "original@example.test",
      checkedAt: new Date().toISOString(),
      connected: true,
      credentialTag: generation,
    };
    const latest = {
      ...saved,
      accountEmail: "replacement@example.test",
      credentialTag: replacementGeneration,
    };
    const fetchMock = vi.fn((_endpoint: string, init?: RequestInit) =>
      Promise.resolve(
        init?.method === "DELETE"
          ? (init.headers as Record<string, string>)["If-Match"] === `"${generation}"`
            ? new Response(null, { status: 412 })
            : new Response(null, { status: 204 })
          : Response.json(latest),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <OverlayProvider>
        <CursorConnectionPanel initialStatus={saved} />
      </OverlayProvider>,
    );
    const open = async () => {
      await user.click(screen.getByRole("button", { name: "Cursor credential actions" }));
      await user.click(screen.getByRole("menuitem", { name: "Disconnect Cursor" }));
      return screen.findByRole("alertdialog", { name: "Disconnect Cursor?" });
    };
    const original = await open();
    expect(original).toHaveTextContent("original@example.test");
    await user.click(within(original).getByRole("button", { name: "Disconnect Cursor" }));
    expect(await within(original).findByRole("alert")).toHaveTextContent(
      "The saved credential changed",
    );
    expect(
      within(original).queryByRole("button", { name: "Disconnect Cursor" }),
    ).not.toBeInTheDocument();
    const recheck = within(original).getByRole("button", { name: "Close and check access" });
    expect(recheck).toHaveFocus();
    await user.click(recheck);
    expect(await screen.findByText("replacement@example.test")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, options]) => options?.method === "DELETE")).toHaveLength(
      1,
    );
    const confirmed = await open();
    expect(confirmed).toHaveTextContent("replacement@example.test");
    await user.click(within(confirmed).getByRole("button", { name: "Disconnect Cursor" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Sign in with Cursor" })).toHaveFocus(),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/cursor/connection",
      expect.objectContaining({
        method: "DELETE",
        headers: { "If-Match": `"${replacementGeneration}"` },
      }),
    );
  });

  it("leaves a held DELETE unconfirmed at the deadline and does not replay it", async () => {
    const user = userEvent.setup();
    const seed = {
      checkedAt: new Date().toISOString(),
      connected: true,
      credentialTag: generation,
    };
    const held = Promise.withResolvers<Response>();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      init?.method === "DELETE"
        ? held.promise
        : Promise.resolve(Response.json({ ...seed, connected: false })),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <OverlayProvider>
        <ClaudeCodeConnectionPanel initialStatus={seed} />
      </OverlayProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Claude Code credential actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove API key" }));
    const dialog = await screen.findByRole("alertdialog");
    vi.useFakeTimers();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove API key" }));
    await act(async () => vi.advanceTimersByTimeAsync(ACCESS_REQUEST_TIMEOUT_MS));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("couldn’t confirm");
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => held.resolve(new Response(null, { status: 204 })));
    expect(
      within(dialog).queryByRole("button", { name: "Remove API key" }),
    ).not.toBeInTheDocument();
    vi.useRealTimers();
    await user.click(within(dialog).getByRole("button", { name: "Close and check access" }));
    expect(await screen.findByText("No key saved")).toBeVisible();
    expect(fetchMock.mock.calls.map(([, options]) => options?.method ?? "GET")).toEqual([
      "DELETE",
      "GET",
    ]);
  });

  it.each([
    { receipt: "removed", focus: "key field" },
    { receipt: "unavailable", focus: "retry button" },
    { receipt: "removed", focus: "another setting" },
  ])("keeps focus on $focus after a delayed $receipt recheck", async ({ receipt, focus }) => {
    const user = userEvent.setup();
    const recheck = Promise.withResolvers<Response>();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      init?.method === "DELETE"
        ? Promise.resolve(Response.json({}, { status: 503 }))
        : recheck.promise,
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <OverlayProvider>
        <ClaudeCodeConnectionPanel
          initialStatus={{
            checkedAt: new Date().toISOString(),
            connected: true,
            credentialTag: generation,
          }}
        />
        <button type="button">Another setting</button>
      </OverlayProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Claude Code credential actions" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Remove API key" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Remove API key" }));
    await user.click(await within(dialog).findByRole("button", { name: "Close and check access" }));
    await waitFor(() => expect(trigger).toHaveFocus());

    const another = screen.getByRole("button", { name: "Another setting" });
    if (focus === "another setting") await user.click(another);
    await act(async () =>
      recheck.resolve(
        receipt === "unavailable"
          ? Response.json({}, { status: 503 })
          : Response.json({ checkedAt: new Date().toISOString(), connected: false }),
      ),
    );
    expect(trigger).not.toBeInTheDocument();
    await waitFor(() => {
      const target =
        focus === "retry button"
          ? screen.getByRole("button", { name: "Retry status check" })
          : focus === "key field"
            ? screen.getByLabelText("Anthropic API key")
            : another;
      expect(target).toHaveFocus();
    });
    expect(fetchMock.mock.calls.map(([, options]) => options?.method ?? "GET")).toEqual([
      "DELETE",
      "GET",
    ]);
  });
});
