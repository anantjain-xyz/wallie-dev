// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { WorkspaceAvatarSection } from "@/features/settings/workspace-avatar-section";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

setUpOverlayDom();
afterEach(() => vi.unstubAllGlobals());

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Workspace name" });
const press = (key: string) => () => fireEvent.keyDown(field(), { key });
const click = (name: string) => () => {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
};

/** Each way out of the editor, and whether the draft must equal the saved name for it. */
const exits = {
  "Escape key": { leave: press("Escape"), submits: false },
  "Discard button": { leave: click("Discard name change"), submits: false },
  "Enter key": { leave: press("Enter"), submits: true },
  "Save button": { leave: click("Save workspace name"), submits: true },
};
const name = fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,18}[a-z]$/);

describe("workspace name editor", () => {
  // Fix: 40366398 (#372)
  it("puts focus on the Edit button after every way back to the read view: cancelled, unchanged, saved, or saved after a refusal", async () => {
    for (const [label, { leave, submits }] of Object.entries(exits)) {
      await fc.assert(
        fc.asyncProperty(
          name,
          fc.array(fc.record({ draft: name, keep: fc.boolean(), refused: fc.boolean() }), {
            maxLength: 3,
            minLength: 1,
          }),
          async (initial, edits) => {
            let refuse = false;
            vi.stubGlobal("fetch", async (_url: string, init: RequestInit) =>
              refuse
                ? Response.json({ error: "Try again." }, { status: 500 })
                : Response.json({
                    id: "workspace-1",
                    name: (JSON.parse(String(init.body)) as { name: string }).name,
                    updatedAt: "2026-07-17T12:00:00.000Z",
                  }),
            );
            cleanup();
            render(
              <OverlayProvider>
                <WorkspaceAvatarSection
                  canManage
                  setFlashMessage={vi.fn()}
                  workspace={{
                    avatarPath: null,
                    avatarUrl: null,
                    id: "workspace-1",
                    name: initial,
                    slug: "acme",
                  }}
                />
              </OverlayProvider>,
            );
            const edit = () => screen.queryByRole("button", { name: "Edit workspace name" });
            let saved = initial;
            for (const { draft, keep, refused } of edits) {
              act(() => {
                edit()!.focus();
                edit()!.click();
              });
              expect(document.activeElement).toBe(field());
              const next = keep ? saved : draft;
              fireEvent.change(field(), { target: { value: next } });
              if (submits && refused && next !== saved) {
                refuse = true;
                await act(async () => leave());
                expect(edit()).toBeNull();
                refuse = false;
              }
              await act(async () => leave());
              if (submits) saved = next;

              expect(edit(), label).not.toBeNull();
              expect(document.activeElement, label).toBe(edit());
            }
          },
        ),
        { numRuns: 8 },
      );
    }
  });
});
