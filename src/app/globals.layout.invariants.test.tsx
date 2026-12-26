// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import fc from "fast-check";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Verdict } from "@/components/insights/verdict";
import { MarkdownContent } from "@/components/shared/markdown-content";
import { renderMarkdown } from "@/components/shared/markdown-content.server";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { OverlayProvider } from "@/components/ui/overlay-provider";
import { Status } from "@/components/ui/status";
import { ToastProvider, useToast, type ToastInput } from "@/components/ui/toast";
import {
  credentialChip,
  credentialLink,
  StatusWithLink,
} from "@/features/factories/effective-credentials-status";
import { SessionDetailsSheet } from "@/features/sessions/detail/session-details-sheet";
import { SessionLedgerRow } from "@/features/sessions/list/session-ledger-row";
import { SessionSidebarView } from "@/features/sessions/sidebar/session-sidebar-list";
import type { SessionListItem } from "@/features/sessions/types";
import { TranscriptRow } from "@/features/wallie/run-transcript-row";
import { AGENT_PROVIDERS } from "@/lib/agent-config/contracts";

import {
  jsxSites,
  loadStylesheet,
  splitTopLevel,
  toPixels,
  type JsxSite,
  type Screen,
  type Stylesheet,
} from "./stylesheet.fixtures";

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/acme/sessions",
  useRouter: () => ({ prefetch() {}, push() {}, refresh() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

let sites: JsxSite[];
let styles: Stylesheet;

beforeAll(async () => {
  sites = jsxSites();
  styles = await loadStylesheet(
    new Set(sites.flatMap((site) => site.classVariants.join(" ").split(/\s+/))),
  );
}, 60_000);

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  // Wide enough for a drawer to dock; no other query applies.
  vi.stubGlobal("matchMedia", (media: string) => ({
    addEventListener() {},
    matches: media === "(min-width: 48rem)",
    media,
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const px = fc.integer({ max: 60, min: 0 });
/** Phones held either way, notched or not, tablets and desktops. */
const screens: fc.Arbitrary<Required<Pick<Screen, "safeArea" | "width">>> = fc.record({
  safeArea: fc.record({ bottom: px, left: px, right: px, top: px }),
  width: fc.oneof(
    fc.integer({ max: 480, min: 280 }),
    fc.integer({ max: 960, min: 568 }),
    fc.integer({ max: 2000, min: 900 }),
  ),
});

function mount(className: string, tag = "div"): HTMLElement {
  const element = document.createElement(tag);
  element.className = className;
  document.body.append(element);
  return element;
}

function pixels(element: Element, props: string | string[], screen: Screen): number {
  const value = styles.value(element, props, screen);
  if (value === null) throw new Error(`No ${props} on ${element.className}`);
  return toPixels(value, screen);
}

/** Left and right padding, whichever of the longhands and shorthands wins. */
function inlinePadding(element: Element, screen: Screen): { left: number; right: number } {
  const side = (name: "left" | "right") => {
    const logical = name === "left" ? "padding-inline-start" : "padding-inline-end";
    const found = styles.winner(
      element,
      [`padding-${name}`, logical, "padding-inline", "padding"],
      screen,
    );
    if (!found) return 0;
    const parts = splitTopLevel(styles.substitute(found.value, element, screen), /\s/);
    const right = parts[1] ?? parts[0]!;
    const value = {
      padding: name === "right" ? right : (parts[3] ?? right),
      "padding-inline": name === "right" ? right : parts[0]!,
    }[found.prop];
    return toPixels(value ?? parts[0]!, screen);
  };
  return { left: side("left"), right: side("right") };
}

/** The JSX element at `offset` places after the one with `attribute`; its first descendants follow it. */
function siteAfter(attribute: string, offset: number): string {
  const index = sites.findIndex((site) => site.attributes.includes(attribute));
  if (index < 0) throw new Error(`Nothing renders ${attribute}`);
  return sites[index + offset]!.classVariants[0]!;
}

/** The class list in `file` that contains `classes`. */
function listIn(file: string, classes: string): string {
  const lists = sites.filter((site) => site.file === file).flatMap((site) => site.classVariants);
  const list = lists.find((candidate) => candidate.includes(classes));
  if (!list) throw new Error(`Nothing in ${file} has the classes ${classes}`);
  return list;
}

/** Where the navigation drawer starts, which is past the left safe area, and how wide it is. */
function navigationDrawer(screen: Screen): { padding: number; start: number; width: number } {
  const drawer = mount("ui-nav-sheet-content");
  return {
    padding: inlinePadding(drawer, screen).left,
    start: pixels(drawer, ["left", "inset-inline-start"], screen),
    width: pixels(drawer, "width", screen),
  };
}

/** The surfaces that touch a side of the screen, and the span its content can use. */
const EDGE_SURFACES: Record<string, (screen: Screen) => { left: number; right: number }> = {
  "centred dialog": (screen) => {
    const dialog = mount("ui-dialog-content");
    expect(styles.value(dialog, "left", screen)).toBe("50%");
    expect(styles.value(dialog, "transform", screen)).toBe("translateX(-50%)");
    const width = pixels(dialog, "width", screen);
    return { left: (screen.width - width) / 2, right: (screen.width - width) / 2 };
  },
  "dialog docked as a phone sheet": (screen) =>
    inlinePadding(mount("ui-dialog-content ui-dialog-sheet"), {
      ...screen,
      width: Math.min(screen.width, 639),
    }),
  "navigation drawer": (screen) => {
    const { padding, start, width } = navigationDrawer(screen);
    return { left: start + padding, right: screen.width - start - width };
  },
  "docked drawer": (screen) => ({
    left: Infinity,
    right: inlinePadding(mount("ui-drawer-content"), screen).right,
  }),
  "review decision bar": (screen) => inlinePadding(mount(siteAfter("data-drawer-open", 0)), screen),
  "setup flow": (screen) =>
    inlinePadding(
      mount(listIn("features/onboarding/onboarding-page-client.tsx", "max-w-[944px]")),
      screen,
    ),
  "workspace setup header": (screen) =>
    inlinePadding(mount(listIn("app/onboarding/workspace/page.tsx", "flex h-14")), screen),
  "shell header": (screen) => inlinePadding(mount(siteAfter("data-shell-header", 1)), screen),
  "shell rail": (screen) => ({
    ...inlinePadding(mount(siteAfter("data-shell-rail", 1)), screen),
    right: Infinity,
  }),
  toasts: (screen) => {
    const viewport = mount("ui-toast-viewport");
    const right = pixels(viewport, "right", screen);
    return { left: screen.width - right - pixels(viewport, "width", screen), right };
  },
};

describe("globals.css layout invariants", () => {
  // Fix: 23ac211f (#285)
  it.each(Object.keys(EDGE_SURFACES))(
    "keeps the content of the %s clear of the left and right safe areas on every screen",
    (name) => {
      fc.assert(
        fc.property(screens, (screen) => {
          document.body.replaceChildren();
          const gap = EDGE_SURFACES[name]!(screen);
          expect(gap.left).toBeGreaterThanOrEqual(screen.safeArea.left);
          // The navigation drawer ends before the right edge on every phone; see its own test.
          if (name !== "navigation drawer")
            expect(gap.right).toBeGreaterThanOrEqual(screen.safeArea.right);
        }),
        { includeErrorInReport: true, numRuns: 150 },
      );
    },
  );

  // Fix: 23ac211f (#285)
  it.each(["ui-select-content", "ui-tooltip-content"])(
    "never lets .%s grow wider than the space between the left and right safe areas",
    (name) => {
      const popup = mount(name);
      const insets = [0, 16, 24, 47, 60];
      for (let width = 280; width <= 960; width += 20) {
        // Radix measures the viewport, which includes the unsafe strips.
        popup.style.setProperty("--radix-select-content-available-width", `${width}px`);
        for (const left of insets)
          for (const right of insets) {
            const screen = { safeArea: { bottom: 0, left, right, top: 0 }, width };
            expect(
              pixels(popup, "max-width", screen),
              `${width}px wide with ${left}px and ${right}px insets`,
            ).toBeLessThanOrEqual(width - left - right);
          }
      }
    },
  );

  // The rule of 23ac211f (#285), for bars added since.
  it("pads every bar fixed across the full width by the left and right safe areas", () => {
    const bars = sites.filter(({ classVariants }) =>
      classVariants.some(
        (list) =>
          /(?:^|[\s:])fixed(?:\s|$)/.test(list) && /(?:^|[\s:])inset-x-0(?:\s|$)/.test(list),
      ),
    );
    expect(bars.length).toBeGreaterThan(0);
    fc.assert(
      fc.property(
        fc.constantFrom(...bars),
        screens.filter(({ width }) => width < 640),
        (bar, screen) => {
          const padding = inlinePadding(mount(bar.classVariants[0]!), screen);
          expect(padding.left).toBeGreaterThanOrEqual(screen.safeArea.left);
          expect(padding.right).toBeGreaterThanOrEqual(screen.safeArea.right);
        },
      ),
      { includeErrorInReport: true, numRuns: 40 },
    );
  });

  // Fix: 6d3c039e (#1051)
  it("leaves at least 56px of backdrop beside the navigation drawer at every width, 48px of it in one strip at its end clear of the right safe area", () => {
    const insets = [0, 24, 60];
    for (let width = 240; width <= 1024; width += width < 568 ? 1 : 24) {
      // Only a phone on its side, at least 568px wide, has insets left and right.
      const sides = width < 568 ? [0] : insets;
      for (const left of sides)
        for (const right of sides) {
          document.body.replaceChildren();
          const screen = { safeArea: { bottom: 0, left, right, top: 0 }, width };
          const drawer = navigationDrawer(screen);
          const label = `backdrop at ${width}px with ${left}px and ${right}px insets`;
          expect(width - drawer.width, label).toBeGreaterThanOrEqual(56);
          expect(width - right - drawer.start - drawer.width, label).toBeGreaterThanOrEqual(48);
        }
    }
  });

  // Fix: 4bc205bb (#1327)
  it("draws a docked drawer's title-only header exactly as tall as the app's top bar", () => {
    fc.assert(
      fc.property(
        screens.filter(({ width }) => width >= 768),
        fc.string({ maxLength: 40, minLength: 1 }),
        (screen, title) => {
          render(
            <OverlayProvider>
              <Dialog open>
                <DialogContent title={title} variant="drawer" />
              </Dialog>
            </OverlayProvider>,
          );
          const header = document.querySelector(".ui-drawer-header")!;
          const heading = header.querySelector("h2")!;
          const bar = mount(siteAfter("data-shell-header", 0), "header");
          const row = mount(siteAfter("data-shell-header", 2));
          const border = (element: Element, props: string[]) =>
            Number.parseFloat(styles.value(element, props, screen)!);
          const block = (element: Element, name: "bottom" | "top") => {
            const found = styles.winner(element, [`padding-${name}`, "padding"], screen)!;
            const parts = splitTopLevel(styles.substitute(found.value, element, screen), /\s/);
            return toPixels(parts[name === "top" ? 0 : 2] ?? parts[0]!, screen);
          };
          const minimum = styles.value(header, "min-height", screen);
          const lines =
            pixels(heading, "line-height", screen) * pixels(heading, "font-size", screen);
          const natural =
            block(header, "top") +
            lines +
            block(header, "bottom") +
            border(header, ["border-block-end", "border-bottom-width"]);
          const drawn = Math.max(natural, minimum ? toPixels(minimum, screen) : 0);

          expect(drawn).toBeCloseTo(
            block(bar, "top") +
              pixels(row, "min-height", screen) +
              border(bar, ["border-bottom-width"]),
            5,
          );
          cleanup();
          bar.remove();
          row.remove();
        },
      ),
      { includeErrorInReport: true, numRuns: 25 },
    );
  });

  // The rule of the dialog and sheet, for the docked drawer.
  it("ends a docked drawer above the on-screen keyboard, however tall that is", () => {
    const root = document.documentElement;
    fc.assert(
      fc
        .property(
          screens.filter(({ width }) => width >= 768),
          fc.integer({ max: 700, min: 0 }),
          (screen, keyboard) => {
            root.style.setProperty("--wallie-visual-viewport-bottom-offset", `${keyboard}px`);
            const drawer = mount("ui-drawer-content");
            const found = styles.winner(
              drawer,
              ["bottom", "inset-block", "inset-block-end"],
              screen,
            )!;
            const parts = splitTopLevel(styles.substitute(found.value, drawer, screen), /\s/);
            expect(toPixels(parts.at(-1)!, screen)).toBe(keyboard);
          },
        )
        .afterEach(() => root.removeAttribute("style")),
      { includeErrorInReport: true, numRuns: 50 },
    );
  });

  it("breaks a long unbroken name in a dialog title or description, the session details and a transcript label instead of letting it widen them", () => {
    const name = fc.stringMatching(/^[a-z_]{40,90}@[a-z]{5,20}\.com$/);
    const dialog = (variant?: "drawer" | "sheet") =>
      function openDialog(text: string) {
        return (
          <Dialog open>
            <DialogContent
              description={`Remove ${text}`}
              title={`Remove ${text}?`}
              variant={variant}
            />
          </Dialog>
        );
      };
    const places: ((name: string) => ReactElement)[] = [
      dialog(),
      dialog("sheet"),
      dialog("drawer"),
      (text) => (
        <SessionDetailsSheet
          creatorDisplayName={text}
          initialNow="2026-06-07T12:00:00.000Z"
          onOpenChange={() => {}}
          open
          repository={null}
          restoreFocusRef={{ current: null }}
          session={{
            attachments: [],
            createdAt: "2026-06-07T10:00:00.000Z",
            id: "11111111-1111-4111-8111-111111111111",
            linearIssueId: null,
            linearIssueUrl: null,
            promptMd: "",
            pullRequests: [],
          }}
        />
      ),
      (text) => <TranscriptRow createdAt="2026-06-07T10:00:00.000Z" label={text} />,
    ];
    fc.assert(
      fc.property(name, fc.integer({ max: 1400, min: 320 }), (text, width) => {
        for (const place of places) {
          render(<OverlayProvider>{place(text)}</OverlayProvider>);
          const shown = [...document.body.querySelectorAll("*")].filter((element) =>
            [...element.childNodes].some(
              (node) => node.nodeType === Node.TEXT_NODE && node.textContent!.includes(text),
            ),
          );
          expect(shown.length).toBeGreaterThan(0);
          for (const element of shown) {
            let wrap: string | null = null;
            for (let box: Element | null = element; box && !wrap; box = box.parentElement)
              wrap = styles.value(box, "overflow-wrap", { width });
            expect(wrap, element.outerHTML).toBe("anywhere");
          }
          cleanup();
        }
      }),
      { includeErrorInReport: true, numRuns: 10 },
    );
  });

  // Fix: 397aa2c3 (#1341)
  it("never scrolls the sidebar rail sideways, however long its session names are", () => {
    const overflow = (element: Element, axis: "x" | "y", screen: Screen) =>
      styles.value(element, [`overflow-${axis}`, "overflow"], screen) ?? "visible";
    const session = fc.record({
      factoryId: fc.constant("factory"),
      id: fc.uuid(),
      number: fc.nat(),
      phaseStatus: fc.constantFrom("approved", "awaiting_review", "in_progress", "rejected"),
      pinnedAt: fc.constantFrom(null, "2026-06-07T10:00:00.000Z"),
      title: fc.oneof(fc.string(), fc.string({ maxLength: 300, minLength: 150 })),
      updatedAt: fc.constant("2026-06-07T10:00:00.000Z"),
    });
    fc.assert(
      fc.property(
        fc.uniqueArray(session, { maxLength: 8, minLength: 1, selector: ({ id }) => id }),
        fc.integer({ max: 2400, min: 1024 }),
        (sessions, width) => {
          const { container } = render(
            <OverlayProvider>
              <aside className={siteAfter("data-shell-rail", 0)} data-shell-rail="">
                <div className={siteAfter("data-shell-rail", 1)}>
                  <SessionSidebarView
                    collapsed={false}
                    list={{
                      hasMore: true,
                      pinned: sessions.filter(({ pinnedAt }) => pinnedAt),
                      recent: sessions.filter(({ pinnedAt }) => !pinnedAt),
                    }}
                    loadMoreFailed={false}
                    loadingMore={false}
                    onArchive={() => {}}
                    onShowAll={() => {}}
                    onToggleCollapsed={() => {}}
                    onTogglePin={() => {}}
                    pathname="/w/acme/sessions"
                    showAll
                    verified
                    workspaceSlug="acme"
                  />
                </div>
              </aside>
            </OverlayProvider>,
          );
          const screen = { width };
          const elements = [...container.querySelectorAll("[data-shell-rail] *")];
          const scrollers = elements.filter((element) =>
            /auto|scroll/.test(overflow(element, "y", screen)),
          );
          expect(scrollers.length).toBeGreaterThan(0);
          // An axis left visible beside a scrolling one becomes a scrolling axis too.
          for (const scroller of scrollers)
            expect(overflow(scroller, "x", screen)).toMatch(/^(?:clip|hidden)$/);

          const names = container.querySelectorAll(".ui-session-link > span:last-child");
          expect(names).toHaveLength(sessions.length);
          for (const name of names) {
            expect(overflow(name, "x", screen)).toBe("hidden");
            expect(styles.value(name, "text-overflow", screen)).toBe("ellipsis");
          }
          cleanup();
        },
      ),
      { includeErrorInReport: true, numRuns: 15 },
    );
  });

  // Fix: 678f1c86 (#355)
  it("centres the text of every toast on its dismiss button", () => {
    let push: (toast: ToastInput) => void = () => {};
    function Launcher() {
      push = useToast().pushToast;
      return null;
    }
    fc.assert(
      fc.property(
        fc.constantFrom("danger", "neutral", "success", undefined),
        fc.string({ minLength: 1 }),
        fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
        fc.option(
          fc.record({ label: fc.string({ minLength: 1 }), onClick: fc.constant(() => {}) }),
          { nil: undefined },
        ),
        fc.integer({ max: 1600, min: 320 }),
        (tone, title, description, action, width) => {
          render(
            <OverlayProvider>
              <ToastProvider>
                <Launcher />
              </ToastProvider>
            </OverlayProvider>,
          );
          act(() => push({ action, description, duration: 60_000, title, tone }));
          const toast = document.querySelector(".ui-toast")!;
          const dismiss = toast.querySelector('[aria-label="Dismiss notification"]')!;
          const text = [...toast.children].find((child) =>
            child.contains(toast.querySelector("div")),
          )!;
          const screen = { width };
          expect([...toast.children]).toEqual([text, dismiss]);
          expect(styles.value(toast, "display", screen)).toBe("grid");
          const axis = [text, dismiss].map(
            (item) =>
              styles.value(item, ["align-self", "place-self"], screen) ??
              styles.value(toast, ["align-items", "place-items"], screen),
          );
          expect(axis).toEqual(["center", "center"]);
          cleanup();
        },
      ),
      { includeErrorInReport: true, numRuns: 20 },
    );
  });

  // Fix: f6d083b1 (#353)
  it("puts the links, factory and archived label of every wide session row under its title", () => {
    const pullRequest = fc.record({
      id: fc.uuid(),
      pullRequestNumber: fc.option(fc.integer({ max: 9999, min: 1 })),
      pullRequestUrl: fc.constant("https://github.com/acme/app/pull/1"),
    });
    fc.assert(
      fc.property(
        fc.uniqueArray(pullRequest, { maxLength: 3, selector: ({ id }) => id }),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom(undefined, "Mobile"),
        fc.integer({ max: 1600, min: 849 }),
        (pullRequests, linear, archived, factoryName, ledgerWidth) => {
          const session: SessionListItem = {
            archivedAt: archived ? "2026-06-07T12:00:00.000Z" : null,
            createdAt: "2026-06-07T10:00:00.000Z",
            currentArtifactVersion: 1,
            currentStageId: "stage-1",
            currentStageName: "Plan",
            currentStagePosition: 0,
            currentStageSlug: "plan",
            id: "11111111-1111-4111-8111-111111111111",
            latestRunStatus: null,
            linearIssueId: linear ? "ACME-1" : null,
            linearIssueUrl: linear ? "https://linear.app/acme/issue/ACME-1" : null,
            number: 7,
            phaseStatus: "awaiting_review",
            pipelineId: "pipeline-1",
            pullRequestCount: pullRequests.length,
            pullRequests: pullRequests.map((entry) => ({
              ...entry,
              branchName: "wallie/7",
              isDraft: false,
              pullRequestState: "open",
              repositoryFullName: "acme/app",
              repositoryHtmlUrl: "https://github.com/acme/app",
              updatedAt: "2026-06-07T11:00:00.000Z",
            })),
            rejectionCount: 0,
            repositoryFullName: "acme/app",
            title: "Session title",
            updatedAt: "2026-06-07T11:00:00.000Z",
            workspaceId: "22222222-2222-4222-8222-222222222222",
          };
          const { container } = render(
            <OverlayProvider>
              <SessionLedgerRow
                factoryName={factoryName}
                initialNow="2026-06-07T12:00:00.000Z"
                scope="all"
                session={session}
                workspaceSlug="acme"
              />
            </OverlayProvider>,
          );
          const screen: Screen = {
            containers: { "sessions-ledger": ledgerWidth },
            width: ledgerWidth + 40,
          };
          const summary = container.querySelector(".sessions-ledger-session-summary")!;
          const columns = splitTopLevel(
            styles.value(summary, "grid-template-columns", screen) ?? "none",
            /\s/,
          ).length;
          // Row-by-row grid placement: an item without a column takes the next free one.
          let next = 1;
          const placed = [...summary.children]
            .filter((child) => styles.value(child, "display", screen) !== "none")
            .map((child) => {
              const column = styles.value(child, ["grid-column", "grid-column-start"], screen);
              const start =
                column && column !== "auto" ? Number(column) : next > columns ? 1 : next;
              next = start + 1;
              return { child, start };
            });
          const title = placed.find(({ child }) => child.contains(container.querySelector("a")))!;
          const secondary = placed.slice(placed.indexOf(title) + 1);
          expect(title.start).toBe(2);
          expect(secondary).toHaveLength(
            Number(Boolean(factoryName)) +
              Number(archived) +
              Number(linear || pullRequests.length > 0),
          );
          for (const { child, start } of secondary)
            expect(start, `column of ${child.className}`).toBe(title.start);
          cleanup();
        },
      ),
      { includeErrorInReport: true, numRuns: 25 },
    );
  });

  // Fix: c982dac1 (#1055)
  it("scrolls every artifact table instead of squeezing its columns or wrapping its code", () => {
    const word = fc.stringMatching(/^[a-z]{1,12}$/);
    const cell = fc.oneof(
      word,
      word.map((text) => `\`${text}.${text}\``),
      fc.tuple(word, word).map(([first, second]) => `${first} \`${second}/${second}\``),
    );
    const tables = fc.integer({ max: 12, min: 1 }).chain((columns) =>
      fc.array(fc.array(cell, { maxLength: columns, minLength: columns }), {
        maxLength: 4,
        minLength: 2,
      }),
    );
    fc.assert(
      fc.property(tables, fc.integer({ max: 1400, min: 320 }), (rows, width) => {
        const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
        const [head, ...body] = rows;
        const markdown = [line(head!), line(head!.map(() => "---")), ...body.map(line)].join("\n");
        const { container } = render(<MarkdownContent html={renderMarkdown(markdown).bodyHtml} />);
        const screen = { width };
        const table = container.querySelector("table")!;
        const cells = table.querySelectorAll("td, th");
        expect(cells).toHaveLength(rows.flat().length);
        expect(styles.value(table.parentElement!, ["overflow-x", "overflow"], screen)).toBe("auto");
        for (const element of cells)
          expect(
            toPixels(styles.value(element, "min-width", screen) ?? "0", screen),
          ).toBeGreaterThan(64);
        for (const code of table.querySelectorAll("code"))
          expect(styles.value(code, ["white-space", "white-space-collapse"], screen)).toBe(
            "nowrap",
          );
        cleanup();
      }),
      { includeErrorInReport: true, numRuns: 20 },
    );
  });

  it("leaves the headline of a verdict at least half of the row on every screen, however long its action is", () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 120 }),
        fc.integer({ max: 1400, min: 320 }),
        (name, width) => {
          const { container } = render(
            <Verdict action={<a href="#group">Open {name}</a>} headline="3 groups are ready" />,
          );
          const tracks = splitTopLevel(
            styles.value(container.querySelector("section")!, "grid-template-columns", { width })!,
            /[\s_]/,
          );
          // The glyph, the headline and, from 640px, the action, which only takes what it needs.
          expect(tracks.slice(0, 2)).toEqual(["auto", "minmax(0,1fr)"]);
          const share = tracks[2]?.match(/^fit-content\((\d+)%\)$/)?.[1];
          expect(tracks).toHaveLength(width < 640 ? 2 : 3);
          if (width >= 640) expect(Number(share), tracks[2]).toBeLessThanOrEqual(50);
          cleanup();
        },
      ),
      { includeErrorInReport: true, numRuns: 30 },
    );
  });

  it("wraps the link beside a credential status, wherever it leads", () => {
    for (const provider of AGENT_PROVIDERS)
      for (const status of ["ready", "credential_reconnect", "credential_not_connected"] as const)
        for (const href of ["/settings/access", "#service-credentials"]) {
          const { container } = render(
            <StatusWithLink
              chip={credentialChip("member", status, provider)}
              link={credentialLink("member", status, provider, { providerAccess: () => href })}
            />,
          );
          const link = container.querySelector("a")!;
          expect(styles.value(link, ["white-space", "text-wrap"], { width: 320 })).toBeNull();
          cleanup();
        }
  });

  it("lets the archived marker of a phone session row give way to its icon, so the status after it is not cut off", () => {
    const row = mount("sessions-ledger-title-flow");
    row.innerHTML = renderToStaticMarkup(
      <>
        <Status compact value="archived" />
        <span className="sessions-ledger-title-flow-shrink">Build</span>
        <span className="sessions-ledger-title-flow-review">Awaiting review</span>
      </>,
    );
    const [archived, stage, review] = row.children;
    for (const ledgerWidth of [280, 320, 360, 400, 600]) {
      const screen: Screen = { containers: { "sessions-ledger": ledgerWidth }, width: ledgerWidth };
      const shrink = (element: Element) => {
        const parts = styles.value(element, "flex", screen)!.split(" ");
        return parts[0] === "none" ? 0 : Number(parts[1]);
      };
      expect(shrink(review!)).toBe(0);
      expect(shrink(archived!)).toBeGreaterThan(0);
      // The stage gives way first, so the marker keeps its word wherever there is room.
      expect(shrink(stage!)).toBeGreaterThan(10 * shrink(archived!));
      const icon = pixels(archived!.querySelector("svg")!, "width", screen);
      expect(pixels(archived!, "min-width", screen)).toBeGreaterThanOrEqual(icon);
      expect(styles.value(archived!, ["overflow-x", "overflow"], screen)).toBe("hidden");
    }
  });
});
