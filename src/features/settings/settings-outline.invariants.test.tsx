// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { SETTINGS_SECTIONS } from "@/features/settings/settings-nav";
import { SettingsServerShell } from "@/features/settings/settings-server-shell";
import { SettingsSectionError } from "@/features/settings/settings-shared-sections";

vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), refresh: vi.fn(), replace: vi.fn() };
  const search = new URLSearchParams();
  return {
    usePathname: () => "/w/acme/settings",
    useRouter: () => router,
    useSearchParams: () => search,
  };
});

/** Shown, not offered to this viewer, or replaced by a load error. */
type Shown = "shown" | "absent" | "failed";
type Page = Record<
  "profile" | "providerAccess" | "archivedBots" | "slack" | "connections" | "leave",
  Shown
>;

const profile = Promise.resolve({ avatarUrl: null, fullName: "Alex" });
const section = (state: Shown, id: string) =>
  state === "absent" ? undefined : state === "failed" ? (
    <SettingsSectionError label={id} omitAnchors={[id]} />
  ) : (
    <section id={id}>
      <h2>{id}</h2>
    </section>
  );

const settings = (page: Page) => (
  <SettingsServerShell
    archivedBots={section(page.archivedBots, "archived-bots")}
    canManage={false}
    leaveWorkspace={section(page.leave, "leave-workspace")}
    personalConnections={section(page.connections, "connected-clients")}
    personalProviderAccess={section(page.providerAccess, "provider-access")}
    personalSlack={section(page.slack, "slack-account")}
    workspaceId="workspace-1"
    workspaceProfile={page.profile === "absent" ? undefined : profile}
    workspaceSlug="acme"
  />
);

const state = fc.constantFrom<Shown>("shown", "absent", "failed");
const page: fc.Arbitrary<Page> = fc.record({
  // The profile section stays on the page when its data fails to load.
  profile: fc.constantFrom<Shown>("shown", "absent"),
  providerAccess: state,
  archivedBots: state,
  slack: state,
  connections: state,
  leave: state,
});

describe("Settings outline", () => {
  // Fix: 82ae8dd9 (#902)
  it("links to exactly the sections on the page, in page order, also after the sections change", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(page, { minLength: 1, maxLength: 3 }), async (pages) => {
        try {
          const view = render(settings(pages[0]!));
          for (const next of pages) {
            await act(async () => view.rerender(settings(next)));
            const present = [
              ...document.querySelectorAll<HTMLElement>("#settings-sections section[id]"),
            ].map((element) => element.id);
            const nav = screen.queryByRole("navigation", { name: "Settings sections" });
            const linked = nav
              ? within(nav)
                  .queryAllByRole("link", { hidden: true })
                  .map((link) => link.getAttribute("href")?.slice(1))
              : [];
            expect(linked).toEqual(present);
            expect(SETTINGS_SECTIONS.map(({ id }) => id)).toEqual(expect.arrayContaining(present));
          }
        } finally {
          cleanup();
        }
      }),
      { numRuns: 30 },
    );
  });
});
