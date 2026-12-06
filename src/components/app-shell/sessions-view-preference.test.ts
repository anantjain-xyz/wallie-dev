// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseSessionsViewPreference,
  readSessionsViewPreference,
  SESSIONS_VIEW_STORAGE_KEY,
  subscribeSessionsViewPreference,
  useRememberedSessionsView,
  useSessionsViewPreference,
  writeSessionsViewPreference,
} from "@/components/app-shell/sessions-view-preference";

function PreferenceProbe() {
  const view = useSessionsViewPreference();
  return createElement("span", null, view ?? "none");
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("sessions view preference storage", () => {
  it.each(["board", "list"] as const)("round-trips %s", (view) => {
    writeSessionsViewPreference(view);
    expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe(view);
    expect(readSessionsViewPreference()).toBe(view);
  });

  it.each([null, undefined, "", "Board", "grid", "board ", "list\n"])(
    "rejects invalid value %j",
    (value) => {
      expect(parseSessionsViewPreference(value)).toBeNull();
    },
  );

  it("returns null when storage is empty", () => {
    expect(readSessionsViewPreference()).toBeNull();
  });

  it("tolerates a throwing getItem", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readSessionsViewPreference()).toBeNull();
  });

  it("retains the requested view when setItem fails", () => {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "list");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    let observed: string | null = null;
    const listener = vi.fn(() => {
      observed = readSessionsViewPreference();
    });
    const unsubscribe = subscribeSessionsViewPreference(listener);
    writeSessionsViewPreference("board");
    expect(listener).toHaveBeenCalledOnce();
    expect(observed).toBe("board");
    expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("list");
    expect(readSessionsViewPreference()).toBe("board");
    unsubscribe();
  });

  it("notifies same-tab subscribers when a write happens", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSessionsViewPreference(listener);
    writeSessionsViewPreference("board");
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
    writeSessionsViewPreference("list");
    expect(listener).toHaveBeenCalledOnce();
  });

  it("notifies on cross-tab storage events for its key", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSessionsViewPreference(listener);
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: SESSIONS_VIEW_STORAGE_KEY,
        newValue: "board",
      }),
    );
    expect(listener).toHaveBeenCalledOnce();

    window.dispatchEvent(new StorageEvent("storage", { key: "unrelated", newValue: "x" }));
    expect(listener).toHaveBeenCalledOnce();

    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("returns a null server snapshot so SSR ignores stored state", () => {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
    expect(renderToStaticMarkup(createElement(PreferenceProbe))).toBe("<span>none</span>");
  });

  it("returns the stored preference on the client", () => {
    window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
    const { result } = renderHook(() => useSessionsViewPreference());
    expect(result.current).toBe("board");
  });
});

describe("useRememberedSessionsView", () => {
  it("defaults to list before anything is stored", () => {
    const { result } = renderHook(() => useRememberedSessionsView(null));
    expect(result.current).toBe("list");
  });

  it("persists the active view and returns the remembered value", () => {
    const { result, rerender } = renderHook(
      ({ active }: { active: "board" | "list" | null }) => useRememberedSessionsView(active),
      { initialProps: { active: "board" as "board" | "list" | null } },
    );
    expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("board");
    expect(result.current).toBe("board");

    rerender({ active: "list" });
    expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("list");
    expect(result.current).toBe("list");

    rerender({ active: null });
    expect(window.localStorage.getItem(SESSIONS_VIEW_STORAGE_KEY)).toBe("list");
    expect(result.current).toBe("list");
  });

  it("updates in place when another tab changes the preference", () => {
    const { result } = renderHook(() => useRememberedSessionsView(null));
    expect(result.current).toBe("list");

    act(() => {
      window.localStorage.setItem(SESSIONS_VIEW_STORAGE_KEY, "board");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: SESSIONS_VIEW_STORAGE_KEY,
          newValue: "board",
        }),
      );
    });

    expect(result.current).toBe("board");
  });
});
