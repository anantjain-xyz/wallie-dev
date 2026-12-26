// @vitest-environment jsdom
import { render } from "@testing-library/react";
import fc from "fast-check";
import path from "node:path";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import RunNotFound from "@/app/w/[workspaceSlug]/(app)/runs/[runId]/not-found";
import RunsPage from "@/app/w/[workspaceSlug]/(app)/runs/page";
import type { WorkspaceScopeSnapshot } from "@/components/app-shell/workspace-scope-context";
import { WorkspaceScopeRequired } from "@/components/app-shell/workspace-scope-required";
import { loadSpecFunctions } from "@/lib/verification/e2e-spec-source.fixtures";

import {
  collectSpec,
  type FakePage,
  playwrightModule,
  runSpec,
  setUpBrowser,
  tearDownBrowser,
} from "./e2e-page.fixtures";

/*
 * Specs of signed-in pages have no fixture page to open. These tests run the spec's own code and
 * stand in for the server: the page a path answers with, and the reads it leaves in flight.
 */

const WORKSPACE = "/w/acme-corp";
const factory = {
  canManage: true,
  id: "e1b2c3d4-0001-4000-8000-000000000001",
  isDefault: true,
  name: "Mosslight",
  status: "active",
} as const;
const unavailable: WorkspaceScopeSnapshot = {
  factories: [factory],
  locationKey: "test",
  picker: "header",
  scope: { kind: "unavailable" },
  viewerId: "viewer",
  workspaceId: "workspace",
};

vi.mock("@playwright/test", async () => (await import("./e2e-page.fixtures")).playwrightModule);
vi.mock("../../../e2e/helpers/auth", () => ({ signIn: async () => undefined }));
vi.mock("next/navigation", async () => (await import("./e2e-next.fixtures")).navigationModule);
vi.mock("next/link", async () => (await import("./e2e-next.fixtures")).linkModule);
vi.mock("@/components/app-shell/workspace-scope.server", () => ({
  loadWorkspaceRouteForward: async () => null,
  loadWorkspaceRouteScope: async () => unavailable,
}));
vi.mock("@/features/wallie/runs-list-data", () => ({ loadRunsListData: vi.fn() }));

beforeEach(setUpBrowser);
afterEach(tearDownBrowser);

/** What the server answers for a path of the peer navigation spec, inside a minimal shell. */
async function answer(url: URL): Promise<ReactNode> {
  const page = url.pathname.slice(WORKSPACE.length);
  if (page.startsWith("/runs/")) return <RunNotFound />;
  if (url.searchParams.get("factory") !== "unavailable") return <ul aria-label="Runs" />;
  if (page === "/runs") {
    return RunsPage({
      params: Promise.resolve({ workspaceSlug: "acme-corp" }),
      searchParams: Promise.resolve(Object.fromEntries(url.searchParams)),
    });
  }
  const route = page === "/automations" ? "automations" : "definition";
  return (
    <WorkspaceScopeRequired
      route={route}
      snapshot={unavailable}
      title={route}
      workspaceSlug="acme-corp"
    />
  );
}

describe("unavailable selections", () => {
  // Fix: 749d011e (#933)
  it("the peer navigation spec expects of each unavailable run or factory what that route's own page shows", async () => {
    const [spec] = (
      await collectSpec("peers", () => import("../../../e2e/workspace-peer-navigation.spec"))
    ).filter(({ title }) => /^unavailable selections/u.test(title));
    const opened: string[] = [];
    await runSpec({
      title: spec!.title,
      run: (page) => {
        const goto = async (target: string) => {
          const url = new URL(target, window.location.href);
          opened.push(url.pathname.slice(WORKSPACE.length));
          window.history.replaceState(null, "", url.pathname + url.search);
          document.body.innerHTML = "";
          const all = new URLSearchParams(url.search);
          all.set("factory", "all");
          render(
            <>
              <header>
                <button aria-label="Factory" />
                <div aria-label="Factory" role="menu">
                  <a aria-checked="false" href={`${url.pathname}?${all}`} role="menuitemradio">
                    All factories
                  </a>
                </div>
              </header>
              <nav aria-label="Workspace navigation">
                <a aria-current="page" href="#current">
                  Analytics
                </a>
              </nav>
              <nav aria-label="Analytics views">
                <a aria-current="page" href="#current">
                  Runs
                </a>
              </nav>
              <main>{await answer(url)}</main>
            </>,
          );
          return { text: async () => "" };
        };
        return spec!.run(Object.assign(page, { goto }));
      },
    });
    expect(opened).toEqual(
      expect.arrayContaining([
        "/automations",
        "/runs",
        "/definition",
        expect.stringMatching(/^\/runs\/[\da-f-]{36}$/u),
      ]),
    );
  });
});

describe("responsive suite", () => {
  const show = (target: string) => {
    window.history.replaceState(null, "", target);
    document.body.innerHTML = '<main id="main-content"><h1>Page</h1><a href="/">Home</a></main>';
  };

  // Fix: eba7625e (#430)
  it("the route matrix never leaves or reloads a page whose reads are still in flight", async () => {
    const { captureRouteMatrix } = loadSpecFunctions<{
      captureRouteMatrix: (
        page: FakePage,
        routes: { name: string; path: string }[],
        root: string,
      ) => Promise<void>;
    }>("e2e/responsive-polish.spec.ts", ["captureRouteMatrix"], {
      "./helpers/auth": {},
      "@playwright/test": playwrightModule,
      "axe-core": { default: { source: "" } },
      "node:fs/promises": {},
      "node:path": path,
    });
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.stringMatching(/^[a-z]{1,8}$/u), { maxLength: 3, minLength: 1 }),
        fc.array(fc.nat({ max: 3 }), { maxLength: 4 }),
        async (names, loads) => {
          // How many reads each load starts, over and over; one load always starts some.
          const reads = [...loads, 1];
          const cancelled: string[] = [];
          let pending = 0;
          let load = 0;
          const open = async (target: string) => {
            if (pending > 0) cancelled.push(`${window.location.pathname} left for ${target}`);
            pending = reads[load++ % reads.length]!;
            show(target);
            return { text: async () => "" };
          };
          await runSpec({
            title: "matrix",
            run: (page) =>
              captureRouteMatrix(
                Object.assign(page, {
                  goto: open,
                  reload: async () => void (await open(window.location.pathname)),
                  waitForLoadState: async (state?: string) => {
                    if (state === "networkidle") pending = 0;
                  },
                }),
                names.map((name) => ({ name, path: `/${name}` })),
                "",
              ),
          });
          expect(load).toBeGreaterThan(names.length);
          expect(cancelled).toEqual([]);
        },
      ),
      { numRuns: 5 },
    );
  });

  // Fix: eba7625e (#430)
  it.each([
    { browserName: "chromium", tab: "Tab" },
    { browserName: "firefox", tab: "Tab" },
    // Safari's plain Tab stops only at text fields; Option+Tab also reaches links.
    { browserName: "webkit", tab: "Alt+Tab" },
  ])("the keyboard check moves focus onto every page in $browserName", async (browser) => {
    const [, spec] = await collectSpec("responsive", () => {
      return import("../../../e2e/responsive-polish.spec");
    });
    const visited: string[] = [];
    await runSpec(
      {
        title: spec!.title,
        run: (page) =>
          spec!.run(
            Object.assign(page, {
              browserName: browser.browserName,
              goto: async (target: string) => {
                visited.push(target);
                show(target);
                return { text: async () => "" };
              },
              keyboard: {
                press: async (key: string) => {
                  if (key === browser.tab) document.querySelector("a")!.focus();
                },
              },
            }),
          ),
      },
      /^New session$/u,
    );
    expect(visited.length).toBeGreaterThan(5);
  });
});
