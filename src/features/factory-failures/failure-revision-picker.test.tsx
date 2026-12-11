// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { FailureRevisionPicker } from "./failure-revision-picker";

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("PointerEvent", MouseEvent);
  for (const name of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture"]) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: () => false });
  }
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      matches: false,
      media: query,
      removeEventListener: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const current = {
  id: "63400000-0000-4000-8000-000000000001",
  label: "Factory revision · Activation 30",
  detail: "Active",
};
const pinned = {
  id: "63400000-0000-4000-8000-000000000002",
  label: "Factory revision · Activation 3",
  detail: "Historical",
};
const older = {
  id: "63400000-0000-4000-8000-000000000003",
  label: "Factory revision · Activation 5",
  detail: "Historical",
};

it("adds older revisions to the list from inside it and keeps a deep-linked revision", async () => {
  const user = userEvent.setup();
  const fetchPage = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ options: [older], next: null }));
  vi.stubGlobal("fetch", fetchPage);
  const onValueChange = vi.fn();
  render(
    <OverlayProvider>
      <FailureRevisionPicker
        endpoint="/failure-groups/revisions?factory=factory-a"
        initialPage={{ options: [current], next: current.id }}
        onValueChange={onValueChange}
        pinned={[pinned]}
        selected={pinned.id}
      />
    </OverlayProvider>,
  );
  const picker = screen.getByRole("combobox", { name: /Factory revision/ });
  // The control is already named "Factory revision", so options drop the prefix.
  expect(picker.textContent).toContain("Activation 3 · Historical");

  await user.click(picker);
  await user.click(await screen.findByRole("option", { name: "Show older revisions" }));
  await screen.findByText("Couldn’t load older revisions. Open the list and try again.");
  expect(onValueChange).not.toHaveBeenCalled();

  await user.click(picker);
  await user.click(await screen.findByRole("option", { name: "Show older revisions" }));
  await screen.findByText("Older revisions added.");
  expect(fetchPage).toHaveBeenLastCalledWith(
    new URL(
      `/failure-groups/revisions?factory=factory-a&before=${current.id}`,
      window.location.origin,
    ),
    { cache: "no-store" },
  );
  expect(picker.textContent).toContain("Activation 3");

  await user.click(picker);
  expect(screen.queryByRole("option", { name: "Show older revisions" })).toBeNull();
  await user.click(screen.getByRole("option", { name: "Activation 5 · Historical" }));
  expect(onValueChange).toHaveBeenCalledWith(older.id);
});
