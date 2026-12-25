// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { WorkspaceProfileSection } from "@/features/settings/workspace-profile-section";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

setUpOverlayDom();

describe("profile settings", () => {
  // Fix: b4daf978 (#399)
  it("reloads the page around it, so the header shows the change, after each profile that was saved and only then", async () => {
    const save = fc.record({
      photo: fc.constantFrom("keep" as const, "remove" as const),
      status: fc.constantFrom(200, 200, 400, 401, 500),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.webUrl(),
        fc.array(save, { maxLength: 3, minLength: 1 }),
        async (photoUrl, saves) => {
          cleanup();
          refresh.mockClear();
          let avatarUrl: string | null = photoUrl;
          render(
            <OverlayProvider>
              <WorkspaceProfileSection initialProfile={{ avatarUrl, fullName: "Riley Park" }} />
            </OverlayProvider>,
          );
          let saved = 0;
          for (const { photo, status } of saves) {
            vi.stubGlobal("fetch", async () =>
              Response.json({ profile: { avatarUrl, fullName: "Riley Park" } }, { status }),
            );
            fireEvent.click(screen.getByRole("button", { name: "Edit profile" }));
            const remove = screen.queryByRole("button", { name: "Remove photo" });
            if (photo === "remove" && remove) {
              fireEvent.click(remove);
              if (status === 200) avatarUrl = null;
            }
            await act(async () =>
              fireEvent.click(screen.getByRole("button", { name: "Save profile" })),
            );
            if (status === 200) saved += 1;
            else fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
            expect(refresh).toHaveBeenCalledTimes(saved);
          }
        },
      ),
      { includeErrorInReport: true, numRuns: 12 },
    );
  });
});
