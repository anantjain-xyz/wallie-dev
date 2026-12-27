// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { ProjectionControls } from "./projection-controls";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const scope = { factoryId: "example-factory", workspaceId: "example-workspace" };

function show(paused: boolean, rebuilding = false) {
  render(
    <OverlayProvider>
      <section aria-label="Projection controls">
        <ProjectionControls {...scope} paused={paused} rebuilding={rebuilding} />
      </section>
    </OverlayProvider>,
  );
  return within(screen.getByRole("region", { name: "Projection controls" }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refresh.mockReset();
});

it.each([
  {
    action: "pause",
    label: "Pause data updates",
    pending: "Pausing…",
    paused: false,
    after: "Resume data updates",
    disabledAfter: "false",
  },
  {
    action: "resume",
    label: "Resume data updates",
    pending: "Resuming…",
    paused: true,
    after: "Pause data updates",
    disabledAfter: "false",
  },
  {
    action: "rebuild",
    label: "Rebuild data",
    pending: "Requesting rebuild…",
    paused: true,
    after: "Rebuild data",
    // The requested rebuild is queued, so another can't be requested.
    disabledAfter: "true",
  },
])("names the pending $action, prevents more requests, and shows the saved state", async (item) => {
  const response = Promise.withResolvers<Response>();
  const fetch = vi.fn().mockReturnValue(response.promise);
  vi.stubGlobal("fetch", fetch);
  const controls = show(item.paused);
  const status = controls.getByRole("status");
  const action = screen.getByRole("button", { name: item.label });
  action.focus();
  fireEvent.click(action);
  const dialog = await screen.findByRole("alertdialog", { name: `${item.label}?` });
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: item.label }));
  expect(action).toHaveAccessibleName(item.pending);
  await waitFor(() => expect(action).toHaveFocus());
  expect(status).toHaveTextContent(item.pending);
  for (const button of screen.getAllByRole("button")) {
    expect(button).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button);
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    "/api/workspaces/example-workspace/factories/example-factory/projection-control",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ action: item.action }) }),
  );

  response.resolve(Response.json({ ok: true }));
  await waitFor(() => {
    expect(status).toHaveTextContent(
      item.action === "rebuild" ? "Rebuild requested." : `Data updates ${item.action}d.`,
    );
    expect(action).toHaveAccessibleName(item.after);
    expect(action).toHaveAttribute("aria-disabled", item.disabledAfter);
  });
  expect(controls.getByRole("status")).toBe(status);
  expect(action).toHaveFocus();
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps queued rebuilds unavailable and reports a rejected action without refreshing", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ error: "Action no longer available." }, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  const controls = show(true, true);
  const rebuild = screen.getByRole("button", { name: "Rebuild data" });
  expect(rebuild).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(rebuild);
  expect(fetch).not.toHaveBeenCalled();

  const resume = screen.getByRole("button", { name: "Resume data updates" });
  fireEvent.click(resume);
  const prompt = await screen.findByRole("alertdialog", { name: "Resume data updates?" });
  fireEvent.click(within(prompt).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(resume).toHaveFocus());
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(resume);
  const confirmed = await screen.findByRole("alertdialog", { name: "Resume data updates?" });
  fireEvent.click(within(confirmed).getByRole("button", { name: "Resume data updates" }));
  await waitFor(() =>
    expect(controls.getByRole("status")).toHaveTextContent("Action no longer available."),
  );
  await waitFor(() => expect(resume).toHaveFocus());
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Resume data updates" })).toHaveAttribute(
    "aria-disabled",
    "false",
  );
  expect(rebuild).toHaveAttribute("aria-disabled", "true");
});

it("shows a finished rebuild from a newer health read, even when it matches the old state", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ok: true })));
  const props = { ...scope, paused: false, rebuilding: false };
  const { rerender } = render(
    <OverlayProvider>
      <ProjectionControls {...props} evaluatedAt="2026-12-09T06:00:00Z" />
    </OverlayProvider>,
  );
  const rebuild = screen.getByRole("button", { name: "Rebuild data" });
  fireEvent.click(rebuild);
  const dialog = await screen.findByRole("alertdialog", { name: "Rebuild data?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Rebuild data" }));
  await waitFor(() => expect(rebuild).toHaveAttribute("aria-disabled", "true"));
  expect(refresh).toHaveBeenCalledOnce();

  // The refresh read the health after the rebuild had already finished.
  rerender(
    <OverlayProvider>
      <ProjectionControls {...props} evaluatedAt="2026-12-09T06:00:05Z" />
    </OverlayProvider>,
  );
  expect(rebuild).toHaveAttribute("aria-disabled", "false");
});
