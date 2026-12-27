// @vitest-environment jsdom
import fc from "fast-check";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

vi.mock("@playwright/test", async () => (await import("./e2e-page.fixtures")).playwrightModule);
vi.mock("../../../e2e/helpers/auth", () => ({ signIn: async () => undefined }));

beforeEach(setUpBrowser);
afterEach(tearDownBrowser);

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
