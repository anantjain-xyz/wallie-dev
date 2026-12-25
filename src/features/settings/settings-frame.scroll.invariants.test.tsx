// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadStylesheet, type Screen, type Stylesheet } from "@/app/stylesheet.fixtures";
import { AppShell } from "@/components/app-shell/app-shell";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { SettingsFrame } from "@/features/settings/settings-frame";
import { SETTINGS_SECTIONS } from "@/features/settings/settings-nav";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

setUpOverlayDom();
afterEach(cleanup);

async function openSettings() {
  vi.stubGlobal("fetch", async () => Response.json({}));
  render(
    <OverlayProvider>
      <AppShell
        onboarding={null}
        viewerAvatarUrl={null}
        viewerEmail={null}
        viewerId="user-1"
        workspace={{ id: "workspace-1", name: "Acme", slug: "acme" }}
        workspaceAvatarUrl={null}
      >
        <SettingsFrame canManage workspaceId="workspace-1" workspaceSlug="acme">
          {SETTINGS_SECTIONS.map(({ id, label }) => (
            <section id={id} key={id}>
              {label}
            </section>
          ))}
        </SettingsFrame>
      </AppShell>
    </OverlayProvider>,
  );
  await act(async () => void (await new Promise(setImmediate)));
  const classes = [...document.querySelectorAll("[class]")].flatMap((node) => [...node.classList]);
  return loadStylesheet(classes);
}

/** Whether a box can be scrolled, by a finger or by scrollIntoView; `clip` cannot be. */
function scrolls(sheet: Stylesheet, element: Element, screen: Screen, axes = ["x", "y"]) {
  return axes.some((axis) =>
    /auto|scroll|hidden/.test(
      sheet.value(element, ["overflow", `overflow-${axis}`], screen) ?? "visible",
    ),
  );
}
const nameOf = (element: Element) => `<${element.localName} class="${element.className}">`;

describe("scrolling in Settings", () => {
  // Fix: 5d75a988 (#238)
  it("moves only the document when a link reaches a section, on every screen: no box around a section scrolls or hides what overflows it", async () => {
    const sheet = await openSettings();
    fc.assert(
      fc.property(
        fc.constantFrom(...SETTINGS_SECTIONS),
        fc.record({
          coarsePointer: fc.boolean(),
          height: fc.integer({ min: 320, max: 1600 }),
          width: fc.integer({ min: 320, max: 2560 }),
        }),
        ({ id }, screen) => {
          const around: Element[] = [];
          let box = document.getElementById(id)!.parentElement!;
          for (; box !== document.body; box = box.parentElement!) around.push(box);
          expect(around.some((element) => element.matches("[data-app-shell]"))).toBe(true);
          expect(around.filter((element) => scrolls(sheet, element, screen)).map(nameOf)).toEqual(
            [],
          );
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: dfe28aa0 (#157)
  it("has no sideways scroller or sticky bar in its section list on screens narrower than 1024px, with the list open or closed", async () => {
    const sheet = await openSettings();
    const list = document.querySelector("nav[aria-label='Settings sections']")!;
    const toggle = list.querySelector("button[aria-expanded]");
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.integer({ min: 320, max: 1023 }),
        fc.integer({ min: 320, max: 1400 }),
        (press, width, height) => {
          if (press && toggle) fireEvent.click(toggle);
          const screen = { coarsePointer: true, height, width };
          const boxes = [list, ...list.querySelectorAll("*")];
          expect(list.querySelectorAll("a")).toHaveLength(SETTINGS_SECTIONS.length);
          expect(boxes.filter((box) => scrolls(sheet, box, screen, ["x"])).map(nameOf)).toEqual([]);
          const sticky = boxes.filter((box) => sheet.value(box, "position", screen) === "sticky");
          expect(sticky.map(nameOf)).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });
});
