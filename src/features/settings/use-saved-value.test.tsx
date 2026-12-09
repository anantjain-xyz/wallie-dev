// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { useSavedValue } from "./use-saved-value";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => refresh.mockReset());

it("shows a saved value until the server value moves past the one it was based on", () => {
  const { result, rerender } = renderHook(({ server }) => useSavedValue(server), {
    initialProps: { server: { revision: 1, label: "Old" } },
  });
  act(() => result.current[1]({ revision: 2, label: "New" }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(result.current[0]).toEqual({ revision: 2, label: "New" });

  // An equal server value rendered again (a new object) keeps the saved one.
  rerender({ server: { revision: 1, label: "Old" } });
  expect(result.current[0]).toEqual({ revision: 2, label: "New" });

  rerender({ server: { revision: 2, label: "New" } });
  expect(result.current[0]).toEqual({ revision: 2, label: "New" });

  // Once dropped, the saved value can't come back when the server changes again.
  rerender({ server: { revision: 3, label: "Elsewhere" } });
  expect(result.current[0]).toEqual({ revision: 3, label: "Elsewhere" });
});

it("bases later saves on the server value the first unsettled save started from", () => {
  const { result, rerender } = renderHook(({ server }) => useSavedValue(server), {
    initialProps: { server: 1 },
  });
  act(() => result.current[1](2));
  act(() => result.current[1](3));
  expect(result.current[0]).toBe(3);
  rerender({ server: 3 });
  expect(result.current[0]).toBe(3);
});
