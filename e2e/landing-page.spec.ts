import { expect, test } from "@playwright/test";

test("the shared skip link bypasses the mast and the tour links reach hosted sign-up", async ({
  page,
}) => {
  await page.goto("/");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  const main = page.getByRole("main");
  const startTour = main.getByRole("link", { name: "Start the tour" });
  const start = page.locator("#start");
  const hosted = start.getByRole("link", { name: "Sign up", exact: true });

  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/#main-content$/);
  await expect(main).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(startTour).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/#configure$/);
  await expect(page.locator("#configure")).toBeFocused();

  for (const [name, target] of [
    ["Configure", "configure"],
    ["Run", "run"],
    ["Improve", "improve"],
    ["Back to top", "top"],
  ]) {
    await page.getByRole("link", { name, exact: true }).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/#${target}$`));
    await expect(page.locator(`#${target}`)).toBeFocused();
  }

  await expect(page.getByRole("link", { name: "See setup options" })).toHaveCount(0);
  await expect(page.locator("#start")).toHaveAttribute("tabindex", "-1");

  await expect(
    main.getByRole("heading", { name: "Make your own software factory", exact: true }),
  ).toBeVisible();
  await expect(start.getByText("Use the hosted version, or self-host it.")).toBeVisible();
  await expect(start.getByRole("heading", { name: "Use wallie.dev" })).toBeVisible();
  await expect(start.getByRole("heading", { name: "Run it yourself" })).toBeVisible();
  await expect(start.getByText(/optional/i)).toHaveCount(0);
  await page.locator("#start").focus();
  await page.keyboard.press("Tab");
  await expect(hosted).toBeFocused();
  await expect(hosted).toHaveAccessibleDescription(
    "Sign up with your email, then connect your GitHub repository, sandbox and coding agent.",
  );
  await expect(start.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute(
    "href",
    "/login",
  );
  await expect(start.getByRole("link", { name: "Read the self-hosting guide" })).toHaveAttribute(
    "href",
    /docs\/deployment\/self-hosting\.md$/,
  );
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login\?mode=signup$/);
  await expect(page).toHaveTitle("Create your account · Wallie");
  await expect(page.getByRole("heading", { name: "Create your Wallie account" })).toBeVisible();
  await expect(page.getByLabel("Email address")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with email" })).toBeVisible();

  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in to Wallie" })).toBeVisible();
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page).toHaveURL(/\/login\?mode=signup$/);
});

test("the masthead offers sign in and sign up by keyboard", async ({ page }) => {
  await page.goto("/");
  const banner = page.getByRole("banner");
  await expect(page.getByRole("link", { name: "See setup options" })).toHaveCount(0);

  const signUp = banner.getByRole("link", { name: "Sign up" });
  await expect(signUp).toBeVisible();
  await expect(signUp).toHaveAttribute("href", "/login?mode=signup");
  await signUp.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login\?mode=signup$/);
  await expect(page.getByRole("heading", { name: "Create your Wallie account" })).toBeVisible();

  await page.goto("/");
  const signIn = banner.getByRole("link", { name: "Sign in" });
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveAttribute("href", "/login");

  await signIn.focus();
  await expect(signIn).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in to Wallie" })).toBeVisible();
  await expect(page.getByLabel("Email address")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send sign-in email" })).toBeVisible();

  await page.goto("/");
  await banner.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test("the masthead brand is the animated Wallie and returns to the top", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const brand = page.getByRole("banner").getByRole("link", { name: "Wallie, back to top" });
  const logo = brand.locator("svg[data-wallie]");
  await expect(logo).toBeVisible();
  await expect(logo).toHaveAttribute("data-wallie-mood", "hello");
  await expect(logo).toHaveAttribute("aria-hidden", "true");
  expect((await brand.boundingBox())?.height).toBeGreaterThanOrEqual(44);

  const first = await logo.innerHTML();
  await expect.poll(() => logo.innerHTML(), { timeout: 5_000 }).not.toBe(first);

  await expect(page.locator("footer svg[data-wallie]")).toHaveCount(1);
  await page.locator("footer").getByRole("link", { name: "Wallie, back to top" }).click();
  await expect(page).toHaveURL(/\/#top$/);
  await expect(page.locator("#top")).toBeFocused();
});

test("legacy tour fragments still land inside the corresponding chapters", async ({ page }) => {
  for (const [fragment, chapter] of [
    ["studio", "Configure"],
    ["line", "Run"],
  ]) {
    await page.goto(`/#${fragment}`);
    const target = page.locator(`#${fragment}`);
    await expect(target).toHaveText(new RegExp(chapter));
    await expect(target).toBeInViewport();
  }
});

test("the setup, the session tour and the Improve chapter are entirely local", async ({ page }) => {
  const requests: string[] = [];
  const loginRequests: string[] = [];
  let collecting = false;
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/login")) loginRequests.push(pathname);
    if (collecting) requests.push(pathname);
  });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  collecting = true;

  await page.getByRole("link", { name: "Start the tour" }).click();
  const configure = page.locator("#configure");
  await expect(configure.getByText("Published", { exact: true })).toBeVisible();
  await configure.getByText("Read the setup receipt").press("Enter");
  await expect(
    configure.getByText(/a current passing test for the exact saved draft/),
  ).toBeVisible();

  const line = page.getByRole("region", { name: "Add CSV export to the invoices page." });
  await line.getByRole("button", { name: "Build", exact: true }).click();
  await expect(
    line.getByRole("heading", { name: "Build starts after the plan is approved." }),
  ).toBeVisible();
  await line.getByRole("button", { name: "Go to Plan" }).press("Enter");
  await line.getByRole("button", { name: "Approve plan" }).click();
  await expect(line.getByRole("heading", { name: "It exports every invoice." })).toBeFocused();
  await expect(line.getByText("Export only the invoices I’ve filtered.")).toBeVisible();
  await line.getByRole("button", { name: "Request changes" }).click();
  await expect(line.getByRole("heading", { name: "Now it exports what you see." })).toBeFocused();
  await expect(line.getByText("rows = invoices.where(filters)")).toBeVisible();
  await line.getByRole("button", { name: "Approve Build v2" }).click();
  const dispatch = line.getByRole("button", { name: "Open Dispatch" });
  await expect(dispatch).toBeFocused();
  await dispatch.press("Enter");
  await expect(
    line.getByRole("heading", { name: "The change lands in a pull request." }),
  ).toBeFocused();
  await line.getByRole("button", { name: "Start over" }).click();
  await expect(line.getByRole("heading", { name: "An issue becomes a session." })).toBeFocused();

  await page
    .getByRole("navigation", { name: "Tour chapters" })
    .getByRole("link", { name: "Improve" })
    .press("Enter");
  const improve = page.locator("#improve");
  await expect(improve).toBeFocused();
  await expect(improve.getByRole("heading", { level: 2 })).toHaveText(
    "Every run should improve your factory.",
  );
  await expect(
    improve.getByRole("group", { name: "Runs that fail one check" }).getByRole("listitem"),
  ).toHaveText([/WEB-562/, /WEB-571/, /WEB-578/]);
  const bench = improve.getByRole("table", { name: "Benchmark" });
  await expect(bench.getByRole("columnheader")).toHaveText(["Task", "Current", "Proposed"]);
  await expect(bench.getByRole("row", { name: /Fixed task/ }).getByRole("cell")).toHaveText([
    "Fails",
    "Passes",
  ]);
  await expect(bench.getByRole("row", { name: /Regression check/ }).getByRole("cell")).toHaveText([
    "Passes",
    "Passes",
  ]);
  const adopted = improve.getByRole("table", { name: "Adopted Build prompt" });
  await expect(adopted.getByRole("row", { name: /WEB-585/ }).getByRole("cell")).toHaveText([
    "Current",
  ]);
  await expect(adopted.getByRole("row", { name: /WEB-590/ }).getByRole("cell")).toHaveText(["New"]);
  await expect(improve.getByRole("button")).toHaveCount(0);
  expect(loginRequests).toEqual([]);
  expect(requests).toEqual([]);
});

test("the narrow dark tour keeps the cutaway and the session usable with reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.clock.install();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Self-improving software factory",
  );
  await expect(
    page.getByRole("img", { name: "Cutaway drawing of the Wallie software factory" }),
  ).toBeInViewport({ ratio: 1 });
  for (const name of ["Sign in", "Sign up"]) {
    await expect(page.getByRole("banner").getByRole("link", { name })).toBeInViewport({
      ratio: 1,
    });
  }
  await expect(page.getByRole("main").locator("..")).toHaveCSS(
    "background-color",
    "rgb(25, 25, 25)",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  const line = page.getByRole("region", { name: "Add CSV export to the invoices page." });
  // The carrier rides the aria-hidden conveyor; the deck label also reads WEB-585.
  const carrier = line
    .locator('[aria-hidden="true"]')
    .getByText("WEB-585", { exact: true })
    .locator("..");
  const intake = line.getByRole("button", { name: "Intake", exact: true });
  const plan = line.getByRole("button", { name: "Plan", exact: true });
  const position = await carrier.evaluate((element) => getComputedStyle(element).transform);
  const logo = page.getByRole("banner").locator("svg[data-wallie]");
  await expect(logo).toBeInViewport();
  const pose = await logo.innerHTML();
  await page.clock.fastForward(20_000);
  await expect(carrier).toHaveCSS("transform", position);
  expect(await logo.innerHTML()).toBe(pose);

  await intake.press("ArrowRight");
  await expect(plan).toBeFocused();
  await expect(plan).toHaveAttribute("aria-pressed", "true");
  await expect(line.getByRole("heading", { name: "A plan for the export." })).toBeVisible();
  await expect(carrier).not.toHaveCSS("transform", position);
  await expect(carrier).toHaveCSS("transition-property", "none");
  expect(await carrier.evaluate((element) => element.getAnimations().length)).toBe(0);

  await page.emulateMedia({ forcedColors: "active" });
  await expect(plan).toBeVisible();
  await expect(plan).toBeFocused();

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test("an explicit app theme overrides the system on the signed-out route", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => {
    window.localStorage.setItem("wallie-theme", "light");
  });
  await page.goto("/");

  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.getByRole("main").locator("..")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
  const ticket = page.getByRole("region", { name: "Add CSV export to the invoices page." });
  // The deck label comes before the conveyor carrier, which also reads WEB-585.
  await expect(ticket.getByText("WEB-585", { exact: true }).first()).toHaveCSS(
    "color",
    "rgb(79, 70, 229)",
  );
});
