// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ClaudeCodeConnectionPanel } from "@/features/settings/claude-code-connection-panel";
import { CodexConnectionPanel } from "@/features/settings/codex-connection-panel";
import { CursorConnectionPanel } from "@/features/settings/cursor-connection-panel";
import { OpenCodeConnectionPanel } from "@/features/settings/opencode-connection-panel";
import {
  isProviderStatusStale,
  PROVIDER_STATUS_STALE_AFTER_MS,
} from "@/features/settings/provider-status-cache";

const { refreshRoute } = vi.hoisted(() => ({ refreshRoute: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: refreshRoute }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  refreshRoute.mockReset();
});

describe("provider status cache", () => {
  it("treats server status as fresh through 60 seconds and stale after that", () => {
    const checkedAt = "2026-07-18T12:00:00.000Z";
    const checkedAtMs = Date.parse(checkedAt);

    expect(isProviderStatusStale(checkedAt, checkedAtMs + PROVIDER_STATUS_STALE_AFTER_MS)).toBe(
      false,
    );
    expect(isProviderStatusStale(checkedAt, checkedAtMs + PROVIDER_STATUS_STALE_AFTER_MS + 1)).toBe(
      true,
    );
  });

  it("does not duplicate provider status requests when fresh server data is mounted", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const checkedAt = new Date().toISOString();

    render(
      <>
        <CodexConnectionPanel initialStatus={{ checkedAt, connected: false }} />
        <ClaudeCodeConnectionPanel initialStatus={{ checkedAt, connected: false }} />
      </>,
    );

    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("seeds the reconnect form and status details from fresh server data", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(
      <CodexConnectionPanel
        initialStatus={{
          checkedAt: new Date().toISOString(),
          connected: false,
          credentialType: "codex_access_token",
          expired: true,
        }}
      />,
    );

    expect(screen.getByLabelText("Codex access token (Business/Enterprise)")).toBeTruthy();
    cleanup();

    render(
      <CodexConnectionPanel
        initialStatus={{
          checkedAt: new Date().toISOString(),
          connected: false,
          credentialType: "chatgpt_auth_json",
          reconnectReason: "fixture agent runtime error",
          reconnectRequired: true,
        }}
      />,
    );

    expect(screen.getByText("Reconnect required")).toBeTruthy();
    expect(screen.getByText("Reconnect ChatGPT or choose another Codex credential.")).toBeTruthy();
    expect(screen.queryByText("fixture agent runtime error")).toBeNull();
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renders a cached ChatGPT account without refetching fresh status", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(
      <CodexConnectionPanel
        initialStatus={{
          accountEmail: "owner@example.com",
          checkedAt: new Date().toISOString(),
          connected: true,
          credentialType: "chatgpt_auth_json",
        }}
      />,
    );

    expect(screen.getByText("Signed in as owner@example.com")).toBeTruthy();
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("routes a blocked ChatGPT setup prompt through the sandbox step selector", async () => {
    const fetchMock = vi.fn();
    const onSandboxConnectionSelect = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    render(
      <CodexConnectionPanel
        initialStatus={{ checkedAt: new Date().toISOString(), connected: false }}
        onSandboxConnectionSelect={onSandboxConnectionSelect}
        sandboxConnectionHref="#sandbox"
        sandboxConnectionLabel="Vercel Sandbox"
        sandboxConnectionReady={false}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: "Vercel Sandbox" }));

    expect(onSandboxConnectionSelect).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("background-revalidates stale server status for each mounted provider", async () => {
    const checkedAt = new Date(Date.now() - PROVIDER_STATUS_STALE_AFTER_MS - 1).toISOString();
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve({
        json: () => Promise.resolve({ checkedAt: new Date().toISOString(), connected: false }),
        ok: true,
        url,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <>
        <CodexConnectionPanel initialStatus={{ checkedAt, connected: false }} />
        <ClaudeCodeConnectionPanel initialStatus={{ checkedAt, connected: false }} />
      </>,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock).toHaveBeenCalledWith("/api/codex/connection", { cache: "no-store" });
    expect(fetchMock).toHaveBeenCalledWith("/api/claude-code/connection", {
      cache: "no-store",
    });
  });

  it.each([
    ["Codex", "No credential saved", CodexConnectionPanel],
    ["Claude Code", "No key saved", ClaudeCodeConnectionPanel],
    ["Cursor", "Not connected", CursorConnectionPanel],
    ["OpenCode", "No Zen key saved", OpenCodeConnectionPanel],
  ] as const)(
    "distinguishes pending, failed, signed-out, and missing %s access",
    async (provider, missing, Panel) => {
      const user = userEvent.setup();
      let resolveCheck: (response: Response) => void = () => {};
      const fetchMock = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve) => {
              resolveCheck = resolve;
            }),
        )
        .mockImplementationOnce(() => Promise.resolve(Response.json({}, { status: 401 })))
        .mockImplementationOnce(() =>
          Promise.resolve(
            Response.json({
              checkedAt: new Date().toISOString(),
              connected: false,
            }),
          ),
        );
      vi.stubGlobal("fetch", fetchMock);
      render(<Panel />);

      expect(screen.getByRole("status")).toHaveTextContent(`Checking ${provider} access…`);
      expect(screen.queryByText(missing)).not.toBeInTheDocument();
      resolveCheck(Response.json({ error: "fixture raw provider status detail" }, { status: 503 }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        `Couldn’t check ${provider} access.`,
      );
      expect(screen.queryByText("fixture raw provider status detail")).not.toBeInTheDocument();
      expect(screen.queryByText(missing)).not.toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Retry status check" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        `Sign in to Wallie to manage ${provider} access.`,
      );
      await user.click(screen.getByRole("button", { name: "Retry status check" }));
      expect(await screen.findByText(missing)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(3);
    },
  );

  it("does not call an unavailable workspace sandbox disconnected or block other Codex methods", async () => {
    const user = userEvent.setup();
    render(
      <CodexConnectionPanel
        initialStatus={{ checkedAt: new Date().toISOString(), connected: false }}
        sandboxConnectionUnavailable
        sandboxConnectionLabel="Vercel Sandbox"
        workspaceId="workspace-fixture"
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t check the workspace sandbox connection.",
    );
    expect(screen.queryByText(/Ask a workspace owner or admin/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in with ChatGPT" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Retry sandbox check" }));
    expect(refreshRoute).toHaveBeenCalledOnce();
    const key = screen.getByRole("button", { name: "OpenAI API key" });
    await user.click(key);
    expect(key).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Save API key" })).toBeVisible();
    expect(
      screen.queryByText("Couldn’t check the workspace sandbox connection."),
    ).not.toBeInTheDocument();
  });

  it("doesn’t echo an unknown callback flash or claim a connection from the query string alone", () => {
    const status = { checkedAt: new Date().toISOString(), connected: false };
    const { rerender } = render(
      <CodexConnectionPanel connectFlash="fixture-untrusted-flash" initialStatus={status} />,
    );
    expect(
      screen.getByText("Couldn’t complete Codex sign-in. Try again from Provider access."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/fixture-untrusted-flash/)).not.toBeInTheDocument();
    rerender(<CodexConnectionPanel connectFlash="success" initialStatus={status} />);
    expect(screen.queryByText("ChatGPT connected for Codex.")).not.toBeInTheDocument();
  });

  it("applies a completed ChatGPT callback receipt without calling it a key save", async () => {
    vi.useFakeTimers();
    const change = vi.fn();
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve(
          Response.json({
            expiresAt: "2099-12-31T00:00:00Z",
            flowId: "fixture-flow",
            status: "prompted",
          }),
        ),
      )
      .mockImplementationOnce(() =>
        Promise.resolve(
          Response.json({
            accountEmail: "codex@example.test",
            connected: true,
            credentialType: "chatgpt_auth_json",
          }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <CodexConnectionPanel
        initialStatus={{ checkedAt: new Date().toISOString(), connected: false }}
        onStatusChange={change}
        sandboxConnectionReady
        workspaceId="workspace-fixture"
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in with ChatGPT" }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      "/auth/callback/codex?flowId=fixture-flow&workspaceId=workspace-fixture",
    );
    expect(change).toHaveBeenCalledOnce();
    expect(screen.getByText("Signed in as codex@example.test")).toBeInTheDocument();
    expect(screen.getByLabelText("Connected")).toBeInTheDocument();
    expect(screen.queryByLabelText("Key saved")).not.toBeInTheDocument();
  });
});
