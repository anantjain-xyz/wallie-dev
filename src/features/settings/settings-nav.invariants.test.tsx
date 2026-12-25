// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createClassStyler } from "@/components/ui/compiled-classes.fixtures";
import { SettingsLoadingSkeleton } from "@/features/settings/loading-skeleton";
import { SettingsFrame } from "@/features/settings/settings-frame";
import { SETTINGS_SECTIONS, SettingsNav } from "@/features/settings/settings-nav";
import { OmitSettingsOutline } from "@/features/settings/settings-outline";

const router = { push: vi.fn(), replace: vi.fn() };
const search = new URLSearchParams();
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/settings",
  useRouter: () => router,
  useSearchParams: () => search,
}));

type Entry = { boundingClientRect: { top: number }; isIntersecting: boolean; target: Element };
let report: (entries: Entry[]) => void = () => {};

beforeAll(() => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: Entry[]) => void) {
        report = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

const IDS = SETTINGS_SECTIONS.map(({ id }) => id);

function visit(hash: string) {
  window.history.replaceState(null, "", `/w/acme/settings${hash}`);
}

function Frame({ children, manage = true }: { children?: React.ReactNode; manage?: boolean }) {
  return (
    <SettingsFrame
      canManage={manage}
      isOwner={manage}
      workspaceId="workspace-1"
      workspaceSlug="acme"
    >
      {children}
    </SettingsFrame>
  );
}

const links = (container: HTMLElement) =>
  [...container.querySelectorAll("nav a")].map((link) => link.getAttribute("href")!.slice(1));

describe("Settings outline", () => {
  // Fix: 0a9f0327 (#1215)
  it("lists every registered section at every point of loading, except those that opted out, as does the skeleton", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.shuffledSubarray(IDS, { maxLength: IDS.length, minLength: 1 }),
        fc.array(fc.boolean(), { maxLength: IDS.length, minLength: IDS.length }),
        fc.boolean(),
        async (arrivals, fails, manage) => {
          visit("");
          cleanup();
          const { container, rerender } = render(
            <Frame manage={manage}>
              <SettingsLoadingSkeleton />
            </Frame>,
          );
          expect(links(container)).toEqual(IDS);
          expect(
            [...container.querySelectorAll("[data-settings-placeholder]")].map((node) =>
              node.getAttribute("data-settings-placeholder"),
            ),
          ).toEqual(IDS);

          for (let count = 0; count <= arrivals.length; count += 1) {
            const arrived = arrivals.slice(0, count);
            const omitted = arrived.filter((_, index) => fails[index]);
            await act(async () =>
              rerender(
                <Frame manage={manage}>
                  {arrived.map((id) =>
                    omitted.includes(id) ? (
                      <OmitSettingsOutline ids={[id]} key={id} />
                    ) : (
                      <section id={id} key={id} />
                    ),
                  )}
                </Frame>,
              ),
            );
            expect(links(container)).toEqual(IDS.filter((id) => !omitted.includes(id)));
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  const section = fc.nat({ max: IDS.length - 1 });
  const step = fc.oneof(
    {
      arbitrary: fc.record({
        changes: fc.uniqueArray(fc.tuple(section, fc.boolean()), {
          maxLength: 3,
          minLength: 1,
          selector: ([index]) => index,
        }),
        kind: fc.constant("cross" as const),
      }),
      weight: 5,
    },
    { arbitrary: fc.record({ index: section, kind: fc.constant("jump" as const) }), weight: 1 },
    {
      arbitrary: fc.record({
        event: fc.constantFrom("wheel", "touchmove", "pointerdown", "PageDown", "ArrowUp"),
        kind: fc.constant("scroll" as const),
      }),
      weight: 2,
    },
    { arbitrary: fc.constant({ kind: "type" as const }), weight: 1 },
  );

  // Fix: 0a9f0327 (#1215)
  it("highlights the first section in the reading band, or the last highlight when none is, until a jump pins its target up to the reader's next scroll", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(section, { nil: null }),
        fc.array(step, { maxLength: 14, minLength: 6 }),
        async (linked, steps) => {
          visit(linked === null ? "" : `#${IDS[linked]}`);
          cleanup();
          const { container } = render(
            <>
              <SettingsNav canManage workspaceSlug="acme" />
              <div id="settings-sections">
                {IDS.map((id) => (
                  <section id={id} key={id}>
                    <input />
                  </section>
                ))}
              </div>
            </>,
          );
          // The model: what is in the band, the pinned jump target, and the highlight.
          const band = new Set<number>();
          let pinned = linked !== null;
          let highlight = linked;
          const follow = () => {
            if (!pinned && band.size) highlight = Math.min(...band);
          };

          for (const action of steps) {
            await act(async () => {
              if (action.kind === "cross") {
                const crossed = action.changes.filter(
                  ([index, enters]) => band.has(index) !== enters,
                );
                if (!crossed.length) return;
                for (const [index, enters] of crossed) {
                  if (enters) band.add(index);
                  else band.delete(index);
                }
                report(
                  crossed.map(([index, isIntersecting]) => ({
                    boundingClientRect: { top: index },
                    isIntersecting,
                    target: document.getElementById(IDS[index])!,
                  })),
                );
              } else if (action.kind === "jump") {
                pinned = true;
                highlight = action.index;
                visit(`#${IDS[action.index]}`);
                window.dispatchEvent(new HashChangeEvent("hashchange"));
              } else if (action.kind === "scroll") {
                pinned = false;
                window.dispatchEvent(
                  /^[A-Z]/.test(action.event)
                    ? new KeyboardEvent("keydown", { key: action.event })
                    : new Event(action.event),
                );
              } else {
                container
                  .querySelector("input")!
                  .dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: " " }));
              }
              follow();
            });
            const current = [...container.querySelectorAll('nav a[aria-current="location"]')];
            expect(current.map((link) => link.getAttribute("href"))).toEqual(
              highlight === null ? [] : [`#${IDS[highlight]}`],
            );
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: f6c14ea8 (#344)
  it("focuses and scrolls to the section a hash names as soon as it is on the page, whatever loads before it", async () => {
    const frame = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((callback) => (callback(0), 0));
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.shuffledSubarray(IDS, { maxLength: IDS.length, minLength: 1 }),
          async (arrivals) => {
            const linked = arrivals.at(-1)!;
            const scrolled: string[] = [];
            HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
              scrolled.push(this.id);
            };
            visit(`#${linked}`);
            cleanup();
            const { container } = render(<Frame />);
            const sections = container.querySelector("#settings-sections")!;
            for (const id of arrivals) {
              expect(document.activeElement).toBe(document.body);
              const section = document.createElement("section");
              section.id = id;
              section.innerHTML = '<h2 data-settings-heading tabindex="-1">Title</h2>';
              await act(async () => sections.append(section));
            }
            expect(document.activeElement).toBe(sections.querySelector(`#${linked} h2`));
            expect(scrolled).toEqual([linked]);
          },
        ),
        { numRuns: 25 },
      );
    } finally {
      frame.mockRestore();
    }
  });

  // Fix: ad90aeed (#289)
  it("never stretches a sticky child of a Settings frame grid to its row's height, at any screen width", async () => {
    const styleOf = await createClassStyler();
    visit("");
    let checked = 0;
    fc.assert(
      fc.property(fc.boolean(), fc.integer({ max: 160, min: 20 }), (manage, widthRem) => {
        const screen = { coarsePointer: false, widthRem };
        const classesOf = (element: Element | null) =>
          styleOf(element?.getAttribute("class") ?? "", screen);
        cleanup();
        const { container } = render(<Frame manage={manage} />);
        for (const element of container.querySelectorAll("[class]")) {
          const styles = classesOf(element);
          const parent = classesOf(element.parentElement);
          if (styles.position !== "sticky" || parent.display !== "grid") continue;
          checked += 1;
          expect([undefined, "auto", "normal", "stretch"]).not.toContain(
            styles["align-self"] ?? parent["align-items"],
          );
        }
      }),
      {
        examples: [
          [true, 64],
          [false, 120],
        ],
        numRuns: 30,
      },
    );
    // The outline rail is sticky from 64rem up, so the check above cannot pass by finding nothing.
    expect(checked).toBeGreaterThan(1);
  });
});
