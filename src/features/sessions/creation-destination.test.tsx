// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clientMocks = vi.hoisted(() => ({
  loadSessionCreationFactoriesFromClient: vi.fn(),
}));

vi.mock("@/features/sessions/client", () => clientMocks);

import {
  useSessionCreationDestination,
  type SessionCreationScope,
} from "@/features/sessions/creation-destination";

const workspaceId = "workspace-1";
const bench = { id: "bench", name: "Bench factory" };
const central = { id: "central", name: "Default factory" };

type InitialProps = {
  contextKey: string;
  initialFactories?: readonly { id: string; name: string }[];
  open: boolean;
  scope: SessionCreationScope;
};

function renderDestination(initialProps: Partial<InitialProps> = {}) {
  return renderHook(
    ({ contextKey, initialFactories, open, scope }: InitialProps) =>
      useSessionCreationDestination(scope, open, workspaceId, contextKey, initialFactories),
    {
      initialProps: {
        contextKey: "context-1",
        open: true,
        scope: { kind: "all" } as SessionCreationScope,
        ...initialProps,
      },
    },
  );
}

beforeEach(() => {
  clientMocks.loadSessionCreationFactoriesFromClient.mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useSessionCreationDestination", () => {
  it("uses initial factories immediately while the background refresh is in flight", async () => {
    const pending = Promise.withResolvers<{ id: string; name: string }[]>();
    clientMocks.loadSessionCreationFactoriesFromClient.mockReturnValue(pending.promise);

    const { result } = renderDestination({ initialFactories: [central] });

    expect(result.current.factories).toEqual([central]);
    expect(result.current.catalogReady).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isRefreshing).toBe(true);
    expect(result.current.factory).toEqual(central);
    expect(result.current.error).toBeNull();

    await act(async () => pending.resolve([central]));
    expect(result.current.isRefreshing).toBe(false);
  });

  it("retains the last fetched catalog across reopens instead of regressing to stale props", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([bench, central]);
    const { result, rerender } = renderDestination({ initialFactories: [central] });

    await waitFor(() => expect(result.current.factories).toEqual([bench, central]));

    rerender({
      contextKey: "context-1",
      initialFactories: [central],
      open: false,
      scope: { kind: "all" },
    });
    rerender({
      contextKey: "context-1",
      initialFactories: [central],
      open: true,
      scope: { kind: "all" },
    });

    expect(result.current.factories).toEqual([bench, central]);
  });

  it("adopts a fresher shell baseline when initial factories change", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockReturnValue(
      Promise.withResolvers<{ id: string; name: string }[]>().promise,
    );
    const { result, rerender } = renderDestination({ initialFactories: [central] });
    expect(result.current.factories).toEqual([central]);

    rerender({
      contextKey: "context-1",
      initialFactories: [bench],
      open: true,
      scope: { kind: "all" },
    });

    await waitFor(() => expect(result.current.factories).toEqual([bench]));
  });

  it("keeps optimistic factories when the refresh fails", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockRejectedValue(new Error("Network down"));
    const { result } = renderDestination({ initialFactories: [central] });

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.factories).toEqual([central]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it("exposes a retryable failure when the retained list is empty", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockRejectedValueOnce(
      new Error("Network down"),
    );
    const { result } = renderDestination({ initialFactories: [] });

    expect(result.current.factories).toEqual([]);
    await waitFor(() => expect(result.current.error).toBe("Network down"));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.catalogReady).toBe(true);

    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValueOnce([central]);
    act(() => result.current.reload());

    await waitFor(() => expect(result.current.factories).toEqual([central]));
    expect(result.current.error).toBeNull();
  });

  it("keeps the no-access state when the refresh succeeds with an empty list", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([]);
    const { result } = renderDestination({ initialFactories: [] });

    expect(result.current.factories).toEqual([]);
    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.error).toBeNull();
  });

  it("surfaces a blocking error and retries only when no factory data exists", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockRejectedValueOnce(
      new Error("Network down"),
    );
    const { result } = renderDestination();

    await waitFor(() => expect(result.current.error).toBe("Network down"));
    expect(result.current.factories).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.catalogReady).toBe(false);

    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValueOnce([central]);
    act(() => result.current.reload());

    await waitFor(() => expect(result.current.factories).toEqual([central]));
    expect(result.current.error).toBeNull();
  });

  it("keeps a referentially stable catalog when the refresh is unchanged", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([bench, central]);
    const { result, rerender } = renderDestination({ initialFactories: [bench, central] });
    await waitFor(() => expect(result.current.factories).toEqual([bench, central]));
    const loaded = result.current.factories;

    rerender({
      contextKey: "context-1",
      initialFactories: [bench, central],
      open: false,
      scope: { kind: "all" },
    });
    rerender({
      contextKey: "context-1",
      initialFactories: [bench, central],
      open: true,
      scope: { kind: "all" },
    });

    await waitFor(() => expect(result.current.isRefreshing).toBe(false));
    expect(result.current.factories).toBe(loaded);
  });

  it("requires a choice when an all-scope catalog grows from one factory", async () => {
    const pending = Promise.withResolvers<{ id: string; name: string }[]>();
    clientMocks.loadSessionCreationFactoriesFromClient
      .mockResolvedValueOnce([central])
      .mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderDestination({ initialFactories: [central] });
    await waitFor(() => expect(result.current.factory).toEqual(central));

    rerender({
      contextKey: "context-1",
      initialFactories: [central],
      open: false,
      scope: { kind: "all" },
    });
    rerender({
      contextKey: "context-1",
      initialFactories: [central],
      open: true,
      scope: { kind: "all" },
    });

    expect(result.current.factory).toEqual(central);
    await act(async () => pending.resolve([bench, central]));

    expect(result.current.factory).toBeUndefined();
    expect(result.current.unavailable).toBe(false);
    expect(result.current.factories).toEqual([bench, central]);
  });

  it("updates a renamed factory label in place", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([central]);
    const { result, rerender } = renderDestination({
      initialFactories: [central],
      scope: { kind: "factory", factory: central },
    });
    await waitFor(() => expect(result.current.factory).toEqual(central));

    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([
      { ...central, name: "Renamed factory" },
    ]);
    rerender({
      contextKey: "context-1",
      initialFactories: [central],
      open: false,
      scope: { kind: "factory", factory: central },
    });
    rerender({
      contextKey: "context-1",
      initialFactories: [central],
      open: true,
      scope: { kind: "factory", factory: central },
    });

    await waitFor(() => expect(result.current.factory?.name).toBe("Renamed factory"));
  });

  it("marks a removed selected factory unavailable", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([bench]);
    const { result } = renderDestination({
      initialFactories: [bench, central],
      scope: { kind: "factory", factory: central },
    });
    expect(result.current.factory).toEqual(central);

    await waitFor(() => expect(result.current.factories).toEqual([bench]));
    expect(result.current.factory).toBeUndefined();
    expect(result.current.unavailable).toBe(true);
  });

  it("auto-selects the remaining factory when an all-scope catalog shrinks", async () => {
    clientMocks.loadSessionCreationFactoriesFromClient.mockResolvedValue([central]);
    const { result } = renderDestination({ initialFactories: [bench, central] });
    expect(result.current.factory).toBeUndefined();

    await waitFor(() => expect(result.current.factories).toEqual([central]));
    expect(result.current.factory).toEqual(central);
  });

  it("ignores a late response from a previous open cycle", async () => {
    const stale = Promise.withResolvers<{ id: string; name: string }[]>();
    clientMocks.loadSessionCreationFactoriesFromClient
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce([bench]);
    const { result, rerender } = renderDestination({ initialFactories: [central] });
    expect(result.current.factories).toEqual([central]);

    rerender({
      contextKey: "context-2",
      initialFactories: [central],
      open: true,
      scope: { kind: "all" },
    });
    await act(async () => stale.resolve([bench, central]));

    await waitFor(() => expect(result.current.factories).toEqual([bench]));
  });
});
