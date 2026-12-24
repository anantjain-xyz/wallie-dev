// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";

import fc from "fast-check";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClassStyler } from "@/components/ui/compiled-classes.fixtures";
import {
  browserSpecFiles,
  loadSpecFunctions,
  methodCalls,
  parseSource,
  walkSource,
} from "@/lib/verification/e2e-spec-source.fixtures";

import {
  collectSpec,
  type FakePage,
  playwrightModule,
  runSpec,
  setUpBrowser,
  tearDownBrowser,
} from "./e2e-page.fixtures";

const expectPage = playwrightModule.expect;

vi.mock("@playwright/test", async () => (await import("./e2e-page.fixtures")).playwrightModule);
vi.mock("../../../e2e/helpers/auth", () => ({ signIn: async () => undefined }));
vi.mock("next/navigation", async () => (await import("./e2e-next.fixtures")).navigationModule);
vi.mock("next/link", async () => (await import("./e2e-next.fixtures")).linkModule);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/lib/supabase/auth", () => ({ getSupabaseUserOrNull: async () => null }));

beforeEach(setUpBrowser);
afterEach(tearDownBrowser);

const MINUTE = 60_000;
const SPECS = {
  interaction: () => import("../../../e2e/interaction-rum.benchmark.spec"),
  factoryReference: () => import("../../../e2e/factory-reference.spec"),
  pipelineLayout: () => import("../../../e2e/pipeline-layout.spec"),
  runFailure: () => import("../../../e2e/run-failure-guidance.spec"),
  screenshotEvidence: () => import("../../../e2e/browser-screenshot-evidence.spec"),
  settingsHeadings: () => import("../../../e2e/settings-heading-consistency.spec"),
  settingsScope: () => import("../../../e2e/settings-scope.spec"),
  settingsWorkbench: () => import("../../../e2e/settings-workbench.spec"),
  shellEntry: () => import("../../../e2e/workspace-shell-entry.spec"),
  stageStartup: () => import("../../../e2e/stage-startup.spec"),
  videoEvidence: () => import("../../../e2e/browser-video-evidence.spec"),
};

/** Runs the tests of a spec whose title matches; a failed step rejects naming its locator. */
async function runTests(
  spec: keyof typeof SPECS,
  title: RegExp,
  count: number,
  { stopAt }: { stopAt?: RegExp } = {},
) {
  const tests = (await collectSpec(spec, SPECS[spec])).filter((test) => title.test(test.title));
  expect(tests.map((test) => test.title)).toHaveLength(count);
  for (const test of tests) await runSpec(test, stopAt);
}

/** Runs steps on a page that belongs to no spec. */
function onPage(steps: (page: FakePage) => Promise<void>) {
  return runSpec({ run: steps, title: "steps" });
}

describe("browser specs run against the fixture pages they open", () => {
  // Fix: 6877ff03 (#1283)
  it(
    "the empty-state title of every settings page is exactly one element inside its own section",
    async () => {
      await runTests("settingsHeadings", /centered empty state/u, 3);
    },
    MINUTE,
  );

  // Fix: 0f476f40 (#1301)
  it(
    "the Usage section list each settings spec expects is the fully loaded page, for every role and width",
    async () => {
      await runTests("settingsScope", /keeps Usage & retention scoped/u, 1);
      await runTests("settingsWorkbench", /shows a member only the usage/u, 1);
    },
    MINUTE,
  );

  // Fix: 6877ff03 (#1283)
  it(
    "the shell entry spec finds the send button through the email field group the login page renders",
    async () => {
      await runTests("shellEntry", /keeps sign-in delivery/u, 1);
    },
    MINUTE,
  );

  // Fix: 6877ff03 (#1283)
  it(
    "every step of the failure guidance spec finds the text the app shows, at every width",
    async () => {
      await runTests("runFailure", /persisted failure guidance/u, 2);
    },
    MINUTE,
  );

  // Fix: 6877ff03 (#1283)
  it(
    "every step of the stage startup spec finds the stage label the app shows, at every width",
    async () => {
      await runTests("stageStartup", /keeps its ordinal/u, 2);
    },
    MINUTE,
  );

  // Fix: 251d42b7 (#1272)
  // Fix: dab455e3 (#1225)
  it(
    "the reference suite stubs every request its Pipeline, Settings and Onboarding pages make and names what they show, at every width",
    async () => {
      await runTests("factoryReference", / light > (?:Onboarding|Pipeline|Workspace pages) /u, 6);
    },
    MINUTE,
  );

  // Fix: 251d42b7 (#1272)
  it(
    "the reference suite finds the Sessions scope and the focused feedback field where the app puts them, at every width",
    async () => {
      // Past the scope, the phone ledger hides row links by container width.
      await runTests("factoryReference", / light > Sessions /u, 2, { stopAt: /^OP-7$/u });
      await runTests("factoryReference", / light > Review /u, 2);
    },
    MINUTE,
  );

  // Fix: dab455e3 (#1225)
  it(
    "the settings workbench spec names the page and every section the Workspace fixture shows, at every phone width",
    async () => {
      await runTests("settingsWorkbench", /keeps a Workspace page's sections/u, 2);
    },
    MINUTE,
  );

  // Fix: 93887585 (#628)
  it(
    "the short desktop spec measures the container that fills the window below the header, loading and loaded",
    async () => {
      await runTests("pipelineLayout", /^short desktop pipelines/u, 1);
    },
    MINUTE,
  );

  // Fix: dab455e3 (#1225)
  it(
    "every Settings and Workspace link the settings scope spec follows lands on the page and section it expects",
    async () => {
      await runTests(
        "settingsScope",
        /^(?:old Settings links|Workspace links|the Settings outline|an unavailable|the 320px)/u,
        5,
      );
    },
    MINUTE,
  );

  // Fix: 5327ea1d (#1124)
  it(
    "both evidence specs open evidence through a control that is visible on every device profile",
    async () => {
      await runTests("screenshotEvidence", /^inspect exact/u, 2, { stopAt: /^#visual-proof-/u });
      // jsdom plays no media, so the recording spec runs up to its player.
      await runTests("videoEvidence", /^seeks exact private/u, 2, { stopAt: /^video\[/u });
    },
    MINUTE,
  );
});

/** Settings URLs built from a value that may hold an anchor, and where that value comes from. */
const COMPUTED_TARGETS: Record<string, string> = {
  "`/dev/settings?category=personal${hash}`": "old anchors the scope spec sees forwarded away",
  '`/dev/settings?${fixture === "personal" ? "category=personal" : `page=${fixture}`}${query}`':
    "`query` only ever adds a fixture state",
};

/**
 * The value of a string or template once the file's own string constants are filled in. A value
 * it cannot fill in is reported unless it follows `=`, where it is one query parameter.
 */
function resolveText(node: ts.Node, constants: Map<string, string>, computed: Set<string>) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (!ts.isTemplateExpression(node)) return null;
  return node.templateSpans.reduce((text, { expression, literal }) => {
    const value = constants.get(expression.getText());
    if (value === undefined && text.startsWith("/dev/settings") && !text.endsWith("=")) {
      computed.add(node.getText());
    }
    return text + (value ?? "") + literal.text;
  }, node.head.text);
}

describe("settings anchors", () => {
  // Fix: dab455e3 (#1225)
  it(
    "every section anchor a spec opens on the settings fixture is a section that page renders",
    async () => {
      const targets = new Set<string>();
      const computed = new Set<string>();
      for (const file of browserSpecFiles()) {
        const source = parseSource(file);
        const constants = new Map<string, string>();
        walkSource(source, (node) => {
          if (ts.isVariableDeclaration(node) && node.initializer) {
            const text = resolveText(node.initializer, constants, computed);
            if (text !== null) constants.set(node.name.getText(), text);
          }
          const text = resolveText(node, constants, computed);
          if (text?.startsWith("/dev/settings?") && text.includes("#")) targets.add(text);
        });
      }
      expect(targets.size).toBeGreaterThan(5);
      expect([...computed].sort()).toEqual(Object.keys(COMPUTED_TARGETS).sort());
      await onPage(async (page) => {
        await page.route("**/api/**", (route) => route.abort());
        for (const target of targets) {
          await page.goto(target);
          const anchor = target.slice(target.indexOf("#"));
          await expectPage(page.locator(anchor), target).toHaveCount(1);
        }
      });
    },
    MINUTE,
  );
});

/** Every `getByRole` with a written-out name in the tests of a spec whose title matches. */
function roleLookups(file: string, title: RegExp) {
  const lookups = new Map<string, { exact: boolean; name: RegExp | string; role: string }>();
  walkSource(parseSource(file), (node) => {
    if (!ts.isCallExpression(node) || node.expression.getText() !== "test") return;
    if (!title.test(node.arguments[0]!.getText())) return;
    for (const { call } of methodCalls(node, ["getByRole"])) {
      const [role, options] = call.arguments;
      if (!role || !ts.isStringLiteral(role) || !options) continue;
      const written = options.getText();
      const text = /\bname: "([^"]*)"/u.exec(written)?.[1];
      const [, source, flags] = /\bname: \/(.+)\/([a-z]*)/u.exec(written) ?? [];
      const name = source === undefined ? text : new RegExp(source, flags);
      if (name === undefined) continue;
      const exact = /\bexact: true\b/u.test(written);
      lookups.set(`${role.text} ${String(name)}`, { exact, name, role: role.text });
    }
  });
  return [...lookups.values()];
}

describe("filter controls", () => {
  // Fix: 93887585 (#628)
  it.each([
    {
      file: "e2e/navigation-continuity.spec.ts",
      pages: ["/dev/sessions-ledger"],
      select: "Sort sessions",
      title: /filter changes combine/u,
    },
    {
      file: "e2e/pipeline-layout.spec.ts",
      pages: ["/dev/pipeline-layout?loading=1", "/dev/pipeline-layout"],
      select: "Filter by status",
      title: /roomy pipeline|loading and loaded pipeline/u,
    },
  ])(
    "every control $file filters with has that role and name on the page it filters",
    async ({ file, pages, select, title }) => {
      const missing = new Map(
        roleLookups(file, title).map((lookup) => [`${lookup.role} ${String(lookup.name)}`, lookup]),
      );
      expect(missing.size).toBeGreaterThan(2);
      await onPage(async (page) => {
        const strike = async () => {
          for (const [key, { exact, name, role }] of missing) {
            if (await page.getByRole(role, { exact, name }).count()) missing.delete(key);
          }
        };
        await page.route("**/api/**", (route) => route.abort());
        for (const path of pages) {
          await page.goto(path);
          await strike();
        }
        await page.getByRole("searchbox").fill("SSO");
        await strike();
        await page.getByRole("combobox", { exact: true, name: select }).click();
        await strike();
      });
      expect([...missing.keys()]).toEqual([]);
    },
    MINUTE,
  );
});

describe("readiness checks", () => {
  // Fix: eba7625e (#430)
  it(
    "the responsive suite treats a page as ready through every phase of a live run, and never while a loading skeleton shows",
    async () => {
      const { expectPageReady } = loadSpecFunctions<{
        expectPageReady: (page: FakePage) => Promise<void>;
      }>("e2e/responsive-polish.spec.ts", ["expectPageReady"], {
        "./helpers/auth": {},
        "@playwright/test": playwrightModule,
        "axe-core": {},
        "node:fs/promises": {},
        "node:path": path,
      });
      await onPage(async (page) => {
        await page.route("**/api/**", (route) => route.abort());
        await page.goto("/dev/stage-startup?open=1");
        await expectPageReady(page);
        for (const phase of [
          "Queue Plan rerun",
          "Worker pickup",
          "Start agent",
          "Ready for review",
        ]) {
          await page.getByRole("button", { exact: true, name: phase }).click();
          await expectPageReady(page);
        }
        for (const loading of ["/dev/settings?state=loading", "/dev/loading-continuity"]) {
          await page.goto(loading);
          await expect(expectPageReady(page)).rejects.toThrow("toHaveCount(0)");
        }
      });
    },
    MINUTE,
  );

  // Fix: b3a748df (#414)
  it(
    "the interaction benchmark recognises the session it opened by whatever title its row had",
    async () => {
      const [benchmark] = await collectSpec("interaction", SPECS.interaction);
      vi.spyOn(console, "log").mockImplementation(() => undefined);
      await fc.assert(
        fc.asyncProperty(
          fc.stringMatching(/^[A-Za-z][A-Za-z0-9 #:/-]{0,30}[A-Za-z0-9]$/u),
          fc.integer({ max: 9_999, min: 1 }),
          async (title, number) => {
            const root = "/w/acme-corp";
            const show = async (target: string) => {
              const { pathname } = new URL(target, window.location.href);
              window.history.replaceState(null, "", pathname);
              const view = pathname === root ? "Board" : "List";
              document.body.innerHTML = pathname.startsWith(`${root}/sessions/`)
                ? '<h1></h1><h2>Session context</h2><nav aria-label="Pipeline stages"><button>Plan</button></nav>'
                : `<h1>Sessions</h1><nav aria-label="Sessions views">
                  <a href="${root}">Board</a><a href="${root}/sessions">List</a>
                </nav><a href="${root}/sessions/${number}" data-title></a>`;
              document
                .querySelectorAll("nav a")
                .forEach(
                  (link) => link.textContent === view && link.setAttribute("aria-current", "page"),
                );
              const heading =
                document.querySelector("[data-title]") ?? document.querySelector("h1")!;
              heading.textContent = title;
              return { text: async () => "" };
            };
            await onPage((page) => benchmark!.run(Object.assign(page, { goto: show })));
          },
        ),
        { numRuns: 8 },
      );
    },
    MINUTE,
  );

  const bench = "e2e/navigation-bench.benchmark.spec.ts";
  const benchModules = {
    "./helpers/auth": {},
    "@playwright/test": playwrightModule,
    "node:fs": {},
    "node:path": path,
  };
  const query = fc.oneof(
    fc.constant(""),
    fc
      .dictionary(fc.constantFrom("returnTo", "stage", "run"), fc.webPath(), { minKeys: 1 })
      .map((values) => `?${new URLSearchParams(values)}`),
  );
  /** Session numbers, biased to neighbours of the seeded one that share its digits. */
  const session = fc.oneof(
    fc.constantFrom("1001", "100", "10010", "1002", "11001"),
    fc.nat({ max: 20_000 }).map(String),
  );

  // Fix: 9ddeaab2 (#870)
  it(
    "the navigation benchmark accepts the seeded session's URL with any query and no other session's URL",
    async () => {
      const { waitForSession } = loadSpecFunctions<{
        waitForSession: (page: FakePage) => Promise<void>;
      }>(bench, ["waitForSession"], benchModules);
      await onPage(async (page) => {
        document.body.innerHTML =
          '<h1>[bench] Checkout latency</h1><nav aria-label="Pipeline stages"><button>Plan</button></nav>';
        await fc.assert(
          fc.asyncProperty(session, query, async (number, search) => {
            window.history.replaceState(null, "", `/w/acme-corp/sessions/${number}${search}`);
            const ready = await waitForSession(page).then(
              () => true,
              () => false,
            );
            expect(ready).toBe(number === "1001");
          }),
          { examples: [["1001", "?returnTo=%2Fw%2Facme-corp"]], numRuns: 25 },
        );
      });
    },
    MINUTE,
  );

  // Fix: 9ddeaab2 (#870)
  it(
    "the navigation benchmark calls the Pipeline ready only when its board links the seeded session",
    async () => {
      const { waitForPipeline } = loadSpecFunctions<{
        waitForPipeline: (page: FakePage) => Promise<boolean>;
      }>(bench, ["waitForPipeline"], benchModules);
      await onPage(async (page) => {
        await fc.assert(
          fc.asyncProperty(
            fc.array(fc.tuple(session, query), { maxLength: 4, minLength: 1 }),
            async (links) => {
              const board = links
                .map(([number, search]) => {
                  const link = document.createElement("a");
                  link.href = `/w/acme-corp/sessions/${number}${search}`;
                  link.textContent = number;
                  return link.outerHTML;
                })
                .join("");
              document.body.innerHTML = `<h1>Pipeline</h1><section aria-label="Pipeline board">${board}</section>`;
              const ready = await waitForPipeline(page).then(
                () => true,
                () => false,
              );
              expect(ready).toBe(links.some(([number]) => number === "1001"));
            },
          ),
          { examples: [[[["1002", ""]]]], numRuns: 25 },
        );
      });
    },
    MINUTE,
  );
});

/** Tailwind's own weights, which its utilities reach through a theme variable. */
const FONT_WEIGHTS = { "var(--font-weight-medium)": "500", "var(--font-weight-semibold)": "600" };

describe("button paint", () => {
  // Fix: 6877ff03 (#1283)
  it("every resting color token, font weight and corner radius the review-ready hold spec expects of a button is what the stylesheet declares", async () => {
    const styleOf = await createClassStyler();
    const screen = { coarsePointer: false, widthRem: 80 };
    // Utilities both variants share, from the one rule that names them all.
    const shared = /\.ui-button,\s*\.ui-button-primary,[^{]*\{\s*@apply ([^;]+);/u.exec(
      readFileSync("src/app/globals.css", "utf8"),
    )?.[1];
    expect(shared).toBeDefined();
    const base = styleOf(shared!, screen);
    const tokens = new Map<string, Record<string, string>>();
    const weights: string[] = [];
    let radius: string | undefined;
    walkSource(parseSource("e2e/settings-review-ready-hold.spec.ts"), (node) => {
      if (!ts.isObjectLiteralExpression(node)) return;
      const values = Object.fromEntries(
        node.properties.filter(ts.isPropertyAssignment).map(({ initializer, name }) => {
          const resting = ts.isConditionalExpression(initializer)
            ? initializer.whenFalse
            : initializer;
          return [name.getText(), ts.isStringLiteral(resting) ? resting.text : resting.getText()];
        }),
      );
      if (values.background && values.foreground) {
        tokens.set(tokens.size === 0 ? "ui-button-primary" : "ui-button", values);
      }
      if (/^\d+$/u.test(values.fontWeight ?? "")) weights.push(values.fontWeight!);
      if (values.fontSize) radius = values.radius;
    });
    expect([...tokens.keys()]).toEqual(["ui-button-primary", "ui-button"]);
    for (const [variant, expected] of tokens) {
      const styles = styleOf(variant, screen);
      expect({
        background: styles.background ?? styles["background-color"],
        border: styles["border-color"],
        foreground: styles.color,
      }).toEqual(expected);
    }
    const weightOf = (variant: string) =>
      styleOf(variant, screen)["font-weight"] ??
      FONT_WEIGHTS[base["font-weight"] as keyof typeof FONT_WEIGHTS];
    expect(weights).toEqual([weightOf("ui-button-primary"), weightOf("ui-button")]);
    // The spec reads the corner radius from the same token the stylesheet uses.
    const token = /var\((--[\w-]+)\)/u.exec(base["border-radius"] ?? "")?.[1];
    expect(token).toBeDefined();
    expect(radius).toContain(`getPropertyValue("${token}")`);
  });
});
