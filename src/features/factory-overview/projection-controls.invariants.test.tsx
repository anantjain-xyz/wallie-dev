// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { ProjectionControls } from "./projection-controls";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const ACTIONS = [
  { action: "pause", label: "Pause data updates", paused: false, pending: "Pausing…" },
  { action: "resume", label: "Resume data updates", paused: true, pending: "Resuming…" },
  { action: "rebuild", label: "Rebuild data", paused: false, pending: "Requesting rebuild…" },
  { action: "rebuild", label: "Rebuild data", paused: true, pending: "Requesting rebuild…" },
];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Lets the dialog finish closing and hand focus back. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(1_000));

describe("projection controls invariants", () => {
  // Fix: e8bc8140 (#812)
  it("keeps keyboard focus on the pressed button, names the running action and sends one request, however often the buttons are pressed meanwhile", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ACTIONS),
        fc.array(fc.nat(1), { maxLength: 4 }),
        fc.boolean(),
        fc.boolean(),
        async ({ action, label, paused, pending }, presses, accepted, rebuilding) => {
          const response = Promise.withResolvers<Response>();
          const fetch = vi.fn(() => response.promise);
          vi.stubGlobal("fetch", fetch);
          render(
            <OverlayProvider>
              <section aria-label="Controls">
                <ProjectionControls
                  factoryId="factory"
                  paused={paused}
                  // A rebuild cannot be requested while one runs.
                  rebuilding={rebuilding && action !== "rebuild"}
                  workspaceId="workspace"
                />
              </section>
            </OverlayProvider>,
          );
          try {
            const controls = within(screen.getByRole("region", { name: "Controls" }));
            const buttons = controls.getAllByRole<HTMLButtonElement>("button");
            const pressed = screen.getByRole<HTMLButtonElement>("button", { name: label });
            pressed.focus();
            fireEvent.click(pressed);
            const dialog = screen.getByRole("alertdialog");
            fireEvent.click(within(dialog).getByRole("button", { name: label }));
            await settle();

            const expectRunning = () => {
              expect(document.activeElement).toBe(pressed);
              expect(screen.queryByRole("alertdialog")).toBeNull();
              expect(screen.getByRole("button", { name: pending })).toBe(pressed);
              expect(controls.getByRole("status").textContent).toBe(pending);
              expect(fetch.mock.calls).toEqual([
                [expect.any(String), expect.objectContaining({ body: JSON.stringify({ action }) })],
              ]);
            };
            expectRunning();
            for (const index of presses) {
              fireEvent.click(buttons[index]!);
              await settle();
              expectRunning();
            }

            response.resolve(
              Response.json({ error: "Refused." }, { status: accepted ? 200 : 409 }),
            );
            await settle();
            expect(document.activeElement).toBe(pressed);
          } finally {
            cleanup();
          }
        },
      ),
      { numRuns: 25 },
    );
  });
});
