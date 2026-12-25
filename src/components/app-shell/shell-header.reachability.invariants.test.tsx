// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import { loadStylesheet, type Screen, type Stylesheet } from "@/app/stylesheet.fixtures";
import { ShellHeader } from "@/components/app-shell/shell-header";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";

const page = vi.hoisted(() => ({ pathname: "/w/acme" }));
vi.mock("next/navigation", () => ({
  usePathname: () => page.pathname,
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

setUpOverlayDom();

const settle = () => act(async () => void (await vi.dynamicImportSettled()));

async function openPage(pathname: string, manager: boolean) {
  localStorage.clear();
  page.pathname = pathname;
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
  render(
    <OverlayProvider>
      <ShellHeader
        canManageFactoryDefinition={manager}
        factories={[
          { canManage: manager, id: "f-1", isDefault: true, name: "One", status: "active" },
        ]}
        onboarding={null}
        viewerAvatarUrl={null}
        viewerEmail={null}
        viewerId="user-1"
        workspace={{ id: "workspace-1", name: "Acme", slug: "acme" }}
        workspaceAvatarUrl={null}
      />
    </OverlayProvider>,
  );
  await settle();
}

const classNames = new Set<string>();
let stylesheet: Stylesheet | undefined;
/** The app's stylesheet with every utility the document names right now. */
async function styles() {
  const known = classNames.size;
  for (const element of document.querySelectorAll("[class]"))
    for (const name of element.classList) classNames.add(name);
  if (!stylesheet || classNames.size > known) stylesheet = await loadStylesheet(classNames);
  return stylesheet;
}

function ancestry(element: Element) {
  const chain: Element[] = [];
  for (let at: Element | null = element; at && at !== document.body; at = at.parentElement)
    chain.push(at);
  return chain;
}
const isDisplayed = (css: Stylesheet, element: Element, screen: Screen) =>
  ancestry(element).every((at) => css.value(at, "display", screen) !== "none");

/** Whether the link sits in one unwrapped row of links that is cut off at the row's own edge. */
function isInClippedRow(css: Stylesheet, link: Element, screen: Screen) {
  return ancestry(link).some((at) => {
    if (at.querySelectorAll("a").length < 2) return false;
    const display = css.value(at, "display", screen);
    const row =
      (display === "flex" || display === "inline-flex") &&
      !(css.value(at, "flex-direction", screen) ?? "row").startsWith("column") &&
      (css.value(at, "flex-wrap", screen) ?? "nowrap") === "nowrap";
    const overflow = css.value(at, ["overflow", "overflow-x"], screen) ?? "visible";
    return row && overflow !== "visible";
  });
}

const base = "/w/acme";
const destinations = [
  "wallie",
  "inbox",
  "sessions",
  "analytics",
  "factory",
  "workspace",
  "settings",
];
const paths = [
  "",
  ...destinations.map((name) => `/${name}`),
  "/sessions/7",
  "/failure-groups/cohort-1",
  "/runs",
  "/agents",
  "/definition",
  "/workspace/members",
  "/settings/profile",
  "/elsewhere",
].map((path) => base + path);
/** Both sides of every breakpoint of the design, and any width between. */
const width = fc.oneof(
  fc.constantFrom(320, 639, 640, 767, 768, 1023, 1024, 1279, 1280, 1535, 1536),
  fc.integer({ max: 2560, min: 280 }),
);
const pathOf = (link: Element) => link.getAttribute("href")!.split("?")[0]!;
const navLinks = (root: ParentNode | null | undefined) => [
  ...(root?.querySelectorAll('a[href^="/w/"]') ?? []),
];

describe("application shell on every screen width", () => {
  // Fix: 940aef5d (#619)
  it("links every workspace destination and every page of the current one from a visible list that is not a clipped row, in the rail or in the drawer a visible button opens", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...paths),
        fc.boolean(),
        fc.uniqueArray(width, { maxLength: 4, minLength: 2 }),
        async (pathname, manager, widths) => {
          await openPage(pathname, manager);
          const rail = document.querySelector("[data-shell-rail]");
          const header = document.querySelector("[data-shell-header]")!;
          const trigger = header.querySelector("[aria-label^='Workspace navigation']");
          const railLinks = navLinks(rail);
          let css = await styles();
          const triggerShown = widths.map(
            (at) => trigger?.tagName === "BUTTON" && isDisplayed(css, trigger, { width: at }),
          );
          const shown = widths.map((at) =>
            [...railLinks, ...navLinks(header)].filter((link) =>
              isDisplayed(css, link, { width: at }),
            ),
          );
          let drawerLinks: Element[] = [];
          if (trigger?.tagName === "BUTTON") {
            fireEvent.click(trigger);
            await settle();
            drawerLinks = navLinks(document.querySelector("[role='dialog']"));
            css = await styles();
          }
          // The current destination's row leads to the page you are on: here, the Board.
          const wanted = new Set([
            ...[...railLinks, ...drawerLinks].map(pathOf),
            ...destinations
              .filter((name) => name !== "sessions" || pathname !== base)
              .map((name) => `${base}/${name}`),
          ]);
          for (const [index, at] of widths.entries()) {
            const screen = { width: at };
            const reachable = [
              ...shown[index]!,
              ...(triggerShown[index]
                ? drawerLinks.filter((link) => isDisplayed(css, link, screen))
                : []),
            ].filter((link) => !isInClippedRow(css, link, screen));
            const found = new Set(reachable.map(pathOf));
            expect(
              [...wanted].filter((path) => !found.has(path)),
              `unreachable at ${at}px on ${pathname}`,
            ).toEqual([]);
          }
          // Radix hands focus back on a timer after an open drawer unmounts.
          cleanup();
          await act(async () => void (await new Promise((done) => setTimeout(done))));
        },
      ),
      { numRuns: 15 },
    );
  });

  // Fix: 940aef5d (#619)
  it("reserves exactly the header's height above scrolled content whenever the header is resized, and never fixes that height", async () => {
    const height = fc.integer({ max: 4000, min: 1 }).map((quarters) => quarters / 4);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...paths),
        fc.array(height, { maxLength: 6, minLength: 1 }),
        width,
        async (pathname, heights, at) => {
          let headerHeight = heights[0]!;
          const observers = new Map<Element, () => void>();
          vi.stubGlobal(
            "ResizeObserver",
            class {
              constructor(private readonly notify: () => void) {}
              disconnect() {}
              observe(target: Element) {
                observers.set(target, this.notify);
              }
              unobserve() {}
            },
          );
          const measured = vi
            .spyOn(HTMLElement.prototype, "getBoundingClientRect")
            .mockImplementation(function (this: HTMLElement) {
              return new DOMRect(
                0,
                0,
                0,
                this.hasAttribute("data-shell-header") ? headerHeight : 0,
              );
            });
          await openPage(pathname, true);
          const header = document.querySelector("[data-shell-header]")!;
          for (headerHeight of heights) {
            observers.get(header)?.();
            expect(document.documentElement.style.getPropertyValue("--shell-scroll-padding")).toBe(
              `${headerHeight}px`,
            );
          }
          const css = await styles();
          for (const box of ancestry(header.querySelector(".ui-shell-actions")!))
            expect(css.value(box, ["height", "max-height"], { width: at })).toBeNull();
          measured.mockRestore();
          cleanup();
        },
      ),
      { numRuns: 20 },
    );
  });
});
