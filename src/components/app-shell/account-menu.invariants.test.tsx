// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { AccountMenu } from "@/components/app-shell/account-menu";
import { AppShell } from "@/components/app-shell/app-shell";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

setUpOverlayDom();

const email = fc.option(fc.emailAddress(), { nil: null });
const accountButtons = () => screen.getAllByRole("button", { name: /^Account/ });

/** Presses a key as a browser does: Enter on a button also clicks it, unless the page cancels that. */
function press(element: Element, key: string) {
  const allowed = fireEvent.keyDown(element, { key });
  if (allowed && key === "Enter" && element instanceof HTMLButtonElement) fireEvent.click(element);
  act(() => void vi.runAllTimers());
}

describe("account menu", () => {
  // Fix: c4110720 (#261)
  it("opens on its first action and lets Arrow, Home and End keys reach every action", () => {
    vi.useFakeTimers();
    const keys = fc.array(fc.constantFrom("ArrowDown", "ArrowUp", "Home", "End"), {
      maxLength: 8,
      minLength: 1,
    });
    try {
      fc.assert(
        fc.property(
          email,
          fc.constantFrom(true, true, true, false),
          keys,
          (address, phoneThemeItem, pressed) => {
            cleanup();
            render(
              <OverlayProvider>
                <AccountMenu email={address} phoneThemeItem={phoneThemeItem} />
              </OverlayProvider>,
            );
            const [button] = accountButtons();
            act(() => button!.focus());
            press(button!, "Enter");

            const menu = screen.getByRole("menu", { name: "Account" });
            const actions = [...menu.querySelectorAll("[role='menuitem']")];
            expect(actions).toHaveLength(phoneThemeItem ? 2 : 1);
            let at = 0;
            expect(actions.indexOf(document.activeElement!)).toBe(at);
            for (const key of pressed) {
              press(document.activeElement!, key);
              at = {
                ArrowDown: Math.min(at + 1, actions.length - 1),
                ArrowUp: Math.max(at - 1, 0),
                End: actions.length - 1,
                Home: 0,
              }[key];
              expect(actions.indexOf(document.activeElement!)).toBe(at);
            }
          },
        ),
        { includeErrorInReport: true, numRuns: 20 },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  // Fix: b4daf978 (#399)
  it("shows the viewer's photo in the app header, and their initial only while they have none", () => {
    const photo = fc.option(fc.webUrl({ withQueryParameters: true }), { nil: null });
    fc.assert(
      fc.property(
        email,
        fc.array(photo, { maxLength: 3, minLength: 1 }),
        fc.webUrl(),
        (address, photos, lastPhoto) => {
          cleanup();
          const shell = (url: string | null) => (
            <OverlayProvider>
              <AppShell
                factories={[]}
                onboarding={null}
                viewerAvatarUrl={url}
                viewerEmail={address}
                viewerId="viewer"
                workspace={{ id: "workspace", name: "Acme", slug: "acme" }}
                workspaceAvatarUrl={null}
              >
                {null}
              </AppShell>
            </OverlayProvider>
          );
          const view = render(shell(null));
          // Each value is what the header receives after the viewer saves their profile.
          for (const url of [...photos, lastPhoto]) {
            view.rerender(shell(url));
            for (const button of accountButtons()) {
              const shown = [...button.querySelectorAll("img")].map((image) =>
                image.getAttribute("src"),
              );
              expect(shown).toEqual(url === null ? [] : [url]);
              expect(button.textContent).toBe(
                url === null ? (address?.[0]?.toUpperCase() ?? "?") : "",
              );
            }
          }
        },
      ),
      { includeErrorInReport: true, numRuns: 10 },
    );
  });
});
