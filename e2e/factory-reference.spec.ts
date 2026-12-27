import { expect, test as base, type Page, type TestInfo } from "@playwright/test";
import axe from "axe-core";

import { defaultMergeOnApprovalSetting } from "../src/lib/delivery-policy/merge-on-approval";
import { defaultReviewReadyHoldSetting } from "../src/lib/delivery-policy/review-ready-hold";

const viewports = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const themes = ["light", "dark"] as const;
const fixtureTime = new Date("2026-11-08T12:00:00Z");

const test = base.extend({
  page: async ({ page, baseURL }, runWithPage) => {
    if (!baseURL) throw new Error("The factory reference suite requires the local preview server.");
    const origin = new URL(baseURL).origin;
    const unexpected: string[] = [];
    await page.clock.setFixedTime(fixtureTime);
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin && !url.pathname.startsWith("/api/")) return route.continue();
      // The real shell reads its sidebar sessions once the Supabase client has
      // loaded, which a slow page can reach before the test moves on.
      if (url.pathname.endsWith("/rpc/list_sidebar_sessions")) return route.abort();
      unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
      await route.abort();
    });
    await runWithPage(page);
    expect(unexpected, "Unstubbed fixture requests").toEqual([]);
  },
});

test.use({
  contextOptions: { reducedMotion: "reduce", serviceWorkers: "block" },
  locale: "en-US",
  timezoneId: "UTC",
});

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ animations: "disabled", caret: "hide", path });
  await info.attach(name, { contentType: "image/png", path });
}

async function expectAccessible(page: Page) {
  await page.addScriptTag({ content: axe.source });
  const violations = await page.evaluate(async () => {
    const engine = Reflect.get(window, "axe") as typeof axe;
    const { violations } = await engine.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }));
  });
  expect(violations).toEqual([]);
}

for (const viewport of viewports) {
  for (const colorScheme of themes) {
    test.describe(`${viewport.width}px ${colorScheme}`, () => {
      test.use({ colorScheme, viewport });

      test("Pipeline shows the current shell and bounded lane states", async ({ page }, info) => {
        await page.goto("/dev/pipeline-layout");
        await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
        await expect(page.getByRole("combobox", { name: "Filter by status" })).toBeVisible();
        const header = page.locator("[data-shell-header]");
        await expect(
          header.getByRole("button", { name: "New session", exact: true }),
        ).toBeVisible();
        await capture(page, info, "pipeline-populated");
        await expectAccessible(page);

        await page.goto("/dev/pipeline-layout?loading=1");
        await expect(page.getByRole("status", { name: "Loading Sessions Board" })).toBeVisible();
        await capture(page, info, "pipeline-loading");

        // The fixture workspace has had sessions, so an empty board is the archived zero state.
        await page.goto("/dev/pipeline-layout?empty=1");
        await expect(page.getByText("Everything’s neatly archived", { exact: true })).toBeVisible();
        await capture(page, info, "pipeline-empty");

        await page.route("**/api/workspaces/proof-workspace/pipeline-dashboard", (route) =>
          route.fulfill({ status: 503, json: { error: "Could not load more sessions." } }),
        );
        await page.goto("/dev/pipeline-layout?partial=1");
        const more = page.getByRole("button", { name: "Load more Plan sessions" });
        await expect(more).toHaveText("Load more (6 of 7)");
        await more.scrollIntoViewIfNeeded();
        await capture(page, info, "pipeline-partial");
        await more.click();
        await expect(
          page.getByRole("alert").filter({ hasText: "Could not load more sessions." }),
        ).toBeVisible();
        await expect(more).toBeEnabled();
        await expect(
          page.getByRole("link", { name: /Make the pipeline usable on mobile/ }).first(),
        ).toBeVisible();
        await capture(page, info, "pipeline-page-error");
      });

      test("Sessions preserves named filters, focus and document scrolling", async ({
        page,
      }, info) => {
        await page.goto("/dev/sessions-ledger");
        const search = page.getByRole("searchbox");
        await expect(search).toBeVisible();
        // Phones move the scope radios into the Filters sheet and show the scope as a chip.
        if ((page.viewportSize()?.width ?? 1440) < 640) {
          await expect(page.getByRole("button", { name: "Filters, 1 active" })).toBeVisible();
          await expect(
            page.getByRole("button", { name: "Remove filter: All sessions" }),
          ).toBeVisible();
        } else {
          await expect(page.getByRole("radio", { name: /^All/ })).toBeVisible();
        }
        await expect(
          page.getByRole("link", { name: "Open session #2: Seeded ledger session 2", exact: true }),
        ).toHaveAttribute("href", "/w/fixture/sessions/2");
        await capture(page, info, "sessions-populated");
        await expectAccessible(page);

        // Phone rows keep two lines: connection links move behind the row tap
        // (detail page) and only a non-link PR marker stays on the meta line.
        const compactRows = (page.viewportSize()?.width ?? 1440) < 768;
        for (const [name, href] of [
          ["OP-7", "https://linear.app/issue/OP-7"],
          ["PR #1005", "https://github.com/example/repo/pull/1005"],
        ] as const) {
          // Role locators skip hidden elements; the compact layout hides these links.
          const link = page.getByRole("link", { name, exact: true, includeHidden: compactRows });
          await expect(link).toHaveAttribute("href", href);
          if (compactRows) {
            await expect(link).toBeHidden();
            continue;
          }
          await expect(link).toBeVisible();
          const box = await link.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.width).toBeGreaterThanOrEqual(24);
          expect(box!.height).toBeGreaterThanOrEqual(24);
        }
        if (compactRows) {
          await expect(
            page.locator(".sessions-ledger-title-flow-pr", { hasText: "PR #1005" }),
          ).toBeVisible();
        }

        await search.fill("checkpoints");
        const clear = page.getByRole("button", { name: "Clear search", exact: true });
        await clear.focus();
        await page.keyboard.press("Enter");
        await expect(search).toBeFocused();
        await expect(search).toHaveValue("");
        await page.evaluate(() => window.scrollTo(0, 300));
        await expect
          .poll(() =>
            page.evaluate(() => ({
              documentScrolls: document.scrollingElement === document.documentElement,
              mainScrolls: document.querySelector("#main-content")?.scrollTop !== 0,
              moved: window.scrollY > 0,
            })),
          )
          .toEqual({ documentScrolls: true, mainScrolls: false, moved: true });

        await page.goto("/dev/sessions-ledger?state=empty");
        await expect(page.getByText("No sessions yet")).toBeVisible();
        await capture(page, info, "sessions-empty");

        await page.goto("/dev/loading-continuity");
        await expect(page.getByRole("status", { name: "Loading sessions" })).toBeVisible();
        await capture(page, info, "sessions-loading");
      });

      test("Review Workbench keeps artifact controls and restores dialog focus", async ({
        page,
      }, info) => {
        await page.goto("/dev/interaction-motion?reference=1&reviewState=editable");
        const artifact = page.getByRole("region", { name: "Build artifact", exact: true });
        await expect(
          artifact.getByRole("heading", { name: "Build artifact", level: 2, exact: true }),
        ).toBeVisible();
        await expect(
          artifact.getByText("Version 1 is ready for review.", { exact: true }),
        ).toBeVisible();
        await expect(artifact.getByRole("button", { name: "Comments", exact: true })).toBeVisible();
        await expect(artifact.getByRole("button", { name: /^Approve / })).toBeVisible();
        await expect(
          page
            .getByRole("region", { name: "Session runs" })
            .getByRole("heading", { name: "Run history" }),
        ).toHaveAttribute("id", "session-runs-heading");
        await capture(page, info, "review-artifact");
        await expectAccessible(page);
        const trigger = page.getByRole("button", { name: "Request changes", exact: true });
        await trigger.focus();
        await page.keyboard.press("Enter");
        const dialog = page.getByRole("dialog", { name: /Request changes/ });
        await expect(dialog).toBeVisible();
        // From md up the drawer docks beside the artifact and focuses the note; below md the
        // modal sheet starts on its title so the phone keyboard does not cover the form.
        await expect(
          (page.viewportSize()?.width ?? 1440) >= 768
            ? dialog.getByRole("textbox", { name: "Feedback for Wallie" })
            : dialog.getByText("Request changes", { exact: true }),
        ).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();
      });

      test("Workspace pages and Settings keep their links and resolve existing hashes", async ({
        page,
      }, info) => {
        for (const [path, body] of [
          ["factory-definition/settings", { snapshot: null }],
          [
            "factories/22222222-2222-4222-8222-222222222222/run-retention",
            { retention: { transcriptDays: null, evidenceDays: null, contextDays: null } },
          ],
          ["run-exports", { exports: [] }],
          [
            "bot-spend",
            {
              limits: {
                dailyLimitUsd: null,
                dailyModelCalls: 2000,
                defaultDailyModelCalls: 2000,
                bounds: {
                  minDailyLimitUsd: 0.01,
                  maxDailyLimitUsd: 10000,
                  maxDailyModelCalls: 100000,
                },
                revision: 0,
                updatedAt: null,
                canManage: false,
              },
              spend: null,
            },
          ],
          [
            "factories/22222222-2222-4222-8222-222222222222/connectors",
            { canConfigure: false, installations: [], resources: [] },
          ],
          ["concurrency-limit", { concurrencyLimit: null, defaultConcurrencyLimit: 3 }],
          [
            "sandbox-connections/vercel/factory-checks",
            {
              provider: "vercel",
              connectionRevision: null,
              hasFactoryDefinitions: false,
              factories: [],
            },
          ],
        ] as const) {
          await page.route(
            `**/api/workspaces/11111111-1111-4111-8111-111111111111/${path}`,
            (route) =>
              route.request().method() === "GET" ? route.fulfill({ json: body }) : route.fallback(),
          );
        }
        await page.route(
          /\/api\/workspaces\/11111111-1111-4111-8111-111111111111\/(delivery|execution)-policy(?:\?.*)?$/,
          (route) =>
            route.request().method() === "GET"
              ? route.fulfill({ json: { policy: null } })
              : route.fallback(),
        );
        await page.route(
          /\/api\/workspaces\/11111111-1111-4111-8111-111111111111\/review-ready-hold\?/u,
          (route) =>
            route.request().method() === "GET"
              ? route.fulfill({
                  json: {
                    setting: defaultReviewReadyHoldSetting(
                      new URL(route.request().url()).searchParams.get("pipelineId")!,
                    ),
                  },
                })
              : route.fallback(),
        );
        await page.route(
          /\/api\/workspaces\/11111111-1111-4111-8111-111111111111\/merge-on-approval\?/u,
          (route) =>
            route.request().method() === "GET"
              ? route.fulfill({
                  json: {
                    setting: defaultMergeOnApprovalSetting(
                      new URL(route.request().url()).searchParams.get("pipelineId")!,
                    ),
                  },
                })
              : route.fallback(),
        );
        await page.route("**/api/codex/connection", (route) =>
          route.request().method() === "GET"
            ? route.fulfill({ json: { connected: false, checkedAt: fixtureTime.toISOString() } })
            : route.fallback(),
        );
        await page.goto("/dev/settings?page=integrations#runtime");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Integrations");
        await expect(
          page.locator("#runtime").getByRole("heading", { name: "Agent runtime", exact: true }),
        ).toBeFocused();
        await expect(
          page.locator("#runtime").getByRole("link", { name: "Manage my provider access" }),
        ).toHaveAttribute("href", "/w/northwind/settings?provider=codex#provider-access");
        await expect(page.locator('[role="status"][aria-busy="true"]')).toHaveCount(0);
        await page.evaluate(() => window.scrollTo(0, 0));
        await capture(page, info, "workspace-integrations");
        await expectAccessible(page);

        // Settings holds the viewer's own sections and links to Workspace for the rest.
        await page.goto("/dev/settings?category=personal#provider-access");
        await expect(
          page.getByRole("heading", { name: "Provider access", exact: true }),
        ).toBeFocused();
        const outline = page.getByRole("navigation", { name: "Settings sections" });
        if (viewport.width < 1024) {
          await outline.getByRole("button", { name: "Jump to a section" }).click();
        }
        await expect(outline.getByRole("link", { name: "Provider access" })).toHaveAttribute(
          "href",
          "#provider-access",
        );
        await expect(
          page.locator("header").getByRole("link", { name: "Workspace", exact: true }),
        ).toHaveAttribute("href", "/w/northwind/workspace");
        if (viewport.width < 1024) {
          await outline.getByRole("button", { name: "Jump to a section" }).click();
        }
        await expect(page.locator('[role="status"][aria-busy="true"]')).toHaveCount(0);
        await page.evaluate(() => window.scrollTo(0, 0));
        await capture(page, info, "settings-personal");
        await expectAccessible(page);

        await page.goto("/dev/settings?page=usage&state=missing-usage");
        const usage = page.locator("#usage");
        // Phones collapse the section to a summary row; open it to read the totals.
        if (viewport.width < 640) await usage.locator("summary").click();
        await expect(usage.getByText("Runs started", { exact: true })).toBeVisible();
        await expect(usage.getByText("Unavailable", { exact: true })).toHaveCount(3);
        await usage.scrollIntoViewIfNeeded();
        await capture(page, info, "settings-partial-usage");

        await page.goto("/dev/settings?page=integrations&state=error");
        const error = page.getByRole("heading", { name: "Couldn’t load integration details." });
        await expect(error).toBeVisible();
        await error.scrollIntoViewIfNeeded();
        await capture(page, info, "settings-error");
        await page.getByRole("link", { name: "Restore fixture setup data" }).click();
        await expect(page.locator("#runtime")).toBeVisible();
        await expect(error).toHaveCount(0);
      });

      test("Onboarding exposes setup and its blocking verification result", async ({
        page,
      }, info) => {
        await page.goto("/dev/copy-states?state=onboarding");
        await expect(page.getByRole("navigation", { name: "Setup steps" })).toBeVisible();
        await capture(page, info, "onboarding-setup");
        await expectAccessible(page);

        await page.goto("/dev/copy-states?state=onboarding-blocked");
        await expect(page.getByRole("heading", { name: "Verification failed" })).toBeVisible();
        await expect(
          page
            .locator("[data-onboarding-step-footer]")
            .getByRole("button", { name: "Retry verification" }),
        ).toBeEnabled();
        await expect(
          page.getByRole("status").filter({ hasText: "Verification failed" }),
        ).toContainText("Agent CLI didn’t pass.");
        // While the page streams in, React can briefly keep a hidden second copy of this text. A
        // role query skips hidden content.
        await page
          .getByRole("region", { name: "Verify setup" })
          .getByText("Last check details", { exact: true })
          .click();
        await expect(
          page
            .getByRole("list", { name: "Capability results" })
            .getByRole("listitem")
            .filter({ hasText: "Agent CLI" }),
        ).toContainText("Failed");
        await capture(page, info, "onboarding-blocked");
      });

      test("A failed route exposes a keyboard retry and focuses recovery", async ({
        page,
      }, info) => {
        await page.goto("/dev/copy-states");
        const retry = page.getByRole("button", { name: "Try again", exact: true });
        await expect(retry).toBeVisible();
        await capture(page, info, "route-recoverable-error");
        await retry.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("status").filter({ hasText: "Page loaded." })).toBeFocused();
      });
    });
  }
}
