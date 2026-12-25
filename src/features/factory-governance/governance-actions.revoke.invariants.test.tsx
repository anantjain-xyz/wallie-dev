// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OverlayProvider } from "@/components/ui/overlay-provider";

import { RevokeGrant } from "./governance-actions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const scope = {
  factoryId: "60900000-0000-4000-8000-000000000001",
  workspaceId: "60900000-0000-4000-8000-000000000002",
  workspaceSlug: "example",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RevokeGrant", () => {
  // Fix: 96a1e40e (#830)
  it("sends no further revoke request once one is refused with 409, however often it is confirmed or reopened", async () => {
    /** `null` is a lost response. Any of these may be tried again; a 409 may not. */
    const refusals = fc.array(fc.constantFrom(400, 403, 429, 502, null), { maxLength: 3 });
    const attempts = fc.array(fc.record({ reopen: fc.boolean(), reason: fc.boolean() }), {
      minLength: 1,
      maxLength: 4,
    });
    await fc.assert(
      fc.asyncProperty(refusals, attempts, async (before, after) => {
        const answers = [...before, 409];
        let sent = 0;
        vi.stubGlobal("fetch", async () => {
          const status = answers[Math.min(sent++, answers.length - 1)];
          if (status === null) throw new TypeError("Failed to fetch");
          return Response.json({ error: "Refused." }, { status });
        });
        render(
          <OverlayProvider>
            <RevokeGrant
              dependencies={[]}
              dependencyLookup="checked"
              grantId="60900000-0000-4000-8000-000000000003"
              pinned={false}
              scope={scope}
              target="Release runner"
              version={3}
            />
          </OverlayProvider>,
        );
        const click = (name: string | RegExp, within_ = within(document.body)) =>
          act(async () => void fireEvent.click(within_.getByRole("button", { name })));
        const dialog = () => within(screen.getByRole("alertdialog"));
        try {
          await click(/^Revoke grant v3/);
          for (const [index] of answers.entries()) {
            await click("Revoke grant", dialog());
            expect(sent).toBe(index + 1);
          }
          for (const { reason, reopen } of after) {
            if (reopen) {
              await click("Keep grant", dialog());
              await click(/^Revoke grant v3/);
            }
            if (reason)
              fireEvent.change(dialog().getByRole("textbox"), { target: { value: "Again" } });
            await click("Revoke grant", dialog());
          }
          expect(sent).toBe(answers.length);
        } finally {
          cleanup();
        }
      }),
      { numRuns: 15 },
    );
  });
});
