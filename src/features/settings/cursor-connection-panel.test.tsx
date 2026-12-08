// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CursorConnectionPanel } from "@/features/settings/cursor-connection-panel";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CursorConnectionPanel", () => {
  it("synchronizes externally refreshed connection status", () => {
    const { container, rerender } = render(
      <CursorConnectionPanel
        initialStatus={{
          accountEmail: "person@example.com",
          checkedAt: new Date().toISOString(),
          connected: true,
        }}
      />,
    );

    expect(screen.getByLabelText("Connected")).toBeInTheDocument();

    rerender(
      <CursorConnectionPanel
        initialStatus={{
          checkedAt: new Date().toISOString(),
          connected: false,
          reconnectReason: "fixture Cursor CLI stderr",
          reconnectRequired: true,
        }}
      />,
    );

    expect(screen.getByText("Reconnect required")).toBeInTheDocument();
    expect(screen.getByText("Reconnect Cursor to use your plan.")).toBeInTheDocument();
    expect(container).not.toHaveTextContent("fixture Cursor CLI stderr");
    expect(screen.getByRole("button", { name: "Reconnect Cursor" })).toBeInTheDocument();
  });

  it("adopts a fresh prop after a status failure without notifying the parent", async () => {
    const change = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 503 })));
    const { rerender } = render(<CursorConnectionPanel onStatusChange={change} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t check Cursor access.");
    rerender(
      <CursorConnectionPanel
        initialStatus={{
          checkedAt: new Date().toISOString(),
          connected: true,
          accountEmail: "current@example.test",
        }}
        onStatusChange={change}
      />,
    );
    expect(screen.getByText("current@example.test")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it("adopts a replacement account even when its status timestamps match", () => {
    const checkedAt = new Date().toISOString();
    const current = {
      accountEmail: "previous@example.test",
      checkedAt,
      connected: true,
      credentialTag: "11111111-1111-4111-8111-111111111111",
    };
    const { rerender } = render(<CursorConnectionPanel initialStatus={current} />);
    const replacement = {
      ...current,
      accountEmail: "replacement@example.test",
      credentialTag: "22222222-2222-4222-8222-222222222222",
    };
    rerender(<CursorConnectionPanel initialStatus={replacement} />);
    expect(screen.getByText("replacement@example.test")).toBeVisible();
    expect(screen.queryByText("previous@example.test")).not.toBeInTheDocument();
  });

  it("does not let an older in-flight status request overwrite a refreshed prop", async () => {
    const change = vi.fn();
    const held = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(held.promise));
    const { rerender } = render(<CursorConnectionPanel onStatusChange={change} />);
    const checkedAt = new Date().toISOString();
    rerender(
      <CursorConnectionPanel
        initialStatus={{
          checkedAt,
          connected: true,
          accountEmail: "new@example.test",
        }}
        onStatusChange={change}
      />,
    );
    await act(async () =>
      held.resolve(
        Response.json({
          checkedAt: "2026-05-01T00:00:00Z",
          connected: true,
          accountEmail: "old@example.test",
        }),
      ),
    );
    expect(screen.getByText("new@example.test")).toBeVisible();
    expect(screen.queryByText("old@example.test")).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it("navigates a sign-in popup once per login URL", async () => {
    vi.useFakeTimers();
    const navigate = vi.fn();
    const popupLocation = {} as Location;
    Object.defineProperty(popupLocation, "href", { set: navigate });
    const popup = {
      close: vi.fn(),
      closed: false,
      location: popupLocation,
    } as unknown as Window;
    vi.spyOn(window, "open").mockReturnValue(popup);
    const flow = {
      expiresAt: "2099-01-01T00:00:00.000Z",
      flowId: "flow-1",
      loginUrl: "https://cursor.com/login/flow-1",
      status: "prompted",
    };
    let pollCount = 0;
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "POST") pollCount += 1;
      return Promise.resolve({
        json: async () =>
          init?.method === "POST"
            ? { ...flow, loginUrl: undefined, status: "starting" }
            : {
                ...flow,
                loginUrl:
                  pollCount >= 3 ? "https://cursor.com/login/reclaimed-flow-1" : flow.loginUrl,
              },
        ok: true,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <CursorConnectionPanel
        initialStatus={{ checkedAt: new Date().toISOString(), connected: false }}
      />,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in with Cursor" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Open Cursor sign-in" })).toHaveClass("ui-button", {
      exact: true,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(navigate).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(navigate).toHaveBeenCalledTimes(2);
  });
});
