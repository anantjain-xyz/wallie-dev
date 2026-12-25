// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";
import { DangerZoneSection } from "@/features/settings/danger-zone-section";

beforeEach(() => void vi.stubGlobal("PointerEvent", MouseEvent));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

const outcomes = {
  accepted: () =>
    Response.json(
      { deleted: false, message: "Workspace deletion is in progress." },
      { status: 202 },
    ),
  finished: () => Response.json({ deleted: true, redirectTo: "#deleted" }),
  refused: () => Response.json({ error: "Not allowed." }, { status: 403 }),
  failed: () => Response.json({ error: "Failed." }, { status: 500 }),
  lost: () => Promise.reject(new TypeError("Failed to fetch")),
};
type Outcome = keyof typeof outcomes;
const outcome = fc.oneof(
  { weight: 2, arbitrary: fc.constant<Outcome>("accepted") },
  { weight: 3, arbitrary: fc.constantFrom(...(Object.keys(outcomes) as Outcome[])) },
);
const workspaceName = fc.constantFrom("Northwind", "Acme & Sons", "工作区");

const shownError = () =>
  screen
    .queryAllByRole("alert")
    .map((alert) => alert.textContent)
    .join("");

function openSection(name: string, deletionRequested = false) {
  // A failed run leaves its page behind, which would mislead the next one.
  cleanup();
  window.location.hash = "";
  const bodies: unknown[] = [];
  let answer: Outcome = "accepted";
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return outcomes[answer]();
  });
  render(
    <OverlayProvider>
      <DangerZoneSection
        canDelete
        deletionRequested={deletionRequested}
        workspaceId="workspace"
        workspaceName={name}
        workspaceSlug="northwind"
      />
    </OverlayProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: deletionRequested ? "View deletion progress" : "Delete workspace",
    }),
  );
  return {
    bodies,
    /** Clicks the dialog's action several times before React can render between clicks. */
    async submit(next: Outcome, action: string, clicks: number) {
      answer = next;
      if (action === "Delete workspace") {
        fireEvent.change(screen.getByRole("textbox"), { target: { value: name } });
      }
      const button = screen.getByRole("button", { name: action });
      await act(async () => {
        for (let click = 0; click < clicks; click += 1) button.click();
      });
    },
  };
}

describe("workspace deletion", () => {
  // Fix: e34b082c (#837)
  it("shows an accepted deletion as in progress, never as an error or as a new deletion, through every retry outcome", async () => {
    await fc.assert(
      fc.asyncProperty(
        workspaceName,
        // Whether the page loaded after the deletion had been accepted.
        fc.boolean(),
        fc.array(fc.record({ outcome, reopen: fc.boolean() }), { minLength: 1, maxLength: 4 }),
        async (name, deletionRequested, attempts) => {
          const section = openSection(name, deletionRequested);
          let accepted = deletionRequested;
          for (const attempt of attempts) {
            await section.submit(
              attempt.outcome,
              accepted ? "Retry cleanup" : "Delete workspace",
              1,
            );
            const succeeded = ["accepted", "finished"].includes(attempt.outcome);
            expect(shownError() === "").toBe(succeeded);
            if (attempt.outcome === "finished") {
              expect(window.location.hash).toBe("#deleted");
              break;
            }
            accepted ||= attempt.outcome === "accepted";
            if (accepted) {
              expect(screen.getByText(/Deletion started\./)).toBeVisible();
              expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
            }
            if (attempt.reopen) {
              fireEvent.click(
                screen.getByRole("button", { name: accepted ? "Close" : "Keep workspace" }),
              );
              expect(screen.queryByText("Delete workspace") === null).toBe(accepted);
              fireEvent.click(
                screen.getByRole("button", {
                  name: accepted ? "View deletion progress" : "Delete workspace",
                }),
              );
            }
          }
          expect(section.bodies).toEqual(section.bodies.map(() => ({ confirmation: name })));
          cleanup();
        },
      ),
      {
        examples: [
          ["Northwind", false, [{ outcome: "accepted", reopen: true }]],
          ["Northwind", true, [{ outcome: "failed", reopen: true }]],
        ],
        numRuns: 10,
      },
    );
  });

  // Fix: e34b082c (#837)
  it("sends one delete request however often the action is clicked before the screen updates", async () => {
    await fc.assert(
      fc.asyncProperty(
        workspaceName,
        fc.integer({ min: 2, max: 5 }),
        outcome,
        async (name, clicks, first) => {
          const section = openSection(name);
          await section.submit(first, "Delete workspace", clicks);
          expect(section.bodies).toEqual([{ confirmation: name }]);
          cleanup();
        },
      ),
      { numRuns: 12 },
    );
  });
});
