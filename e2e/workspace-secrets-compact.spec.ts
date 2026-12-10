import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";

import { workspaceSecret } from "../src/features/onboarding/fixtures";

const settingsPath = "/dev/settings?category=integrations&role=admin#workspace-secrets";
const pem =
  "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nfixture-only\n-----END PRIVATE KEY-----";

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  expect(rect).not.toBeNull();
  return rect!;
}

/** Height from the top of the name field to the bottom of the Save button row. */
async function formSpan(name: Locator, value: Locator, save: Locator) {
  const boxes = await Promise.all([box(name), box(value), box(save)]);
  const top = Math.min(...boxes.map((rect) => rect.y));
  const bottom = Math.max(...boxes.map((rect) => rect.y + rect.height));
  return { boxes, height: bottom - top };
}

async function screenshot(
  page: Page,
  info: TestInfo,
  name: string,
  scope: "page" | "section" = "section",
) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const file = `${name}.png`;
  const path = process.env.WALLIE_EVIDENCE_DIR
    ? join(process.env.WALLIE_EVIDENCE_DIR, file)
    : info.outputPath(file);
  const options = {
    animations: "disabled" as const,
    path,
    scale: "css" as const,
    style: "nextjs-portal { display: none !important; }",
  };
  const png =
    scope === "page"
      ? await page.screenshot({ ...options, fullPage: true })
      : await page.locator("#workspace-secrets").screenshot(options);
  expect(png.readUInt32BE(20)).toBeLessThanOrEqual(8000);
  expect(png.length).toBeLessThanOrEqual(2 * 1024 * 1024);
}

for (const width of [1440, 390]) {
  test(`${width}px workspace secrets add form is compact`, async ({ page, baseURL }, info) => {
    const desktop = width >= 640;
    await page.setViewportSize({ width, height: 920 });
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== new URL(baseURL!).origin) return route.abort();
      if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 503, json: {} });
      return route.continue();
    });
    const posts: { key: string; value: string }[] = [];
    await page.route("**/api/secrets", (route) => {
      const { key, value, workspaceId } = route.request().postDataJSON();
      posts.push({ key, value });
      return route.fulfill({ json: { secret: workspaceSecret(key, { workspaceId }) } });
    });

    await page.goto(settingsPath, { waitUntil: "networkidle" });
    const secrets = page.locator("#workspace-secrets");
    const name = secrets.getByLabel("Secret name");
    const value = secrets.getByLabel("Secret value");
    const save = secrets.getByRole("button", { name: "Save secret" });
    await expect(name).toHaveAttribute("placeholder", "SERVICE_API_KEY…");

    const idle = await formSpan(name, value, save);
    const [nameBox, valueBox, saveBox] = idle.boxes;
    console.log(`${width}px add form height: ${Math.round(idle.height)}px`);
    if (desktop) {
      expect(idle.height).toBeLessThanOrEqual(64);
      expect(Math.abs(nameBox.y - valueBox.y)).toBeLessThanOrEqual(4);
      expect(Math.abs(nameBox.y - saveBox.y)).toBeLessThanOrEqual(4);
      expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(valueBox.x);
      expect(valueBox.x + valueBox.width).toBeLessThanOrEqual(saveBox.x);
    } else {
      expect(nameBox.y + nameBox.height).toBeLessThanOrEqual(valueBox.y);
      expect(valueBox.y + valueBox.height).toBeLessThanOrEqual(saveBox.y);
      expect(idle.height).toBeLessThan(200);
    }
    await screenshot(page, info, `workspace-secrets-${width}-page`, "page");
    await screenshot(page, info, `workspace-secrets-${width}-idle`);

    await name.fill("  lInEaR_aPi_KeY  ");
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(name).toHaveAccessibleDescription(/Save the Linear API key/u);
    await expect(secrets.getByRole("link", { name: "Integrations → Linear" })).toHaveAttribute(
      "href",
      "#linear",
    );
    await expect(save).toBeDisabled();
    await name.press("Enter");
    expect(posts).toEqual([]);
    if (desktop) await screenshot(page, info, `workspace-secrets-${width}-reserved-key`);

    await value.fill(pem);
    const grown = await box(value);
    expect(grown.height).toBeGreaterThan(valueBox.height);
    expect(grown.height).toBeLessThanOrEqual(160 + 1);
    if (desktop) await screenshot(page, info, `workspace-secrets-${width}-multiline`);

    await name.fill("deploy_token");
    await name.press("Enter");
    await expect(secrets.getByText("Saved DEPLOY_TOKEN.")).toBeVisible();
    await expect(name).toHaveValue("");
    await expect(value).toHaveValue("");
    await expect(secrets.getByRole("button", { name: "Delete DEPLOY_TOKEN" })).toBeVisible();
    expect(posts).toEqual([{ key: "DEPLOY_TOKEN", value: pem }]);
    await screenshot(page, info, `workspace-secrets-${width}-saved`);
  });
}
