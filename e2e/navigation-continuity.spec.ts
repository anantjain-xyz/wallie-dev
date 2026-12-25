import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { signIn } from "./helpers/auth";

declare global {
  interface Window {
    wallieEntrances: { id: string; loading: boolean }[];
    wallieNavTransitions: number;
  }
}

const releaseGates = new Set<() => void>();
test.afterEach(() => {
  for (const release of releaseGates) release();
  releaseGates.clear();
});

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  releaseGates.add(release);
  return { promise, release };
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.wallieEntrances = [];
    window.wallieNavTransitions = 0;
    const original = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<typeof original>) {
      window.wallieEntrances.push({
        id: this.id,
        loading: Boolean(this.querySelector("[data-route-loading]")),
      });
      return original.apply(this, args);
    };
    document.addEventListener("transitionrun", (event) => {
      if (
        event.target instanceof Element &&
        event.target.classList.contains("ui-shell-nav-indicator") &&
        event.propertyName === "transform"
      )
        window.wallieNavTransitions++;
    });
  });
});

for (const mobile of [false, true]) {
  test(`navigation marks the active route and reveals usable content (${mobile ? "mobile" : "desktop"})`, async ({
    page,
  }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "/w/acme-corp");
    const nav = page.getByRole("navigation", { name: "Workspace navigation" });
    const drawer = page.getByRole("dialog", { name: "Workspace pages" });
    const views = page.getByRole("navigation", { name: "Sessions views" });
    const listHref = await views.getByRole("link", { name: "List" }).getAttribute("href");
    const factoryId = new URL(listHref!, page.url()).searchParams.get("factory");
    expect(factoryId).toMatch(/^[a-f\d-]{36}$/u);
    await expect(views.locator('[aria-current="page"]')).toHaveText("Board");
    if (mobile) {
      const trigger = page.getByRole("button", { name: "Workspace navigation: Sessions" });
      await trigger.click();
      const sessions = drawer.getByRole("link", { name: "Sessions", exact: true });
      await expect(sessions).toHaveAttribute("aria-current", "page");
      await expect(sessions).toHaveAttribute("href", `/w/acme-corp?factory=${factoryId}`);
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    } else {
      await expect(nav).toHaveAttribute("data-indicator-animated", "true");
      await expect(nav.getByRole("link", { name: "Sessions", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
    }
    await views.getByRole("link", { name: "List" }).click();
    await expect(views.locator('[aria-current="page"]')).toHaveText("List");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.wallieEntrances.filter((call) => call.id === "main-content").length,
        ),
      )
      .toBe(1);
    expect(await page.evaluate(() => window.wallieEntrances.some((call) => call.loading))).toBe(
      false,
    );
    if (mobile) {
      const trigger = page.getByRole("button", { name: "Workspace navigation: Sessions" });
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await trigger.click();
      await expect(drawer.getByRole("link", { name: "Sessions", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    } else {
      await nav.getByRole("link", { name: "Inbox", exact: true }).click();
      await expect(nav.getByRole("link", { name: "Inbox", exact: true })).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect.poll(() => page.evaluate(() => window.wallieNavTransitions)).toBeGreaterThan(0);
      const active = nav.locator('[aria-current="page"]');
      await expect
        .poll(async () => {
          const pill = await nav.locator(".ui-shell-nav-indicator").boundingBox();
          const link = await active.boundingBox();
          return Math.abs((pill?.y ?? 0) - (link?.y ?? 100));
        })
        .toBeLessThan(1);
    }
    await mkdir(".wallie/screenshots", { recursive: true });
    await page.screenshot({
      path: `.wallie/screenshots/navigation-${mobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
    await page.goto("/dev/loading-continuity");
    await expect(page.getByRole("status", { name: "Loading sessions" })).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: `.wallie/screenshots/loading-${mobile ? "mobile" : "desktop"}.png`,
      fullPage: true,
    });
  });
}

test("mobile keyboard navigation reaches every destination and header action", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/w/acme-corp");
  const header = page.locator("[data-shell-header]");
  const views = page.getByRole("navigation", { name: "Sessions views" });
  await views.getByRole("link", { name: "List" }).press("Enter");
  await expect(views.locator('[aria-current="page"]')).toHaveText("List");
  const factoryId = new URL(page.url()).searchParams.get("factory");
  expect(factoryId).toMatch(/^[a-f\d-]{36}$/u);
  await expect(header.getByRole("combobox", { name: "Factory", exact: true })).toHaveCount(0);

  for (const [current, destination, href, path = href] of [
    ["Sessions", "Analytics", `/w/acme-corp/analytics?factory=${factoryId}`],
    ["Analytics", "Settings", "/w/acme-corp/settings"],
    ["Settings", "Sessions", `/w/acme-corp/sessions?factory=${factoryId}`],
  ]) {
    const trigger = header.getByRole("button", { name: `Workspace navigation: ${current}` });
    await trigger.focus();
    await trigger.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Workspace pages" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("link")).toHaveText([
      "Wallie",
      "Inbox",
      "Sessions",
      "Analytics",
      "Factory",
      "Settings",
    ]);
    const item = drawer.getByRole("link", { name: destination, exact: true });
    await expect(item).toHaveAttribute("href", href);
    for (let index = 0; index < (await drawer.getByRole("link").count()) + 2; index++) {
      if (await item.evaluate((link) => link === document.activeElement)) break;
      await page.keyboard.press("Tab");
      expect(await drawer.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    }
    await expect(item).toBeFocused();
    await item.press("Enter");
    await expect(page).toHaveURL(path);
    await expect(drawer).toBeHidden();

    const activeTrigger = header.getByRole("button", {
      name: `Workspace navigation: ${destination}`,
    });
    await activeTrigger.press("Enter");
    await expect(drawer.getByRole("link", { name: destination, exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.keyboard.press("Escape");
    await expect(activeTrigger).toBeFocused();
  }

  await views.getByRole("link", { name: "Board" }).press("Enter");
  await expect(views.locator('[aria-current="page"]')).toHaveText("Board");
  const create = header.getByRole("button", { name: "New session", exact: true });
  await create.focus();
  await expect(create).toBeFocused();
  await create.press("Enter");
  const dialog = page.getByRole("dialog", { name: "New session" });
  await expect(dialog).toBeVisible();
  await dialog.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(create).toBeFocused();
  await page.keyboard.press("Tab");
  const account = header.getByRole("button", { name: /^Account:/ });
  await expect(account).toBeFocused();
  // Phones have no theme button in the header; the account menu starts with it.
  // Two steps of System → Dark → Light bring this light-mode page back to light.
  const accountMenu = page.getByRole("menu", { name: "Account", exact: true });
  const theme = accountMenu.getByRole("menuitem", { name: /^Theme: / });
  for (const appliedTheme of ["dark", "light"]) {
    await account.press("Enter");
    await expect(theme).toBeFocused();
    await theme.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("data-theme", appliedTheme);
    await expect(account).toBeFocused();
  }
  await account.press("Enter");
  await expect(theme).toBeFocused();
  await theme.press("ArrowDown");
  await expect(accountMenu.getByRole("menuitem", { name: "Sign out everywhere" })).toBeFocused();
  await accountMenu.press("Escape");
  await expect(account).toBeFocused();

  const skip = page.getByRole("link", { name: "Skip to main content" });
  await skip.focus();
  await skip.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
});

test("desktop sidebar stays expanded and retains existing workbench, run and Settings links", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await signIn(page, "/w/acme-corp/sessions/1");
  const navigation = page.getByRole("navigation", { name: "Workspace navigation" });
  const sidebar = page.locator("[data-shell-rail]");
  const sessions = navigation.getByRole("link", { name: "Sessions", exact: true });
  const insights = navigation.getByRole("link", { name: "Analytics", exact: true });
  const main = page.getByRole("main");
  const artifact = main.getByRole("region", { name: "Artifact text", exact: true });
  await expect(artifact).toBeVisible();
  await expect(sidebar).toBeVisible();
  await expect(sidebar).not.toHaveAttribute("data-collapsed");
  await expect(page.getByRole("button", { name: "Collapse sidebar" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toHaveCount(0);
  await expect(sessions).toHaveAttribute("aria-current", "page");
  await expect(navigation.getByRole("link")).toHaveText([
    "Wallie",
    "Inbox",
    "Sessions",
    "Analytics",
    "Factory",
    "Settings",
  ]);
  await expect(navigation.getByRole("link", { name: "Factory", exact: true })).toHaveAttribute(
    "href",
    /^\/w\/acme-corp\/factory\?factory=[a-f\d-]{36}$/u,
  );
  await expect(navigation.getByRole("link", { name: "Benchmarks", exact: true })).toHaveCount(0);
  const width = await main.evaluate((element) => element.getBoundingClientRect().width);
  expect(width).toBeGreaterThanOrEqual(1080);
  await page.screenshot({
    path: info.outputPath("desktop-light-review-workbench.png"),
    fullPage: true,
  });

  // A destination lists its pages only while you are in it, and the rail has no
  // disclosure buttons: away from Factory and Analytics, both are one row.
  await expect(navigation.getByRole("button")).toHaveCount(0);
  await expect(navigation.getByRole("navigation")).toHaveCount(0);

  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(navigation).toBeHidden();
  await expect(page.getByRole("button", { name: "Workspace navigation: Sessions" })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });

  await expect(sessions).toBeVisible();
  await insights.click();
  const runs = page
    .getByRole("navigation", { name: "Analytics views" })
    .getByRole("link", { name: "Runs", exact: true });
  await runs.click();
  await expect(page.getByRole("heading", { name: "Runs", exact: true })).toBeVisible();
  await expect(insights).toHaveAttribute("aria-current", "page");
  await expect(runs).toHaveAttribute("aria-current", "page");
  await expect(main.getByRole("navigation", { name: /^(Activity|Runs) views$/u })).toHaveCount(0);
  const runLink = page
    .getByRole("table", { name: /^Runs/ })
    .getByRole("link", { name: /— .*?(?:attempt \d+|created )/u })
    .first();
  const runHref = await runLink.getAttribute("href");
  if (!runHref) throw new Error("The seeded run link is missing.");
  await page.goto(runHref);
  await expect(page).toHaveURL(/\/w\/acme-corp\/runs\/[a-f\d-]+(?:\?.*)?$/u);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(insights).toHaveAttribute("aria-current", "page");
  await expect(runs).toHaveAttribute("aria-current", "page");

  // An old Settings link forwards to the section's new home in the Workspace area.
  await page.goto("/w/acme-corp/settings?category=workspace#coding-agent");
  await expect(page).toHaveURL(/\/workspace\/integrations#runtime$/u);
  await expect(page.locator("#runtime")).toBeVisible();
});

test("dragging the sidebar's edge resizes it within its limits and keeps the width after a reload", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await signIn(page, "/w/acme-corp/sessions");
  const sidebar = page.locator("[data-shell-rail]");
  const handle = page.getByRole("separator", { name: "Resize sidebar" });
  const railWidth = () => sidebar.evaluate((element) => element.getBoundingClientRect().width);
  await expect(sidebar).toBeVisible();
  await expect(handle).toHaveAttribute("aria-valuenow", "264");
  expect(await railWidth()).toBe(264);

  const drag = async (dx: number) => {
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y);
    await page.mouse.move(x + dx, y);
    await page.mouse.up();
  };

  await drag(100);
  await expect(handle).toHaveAttribute("aria-valuenow", "364");
  expect(await railWidth()).toBe(364);
  await drag(1000);
  await expect(handle).toHaveAttribute("aria-valuenow", "400");
  await drag(-1000);
  await expect(handle).toHaveAttribute("aria-valuenow", "200");
  await drag(120);
  await expect(handle).toHaveAttribute("aria-valuenow", "320");

  // The first-paint script applies the saved width before the rail renders.
  await page.reload();
  await expect(sidebar).toBeVisible();
  expect(await railWidth()).toBe(320);

  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expect(handle).toHaveAttribute("aria-valuenow", "336");
  await page.keyboard.press("Home");
  await expect(handle).toHaveAttribute("aria-valuenow", "200");
  await handle.dblclick();
  await expect(handle).toHaveAttribute("aria-valuenow", "264");
  expect(await railWidth()).toBe(264);
});

test("filter changes combine immediately, retain results, and preserve an in-progress search edit", async ({
  page,
}) => {
  await signIn(page);
  const filtersGate = deferred();
  const searchGate = deferred();
  const queries: URL[] = [];
  await page.route("**/w/acme-corp/sessions?*", async (route) => {
    if (route.request().headers().rsc === "1") {
      const url = new URL(route.request().url());
      queries.push(url);
      await (url.searchParams.has("q") ? searchGate.promise : filtersGate.promise);
    }
    await route.continue();
  });
  const table = page.getByRole("table", { name: "Sessions", exact: true });
  await expect(
    table.getByText("Add SSO login via Google Workspace", { exact: true }),
  ).toBeVisible();
  const initialRows = await table.innerText();
  const archived = page.getByRole("radio", { name: /^Archived [1-9]\d*$/u });
  const sort = page.getByRole("combobox", { name: "Sort sessions", exact: true });
  const status = page.getByRole("status", { name: "Sessions search status", exact: true });
  await archived.click();
  await expect(archived).toHaveAttribute("aria-checked", "true");
  await expect(status).toHaveText("Updating…");
  await expect(table).toHaveText(initialRows, { useInnerText: true });
  await sort.click();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByRole("option", { name: "Oldest updated", exact: true }).click();
  await expect(sort).toHaveText("Oldest updated");
  await expect(table).toHaveText(initialRows, { useInnerText: true });
  await expect
    .poll(() =>
      queries.some(
        (url) =>
          url.searchParams.get("scope") === "archived" && url.searchParams.get("sort") === "oldest",
      ),
    )
    .toBe(true);
  filtersGate.release();
  await expect(page).toHaveURL(/scope=archived&sort=oldest/);

  const search = page.getByRole("searchbox");
  await search.fill("SSO");
  await expect(page.getByRole("button", { name: "Search", exact: true })).toBeEnabled();
  await search.press("Enter");
  await expect
    .poll(() =>
      queries.some(
        (url) =>
          url.searchParams.get("q") === "SSO" &&
          url.searchParams.get("scope") === "archived" &&
          url.searchParams.get("sort") === "oldest",
      ),
    )
    .toBe(true);
  await search.fill("SSO draft still being edited");
  await expect(status).toHaveText("Searching… Latest edits aren’t applied yet.");
  await page.screenshot({ path: ".wallie/screenshots/filter-updating.png", fullPage: true });
  searchGate.release();
  await expect(page).toHaveURL(/q=SSO/);
  await expect(status).toHaveText("Select Search or press Enter. Results for “SSO”");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("SSO draft still being edited");
  expect(await page.evaluate(() => window.wallieEntrances.length)).toBe(0);
  await page.getByRole("button", { name: "Reset filters", exact: true }).click();
  await expect(page).toHaveURL("/w/acme-corp/sessions");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await page.screenshot({ path: ".wallie/screenshots/filter-restored.png", fullPage: true });
});

test("both motion preferences suppress page movement", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, "/w/acme-corp");
  const views = page.getByRole("navigation", { name: "Sessions views" });
  await views.getByRole("link", { name: "List" }).click();
  await expect(views.locator('[aria-current="page"]')).toHaveText("List");
  expect(await page.evaluate(() => window.wallieEntrances.length)).toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    document.documentElement.dataset.reducedMotion = "reduce";
  });
  await views.getByRole("link", { name: "Board" }).click();
  await expect(views.locator('[aria-current="page"]')).toHaveText("Board");
  expect(await page.evaluate(() => window.wallieEntrances.length)).toBe(0);
});
