// @vitest-environment jsdom
import { readFileSync } from "node:fs";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  jsxSites,
  loadStylesheet,
  sourceFiles,
  toPixels,
  type JsxSite,
  type Screen,
  type Stylesheet,
} from "@/app/stylesheet.fixtures";
import { AccountMenu } from "@/components/app-shell/account-menu";
import { AppShell } from "@/components/app-shell/app-shell";
import { getGroupedWorkspaceNavigation } from "@/components/app-shell/grouped-workspace-navigation";
import { KeyboardShortcutsDialog } from "@/components/app-shell/keyboard-shortcuts-dialog";
import { WorkspaceDrawerNavigation } from "@/components/app-shell/workspace-drawer-navigation";
import type { RegisteredShortcut } from "@/components/app-shell/workspace-shortcuts";
import { renderMarkdown } from "@/components/shared/markdown-content.server";
import { setUpOverlayDom } from "@/components/ui/overlay-dom.fixtures";
import { OverlayProvider } from "@/components/ui/overlay-provider";

const mocked = vi.hoisted(() => ({ pathname: "/w/acme" }));
vi.mock("next/navigation", () => ({
  usePathname: () => mocked.pathname,
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

/** Galleries that only `/dev` renders, for people checking the design system. */
const DEV_GALLERIES = /-showcase\.tsx$/;

let styles: Stylesheet;
let sites: JsxSite[];
let setupHeader: string;

beforeAll(async () => {
  // Tailwind finds classes the same way: any word of a source file may be one.
  const words = sourceFiles(/\.tsx?$/)
    .filter((path) => !DEV_GALLERIES.test(path))
    .flatMap((path) => readFileSync(path, "utf8").split(/[\s"'`]+/));
  const modules = sourceFiles(/\.module\.css$/).map((path) => readFileSync(path, "utf8"));
  styles = await loadStylesheet(new Set(words), modules.join("\n"));
  sites = jsxSites();
  const setup = sites.filter(({ file }) => file === "app/onboarding/workspace/page.tsx");
  const header = setup.findIndex(({ tag }) => tag === "header");
  setupHeader = `<header class="${setup[header]!.classVariants[0]}"><div class="${setup[header + 1]!.classVariants[0]}">`;
}, 60_000);

setUpOverlayDom();
afterEach(() => document.body.replaceChildren());

const screens: fc.Arbitrary<Screen & { height: number }> = fc.record({
  coarsePointer: fc.boolean(),
  height: fc.integer({ max: 1400, min: 320 }),
  safeArea: fc.record({
    bottom: fc.integer({ max: 40, min: 0 }),
    left: fc.constant(0),
    right: fc.constant(0),
    top: fc.integer({ max: 60, min: 0 }),
  }),
  width: fc.integer({ max: 2000, min: 320 }),
});

function pixels(element: Element, props: string[], screen: Screen): number {
  return toPixels(styles.value(element, props, screen) ?? "0px", screen);
}

const factory = {
  canManage: true,
  id: "factory-1",
  isDefault: true,
  name: "Factory",
  status: "active" as const,
};
const pages = [
  "",
  "/inbox",
  "/sessions",
  "/analytics",
  "/factory",
  "/agents",
  "/workspace",
  "/workspace/members",
  "/settings",
  "/wallie",
].map((path) => `/w/acme${path}`);

function renderShell(pathname: string, canManage = true) {
  mocked.pathname = pathname;
  return render(
    <OverlayProvider>
      <AppShell
        canManageFactoryDefinition={canManage}
        factories={[{ ...factory, canManage }]}
        onboarding={null}
        viewerAvatarUrl={null}
        viewerEmail="viewer@acme.test"
        viewerId="viewer"
        workspace={{ id: "workspace", name: "Acme", slug: "acme" }}
        workspaceAvatarUrl={null}
      >
        <p data-page="">Page</p>
      </AppShell>
    </OverlayProvider>,
  );
}

const SCROLLS = /^(?:auto|hidden|scroll)$/;

describe("app shell layout", () => {
  // Fix: dfe28aa0 (#157)
  it("gives no shipped page a height in `vh`, which a phone's browser bars cover, unless a small or dynamic viewport unit overrides or caps it", () => {
    const height = /^(?:--.+|(?:min-|max-)?(?:height|block-size))$/;
    const tall = /(?<![\w.-])[\d.]+vh\b/;
    const visible = /[\d.](?:svh|dvh)\b/;
    const found = styles.rules.flatMap(({ declarations, selector }) =>
      declarations
        .filter(
          ({ prop, value }, index) =>
            height.test(prop) &&
            tall.test(value) &&
            !(value.startsWith("min(") && visible.test(value)) &&
            !declarations
              .slice(index + 1)
              .some((later) => later.prop === prop && !tall.test(later.value)),
        )
        .map(({ prop, value }) => `${selector} { ${prop}: ${value} }`),
    );
    expect(found).toEqual([]);
    // The scan did reach the full-height layouts.
    const full = styles.rules.filter(({ declarations }) =>
      declarations.some(({ value }) => /\b100[sd]vh\b/.test(value)),
    );
    expect(full.length).toBeGreaterThan(8);
  });

  // Fix: 1673699c (#262)
  it("leaves vertical scrolling to the document: nothing around a page pins, caps or clips its height", () => {
    fc.assert(
      fc.property(fc.constantFrom(...pages), screens, (pathname, screen) => {
        cleanup();
        renderShell(pathname);
        let element = document.querySelector("[data-page]")!.parentElement;
        const around: string[] = [];
        for (; element; element = element.parentElement) {
          const name = `${element.tagName} ${element.className}`;
          around.push(element.tagName);
          expect(styles.value(element, "position", screen) ?? "static", name).not.toMatch(
            /fixed|absolute/,
          );
          expect(styles.value(element, ["height", "block-size"], screen) ?? "auto", name).toBe(
            "auto",
          );
          expect(styles.value(element, ["max-height", "max-block-size"], screen), name).toBeNull();
          expect(styles.value(element, ["overflow-y", "overflow"], screen) ?? "", name).not.toMatch(
            SCROLLS,
          );
        }
        expect(around).toEqual(expect.arrayContaining(["MAIN", "BODY", "HTML"]));
      }),
      { includeErrorInReport: true, numRuns: 20 },
    );
  });

  // Fix: 1673699c (#262)
  it("lets an artifact take its full height in the page, whatever markdown it holds", () => {
    const block = fc.constantFrom(
      "# Plan",
      "Text",
      "- item",
      "```\ncode\n```",
      "| a |\n| - |",
      "> q",
    );
    fc.assert(
      fc.property(fc.array(block, { maxLength: 40, minLength: 1 }), screens, (blocks, screen) => {
        const holder = document.body.appendChild(document.createElement("div"));
        holder.innerHTML = renderMarkdown(blocks.join("\n\n")).html;
        for (const pane of holder.children) {
          expect(styles.value(pane, ["max-height", "height"], screen) ?? "none").toMatch(
            /^(?:auto|none)$/,
          );
          expect(styles.value(pane, ["overflow-y", "overflow"], screen) ?? "").not.toMatch(SCROLLS);
        }
        expect(holder.children).toHaveLength(1);
        holder.remove();
      }),
      { includeErrorInReport: true, numRuns: 15 },
    );
  });

  // Fix: 1673699c (#262)
  it("adds no pane of its own around markdown at any place that shows it", () => {
    const places = sites.filter(({ tag }) => tag === "MarkdownContent");
    expect(places.length).toBeGreaterThan(3);
    for (const { attributes, classVariants, file, line } of places) {
      // Classes the scan cannot read would hide a pane.
      if (attributes.includes("className"))
        expect(classVariants, `${file}:${line}`).not.toContain("");
      for (const classes of classVariants)
        for (const width of [320, 640, 768, 1024, 1280, 1536]) {
          const screen = { height: 800, width };
          const pane = document.createElement("div");
          pane.className = `artifact-content ${classes}`;
          const place = `${file}:${line} at ${width}px`;
          expect(styles.value(pane, ["max-height", "height"], screen) ?? "none", place).toMatch(
            /^(?:auto|none)$/,
          );
          expect(styles.value(pane, ["overflow-y", "overflow"], screen) ?? "", place).not.toMatch(
            SCROLLS,
          );
        }
    }
  });

  // Fix: 8c267802 (#436)
  it("opens the account menu below the header line, at every width where it is a dropdown", async () => {
    const box = (top: number, height: number) => new DOMRect(1000, top, height, height);
    // One width from each breakpoint up.
    const cases = [640, 768, 1024, 1280, 1536].flatMap((width) =>
      ["shell", "workspace setup"].flatMap((host) =>
        [
          { coarsePointer: false, top: 0 },
          { coarsePointer: true, top: 0 },
          { coarsePointer: true, top: 47 },
        ].map((device) => ({ ...device, host, width })),
      ),
    );
    for (const { coarsePointer, host, top, width } of cases) {
      cleanup();
      const display: Screen = {
        coarsePointer,
        height: 800,
        safeArea: { bottom: 0, left: 0, right: 0, top },
        width,
      };
      vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(width);
      vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(800);
      if (host === "shell") renderShell("/w/acme");
      else {
        const page = document.body.appendChild(document.createElement("div"));
        page.innerHTML = setupHeader;
        render(
          <OverlayProvider>
            <AccountMenu email="viewer@acme.test" />
          </OverlayProvider>,
          { container: page.querySelector("header > div")! as HTMLElement },
        );
      }

      const button = screen.getByRole("button", { name: /^Account/ });
      const header = button.closest("header")!;
      const row = [...header.querySelectorAll("div")].find(
        (element) => pixels(element, ["min-height", "height"], display) > 40,
      )!;
      const height = pixels(button, ["height"], display);
      const rowTop = pixels(header, ["padding-top"], display);
      const rowHeight = pixels(row, ["min-height", "height"], display);
      const headerLine = rowTop + rowHeight + 1;
      expect(rowTop).toBe(top);
      vi.spyOn(button, "getBoundingClientRect").mockReturnValue(
        box(rowTop + (rowHeight - height) / 2, height),
      );
      await act(async () => fireEvent.keyDown(button, { key: "Enter" }));
      const menu = screen
        .getByRole("menu")
        .closest<HTMLElement>("[data-radix-popper-content-wrapper]")!;
      const y = Number(menu.style.transform.match(/, ?(-?[\d.]+)px\)/)?.[1]);
      expect(y, `${host} at ${width}px`).toBeGreaterThan(headerLine);
      document.body.replaceChildren();
    }
  });

  // Fix: d349456d (#1085)
  it("scrolls any number of shortcuts in one place, the list, without drawing a scrollbar", () => {
    const shortcuts = fc.array(
      fc.record({
        label: fc.stringMatching(/^[a-z]{3,20}$/),
        section: fc.constantFrom("page" as const, "actions" as const, "navigation" as const),
      }),
      { maxLength: 40 },
    );
    fc.assert(
      fc.property(shortcuts, screens, (list, viewport) => {
        cleanup();
        render(
          <OverlayProvider>
            <KeyboardShortcutsDialog
              enabled
              onEnabledChange={() => undefined}
              onOpenChange={() => undefined}
              open
              shortcuts={list.map(
                (shortcut, index): RegisteredShortcut => ({
                  ...shortcut,
                  ariaKeyShortcuts: "x",
                  id: `shortcut-${index}`,
                  keys: ["X"],
                  sequence: ["x"],
                }),
              )}
            />
          </OverlayProvider>,
        );
        const dialog = screen.getByRole("dialog");
        const rows = [...dialog.querySelectorAll("dt")];
        expect(rows.length).toBeGreaterThanOrEqual(list.length);
        const scrollers = new Set<Element>();
        for (let element: Element | null = rows[0]!; element; element = element.parentElement) {
          const overflow = styles.value(element, ["overflow-y", "overflow"], viewport) ?? "";
          if (/auto|scroll/.test(overflow)) scrollers.add(element);
          if (element === dialog) break;
        }
        expect(scrollers.size).toBe(1);
        const [body] = scrollers;
        expect(rows.every((row) => body!.contains(row))).toBe(true);
        expect(pixels(body!, ["max-height"], viewport)).toBeGreaterThan(0);
        expect(pixels(body!, ["max-height"], viewport)).toBeLessThan(viewport.height);
        // It shrinks with the dialog, so its last row can always be scrolled to.
        expect(styles.value(body!, "min-height", viewport)).toMatch(/^0|calc\(.*\* 0\)$/);
        expect(styles.value(dialog, "flex-direction", viewport)).toBe("column");
        expect(styles.value(body!, "scrollbar-width", viewport)).toBe("none");
      }),
      { includeErrorInReport: true, numRuns: 15 },
    );
  });

  // Fix: 4a244e5a (#1029)
  it("spaces every sidebar destination before Settings alike, on every page and for every viewer", () => {
    const spacing = ["margin", "padding", "border"].flatMap((name) => [
      [`${name}-top`, `${name}-block-start`, `${name}-block`, name],
      [`${name}-bottom`, `${name}-block-end`, `${name}-block`, name],
    ]);
    for (const pathname of pages)
      for (const canManage of [true, false]) {
        const view = renderShell(pathname, canManage);
        const items = [...document.querySelectorAll("[data-shell-rail] nav > ul > li")];
        expect(items.length).toBeGreaterThan(5);
        expect(items.pop()!.textContent).toContain("Settings");
        for (const props of spacing) {
          const values = items.map((item) =>
            styles.value(item, props, { height: 900, width: 1440 }),
          );
          expect([...new Set(values)], `${pathname} ${props[0]}`).toHaveLength(1);
        }
        view.unmount();
      }
  });

  // Fix: f6ede2f3 (#1086)
  it("shows no character that a phone may draw as an emoji, in the shell or its phone drawer, on any page", () => {
    for (const pathname of pages)
      for (const canManage of [true, false]) {
        const { drawer, sidebar } = getGroupedWorkspaceNavigation({
          canManageDefinition: canManage,
          factories: [{ ...factory, canManage }],
          pathname,
          scope: { factory: { ...factory, canManage }, kind: "factory" },
          workspaceSlug: "acme",
        });
        const view = renderShell(pathname, canManage);
        const phone = render(
          <OverlayProvider>
            <WorkspaceDrawerNavigation
              getLinkProps={({ href }) => ({ href })}
              items={sidebar}
              sections={drawer}
              workspaceName="Acme"
            />
          </OverlayProvider>,
        );
        const text = document.body.textContent;
        expect(text.match(/API docs/g)!.length).toBeGreaterThan(1);
        expect(text.match(/\p{Extended_Pictographic}(?!\uFE0E)/gu) ?? [], pathname).toEqual([]);
        phone.unmount();
        view.unmount();
      }
  });
});

describe("account menu in the pages", () => {
  // Fix: b4daf978 (#399)
  it("is given the viewer's photo by every page that draws it", () => {
    const menus = sites.filter(({ tag }) => tag === "AccountMenu");
    expect(menus.length).toBeGreaterThan(1);
    expect(menus.filter(({ attributes }) => !attributes.includes("avatarUrl"))).toEqual([]);
  });
});
