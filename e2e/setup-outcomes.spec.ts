import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { repository, verificationData, workspaceSecret } from "../src/features/onboarding/fixtures";
import { REPOSITORY_SETUP_PR_RESULT_HEADER } from "../src/lib/repo-onboarding/contracts";

const workspaceApi = "**/api/workspaces/workspace-1";

async function capture(page: Page, info: TestInfo, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.addStyleTag({ content: "nextjs-portal { display: none !important }" });
  await page.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });
}

for (const width of [1440, 390]) {
  test.describe(`${width}px setup outcomes`, () => {
    test.beforeEach(async ({ page, baseURL }) => {
      await page.setViewportSize({ width, height: 920 });
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(baseURL!).origin) return route.abort();
        if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: {} });
        return route.continue();
      });
    });

    test("identifies skills PR receipts and guards manual confirmation and repository edits", async ({
      page,
    }, info) => {
      let prepared = 0;
      let manualConfirmations = 0;
      await page.route(`${workspaceApi}/repositories/fern-web/onboarding`, (route) => {
        if (route.request().method() === "PATCH") {
          manualConfirmations++;
          return route.abort();
        }
        prepared++;
        return route.fulfill({
          headers: { [REPOSITORY_SETUP_PR_RESULT_HEADER]: prepared === 1 ? "created" : "existing" },
          json: {
            onboarding: {
              ...repository("fern-web").onboarding,
              status: "pr_open",
              setupPrNumber: 12,
              setupPrUrl: "https://github.com/acme/fern-web/pull/12",
            },
          },
        });
      });
      await page.goto("/dev/onboarding?state=repository", { waitUntil: "networkidle" });
      const row = page
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name: "acme/fern-web" }) });
      const manual = row.getByRole("button", { name: "Confirm manual installation" });
      await manual.click();
      const dialog = page.getByRole("alertdialog", { name: "Mark acme/fern-web ready?" });
      await expect(dialog).toHaveAccessibleDescription(/won’t check the files or merge/u);
      await capture(page, info, "manual-install-confirmation");
      await page.keyboard.press("Escape");
      await expect(manual).toBeFocused();
      expect(manualConfirmations).toBe(0);

      const prepare = row.getByRole("button", { name: "Prepare Wallie skills" });
      await prepare.click();
      await expect(page.getByText("Setup pull request opened. Review it in GitHub.")).toBeVisible();
      await expect(row.getByRole("link", { name: "Review setup pull request" })).toBeVisible();
      await prepare.click();
      await expect(
        page.getByText("Existing setup pull request is open. Review it in GitHub."),
      ).toBeVisible();
      expect(prepared).toBe(2);

      const build = page.getByRole("textbox", { name: "Build command" });
      await build.fill("pnpm docs:build");
      const analyze = page.getByRole("button", { name: "Analyze again" });
      await analyze.click();
      await expect(
        page.getByRole("alertdialog", { name: "Replace unsaved repository edits?" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(analyze).toBeFocused();

      const switchRepo = page.getByRole("button", { name: "Edit repository profile" });
      await switchRepo.click();
      await expect(
        page.getByRole("alertdialog", { name: "Change the setup repository?" }),
      ).toHaveAccessibleDescription(/clears progress.*Unsaved repository edits/u);
      await page.keyboard.press("Escape");
      await expect(switchRepo).toBeFocused();

      const back = page.getByRole("button", { name: "Back", exact: true });
      await back.click();
      await expect(
        page.getByRole("alertdialog", { name: "Discard unsaved changes?" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Keep editing" }).click();
      await expect(back).toBeFocused();
      await expect(build).toHaveValue("pnpm docs:build");
    });

    test("reserves the Linear key in Workspace secrets and sends operators to Linear", async ({
      page,
    }, info) => {
      const requests: string[] = [];
      await page.route("**/api/secrets", (route) => {
        const { key, workspaceId } = route.request().postDataJSON();
        requests.push(`${route.request().method()} ${key}`);
        return route.fulfill({ json: { secret: workspaceSecret(key, { workspaceId }) } });
      });
      await page.route("**/api/linear/test-connection?*", (route) => {
        requests.push(`${route.request().method()} test-connection`);
        return route.fulfill({ json: { ok: true } });
      });
      await page.route("**/api/secrets/LINEAR_API_KEY_BACKUP?*", (route) => {
        requests.push(`${route.request().method()} LINEAR_API_KEY_BACKUP`);
        return route.fulfill({ json: { deletedKey: "LINEAR_API_KEY_BACKUP" } });
      });

      await page.goto("/dev/settings?category=integrations&role=admin#workspace-secrets", {
        waitUntil: "networkidle",
      });
      const secrets = page.locator("#workspace-secrets");
      const name = secrets.getByLabel("Secret name");
      const value = secrets.getByLabel("Secret value");
      const save = secrets.getByRole("button", { name: "Save secret" });
      const link = secrets.getByRole("link", { name: "Integrations → Linear" });
      await name.fill("  lInEaR_aPi_KeY  ");
      await expect(name).toHaveAttribute("aria-invalid", "true");
      await expect(name).toHaveAccessibleDescription(/Save the Linear API key/u);
      await expect(link).toHaveAttribute("href", "#linear");
      await expect(save).toBeDisabled();
      await capture(page, info, "workspace-secrets-reserved-linear-key");

      await value.fill("fixture-only-value");
      await expect(save).toBeDisabled();
      expect(requests).toEqual([]);
      await link.click();
      await expect(page).toHaveURL((url) => url.hash === "#linear");
      const linear = page.locator("#linear");
      await expect(linear.getByRole("heading", { name: "Linear", exact: true })).toBeFocused();
      await expect(name).toHaveValue("  lInEaR_aPi_KeY  ");
      await expect(value).toHaveValue("fixture-only-value");
      expect(requests).toEqual([]);

      await linear.getByLabel("Linear API key", { exact: true }).fill("fixture-linear-key");
      await linear.getByRole("button", { name: "Save and test key" }).click();
      await expect(linear.getByText("Linear accepted the API key.")).toBeVisible();
      await expect(
        secrets.getByRole("button", { name: "Delete LINEAR_API_KEY", exact: true }),
      ).toHaveCount(0);
      expect(requests).toEqual(["POST LINEAR_API_KEY", "POST test-connection"]);

      await name.fill("  linear_api_key_backup  ");
      await expect(link).toHaveCount(0);
      await save.click();
      await expect(secrets.getByText("Saved LINEAR_API_KEY_BACKUP.")).toBeVisible();
      await expect(secrets.getByText("...value", { exact: true })).toBeVisible();
      await secrets.getByRole("button", { name: "Delete LINEAR_API_KEY_BACKUP" }).click();
      await page
        .getByRole("alertdialog", { name: "Delete LINEAR_API_KEY_BACKUP?" })
        .getByRole("button", { name: "Delete secret" })
        .click();
      await expect(
        secrets.getByRole("button", { name: "Delete LINEAR_API_KEY_BACKUP" }),
      ).toHaveCount(0);
      expect(requests).toEqual([
        "POST LINEAR_API_KEY",
        "POST test-connection",
        "POST LINEAR_API_KEY_BACKUP",
        "DELETE LINEAR_API_KEY_BACKUP",
      ]);
    });

    test("blocks a mixed Runtime batch and guards the handoff to Linear setup", async ({
      page,
    }, info) => {
      const keys: string[] = [];
      const steps: string[] = [];
      await page.route("**/api/secrets", (route) => {
        const { key } = route.request().postDataJSON();
        keys.push(key);
        return route.fulfill({ json: { secret: workspaceSecret(key) } });
      });
      await page.route(`${workspaceApi}/onboarding`, (route) => {
        const { step } = route.request().postDataJSON();
        steps.push(step);
        return route.fulfill({
          json: {
            kind: "onboarding-mutation",
            onboarding: { currentStep: step },
            updatedAt: new Date(0).toISOString(),
          },
        });
      });

      await page.goto("/dev/onboarding?state=runtime", { waitUntil: "networkidle" });
      await page
        .locator("summary")
        .filter({ hasText: "Repository environment variables" })
        .press("Enter");
      const add = page.getByRole("button", { name: "Add variable" });
      const names = page.getByLabel("New variable name");
      const values = page.getByLabel("New variable value");
      const save = page.getByRole("button", { name: "Save variables" });
      const handoff = page.getByRole("button", { name: "Go to Linear setup" });
      const dialog = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });

      await add.click();
      await names.first().fill("  docs_region  ");
      await values.first().fill("fixture-region");
      await add.click();
      await names.last().fill("  lInEaR_aPi_KeY  ");
      await values.last().fill("fixture-linear-key");
      await expect(names.last()).toHaveAccessibleDescription(/managed in the Linear step/u);
      await expect(save).toBeDisabled();
      expect(keys).toEqual([]);
      await save.scrollIntoViewIfNeeded();
      await capture(page, info, "runtime-reserved-linear-key");

      await handoff.click();
      await expect(dialog).toBeVisible();
      await capture(page, info, "runtime-linear-handoff-confirmation");
      await dialog.getByRole("button", { name: "Keep editing" }).click();
      await expect(handoff).toBeFocused();
      await expect(names.first()).toHaveValue("  docs_region  ");
      await expect(values.first()).toHaveValue("fixture-region");
      await expect(names.last()).toHaveValue("  lInEaR_aPi_KeY  ");
      await expect(values.last()).toHaveValue("fixture-linear-key");
      expect(keys).toEqual([]);
      expect(steps).toEqual([]);

      await page.getByRole("button", { name: "Remove variable row" }).last().click();
      await save.click();
      await expect(page.getByText("Saved 1 environment variable.")).toBeVisible();
      expect(keys).toEqual(["DOCS_REGION"]);

      await add.click();
      await names.last().fill("LINEAR_API_KEY");
      await expect(save).toBeDisabled();
      await handoff.click();
      await dialog.getByRole("button", { name: "Discard changes" }).click();
      await expect(page.getByRole("heading", { name: "Connect Linear (optional)" })).toBeFocused();
      await expect(page.getByLabel("Linear API key", { exact: true })).toBeVisible();
      await expect.poll(() => steps).toEqual(["linear"]);
      expect(keys).toEqual(["DOCS_REGION"]);
    });

    test("retests the saved Linear key without saving it twice", async ({ page }, info) => {
      const preview = workspaceSecret("LINEAR_API_KEY", { valuePreview: null });
      let saves = 0;
      let tests = 0;
      await page.route("**/api/secrets", (route) => {
        saves++;
        return route.fulfill({ json: { secret: preview } });
      });
      await page.route(`${workspaceApi}/onboarding`, (route) => {
        const data = verificationData();
        data.onboarding.currentStep = "linear";
        data.linearSecret = preview;
        return route.fulfill({ json: data });
      });
      await page.route("**/api/linear/test-connection?*", (route) => {
        tests++;
        return tests === 1
          ? route.fulfill({ status: 400, json: { error: "Provider details must not appear." } })
          : route.fulfill({ json: { ok: true } });
      });
      await page.goto("/dev/onboarding?state=linear", { waitUntil: "networkidle" });
      await page.getByLabel("Linear API key", { exact: true }).fill("lin_api_fixture_only");
      await page.getByRole("button", { name: "Save and test key" }).click();
      await expect(
        page.getByText(
          "Key saved, but Wallie couldn’t verify it with Linear. Check the key or test again.",
        ),
      ).toBeVisible();
      await expect(page.getByText("Provider details must not appear.")).toHaveCount(0);
      await capture(page, info, "linear-key-saved-test-failed");
      await expect(page.getByRole("button", { name: "Continue" })).toBeDisabled();
      await expect(
        page.getByText("Linear didn’t accept the key. Test it again or replace it to continue."),
      ).toBeVisible();
      await page.getByRole("button", { name: "Test key", exact: true }).click();
      await expect(page.getByText("Linear accepted the API key.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Replace key" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Continue" })).toBeEnabled();
      expect(saves).toBe(1);
      expect(tests).toBe(2);
    });

    test("retries only the remaining environment variable after a partial save", async ({
      page,
    }, info) => {
      const keys: string[] = [];
      await page.route("**/api/secrets", (route) => {
        const { key } = route.request().postDataJSON();
        keys.push(key);
        return keys.length === 2
          ? route.fulfill({ status: 400, json: { error: "Raw storage details." } })
          : route.fulfill({ json: { secret: workspaceSecret(key, { valuePreview: null }) } });
      });
      await page.goto("/dev/onboarding?state=runtime", { waitUntil: "networkidle" });
      const variables = page
        .locator("summary")
        .filter({ hasText: "Repository environment variables" });
      await variables.press("Enter");
      const add = page.getByRole("button", { name: "Add variable" });
      await add.click();
      await page.getByLabel("New variable name").last().fill("DOCS_REGION");
      await page.getByLabel("New variable value").last().fill("fixture-north");
      await add.click();
      const newName = page.getByLabel("New variable name").last();
      await newName.fill("docs_region");
      await page.getByLabel("New variable value").last().fill("fixture-preview");
      const save = page.getByRole("button", { name: "Save variables" });
      await save.click();
      await expect(
        page.getByText("Use each variable name once. Review the duplicate names before saving."),
      ).toBeVisible();
      await expect(page.getByLabel("New variable value").first()).toHaveValue("fixture-north");
      await expect(page.getByLabel("New variable value").last()).toHaveValue("fixture-preview");
      await variables.press("Enter");
      await expect(variables).toContainText("Unsaved changes");
      await variables.press("Enter");
      await expect(page.getByLabel("New variable value").last()).toHaveValue("fixture-preview");
      expect(keys).toEqual([]);
      await newName.fill("BUILD_TIER");
      await save.click();
      await expect(
        page.getByText("Saved 1 of 2 variables. Review the remaining rows and try again."),
      ).toBeVisible();
      await expect(page.getByLabel("New variable name")).toHaveValue("BUILD_TIER");
      await expect(page.getByLabel("New variable value")).toHaveValue("fixture-preview");
      await expect(page.getByLabel("Value for DOCS_REGION")).toHaveValue("");
      await expect(page.getByText("Raw storage details.")).toHaveCount(0);
      await save.scrollIntoViewIfNeeded();
      await capture(page, info, "variables-partial-save");
      await save.click();
      await expect(page.getByText("Saved 1 environment variable.")).toBeVisible();
      expect(keys).toEqual(["DOCS_REGION", "BUILD_TIER", "BUILD_TIER"]);
    });

    test("shows a returned completion blocker instead of opening a session", async ({
      page,
    }, info) => {
      await page.route(`${workspaceApi}/onboarding/complete`, (route) =>
        route.fulfill({
          status: 409,
          json: {
            kind: "onboarding-mutation-error",
            blockers: [{ id: "sandbox", label: "Raw provider detail." }],
          },
        }),
      );
      await page.goto("/dev/onboarding?state=finish", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Finish setup and open a new session" }).click();
      await expect(page.locator("main").getByRole("alert")).toHaveText(
        "Setup isn’t ready to finish; see the checks below.",
      );
      await expect(
        page.getByText("This check didn’t pass when you tried to finish setup.", { exact: false }),
      ).toBeVisible();
      await expect(page.getByText("Raw provider detail.")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Refresh checks" })).toBeEnabled();
      await expect(page).toHaveURL(/\/dev\/onboarding\?state=finish$/u);
      await capture(page, info, "finish-blocked-by-current-check");
    });
  });
}
