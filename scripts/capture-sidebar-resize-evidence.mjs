/**
 * Captures review evidence for the resizable desktop sidebar.
 *
 * Renders the hermetic /dev/bots/sidebar fixture (no database or auth) at
 * 1440x900, drags the rail's edge with a real mouse, and writes into
 * $WALLIE_EVIDENCE_DIR: default.png (264px), dragged.png (+100px), max.png
 * (dragged far right, 400px), min.png (dragged far left, 200px), reloaded.png
 * (after a reload), keyboard.png (ArrowRight then End, reset by double-click
 * afterwards), and sidebar-resize.json with every measured rail width,
 * including the width at DOMContentLoaded after the reload, before hydration.
 *
 * It is evidence tooling, so it never fails a validation run: a missing
 * browser or an unreachable dev server is reported in the JSON and exits 0.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const outDir = process.env.WALLIE_EVIDENCE_DIR;
const port = Number(process.env.EVIDENCE_CAPTURE_PORT ?? 3219);
const host = "127.0.0.1";
const origin = `http://${host}:${port}`;
const fixturePath = "/dev/bots/sidebar";
const report = {
  status: "pending",
  fixture: fixturePath,
  viewport: "1440x900",
  steps: [],
  notes: [],
};

function note(message) {
  report.notes.push(message);
  console.log(message);
}

function writeReport(status) {
  report.status = status;
  if (outDir) writeFileSync(join(outDir, "sidebar-resize.json"), JSON.stringify(report, null, 2));
}

function chromiumExecutable() {
  if (process.env.EVIDENCE_CHROMIUM_EXECUTABLE) return process.env.EVIDENCE_CHROMIUM_EXECUTABLE;
  const cache = join(homedir(), ".cache", "ms-playwright");
  try {
    for (const entry of readdirSync(cache)) {
      if (!entry.startsWith("chromium-")) continue;
      const candidate = join(cache, entry, "chrome-linux64", "chrome");
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function waitForServer(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}${fixturePath}`);
      if (response.ok) return true;
    } catch {
      // The dev server is still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function capture(page) {
  const rail = page.locator("[data-shell-rail]");
  const handle = page.getByRole("separator", { name: "Resize sidebar" });
  const measure = async () => ({
    railWidth: await rail.evaluate((element) => element.getBoundingClientRect().width),
    ariaValueNow: Number(await handle.getAttribute("aria-valuenow")),
    stored: await page.evaluate(() => window.localStorage.getItem("wallie:sidebar-width:v1")),
  });
  const shot = async (name, detail) => {
    // The Next.js dev indicator is not part of the product.
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: true });
    const step = { name, ...detail, ...(await measure()) };
    report.steps.push(step);
    note(`${name}: ${JSON.stringify(step)}`);
  };
  const drag = async (dx) => {
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + 40);
    // Past the handle, over the page: pointer capture keeps the drag.
    await page.mouse.move(x + dx, y + 80);
    await page.mouse.up();
    await page.waitForTimeout(100);
  };

  await page.goto(`${origin}${fixturePath}`, { waitUntil: "networkidle", timeout: 120_000 });
  await handle.waitFor({ timeout: 30_000 });
  await page.evaluate(() => document.fonts.ready);
  await shot("default", { action: "first visit" });

  await drag(100);
  await shot("dragged", { action: "drag +100px" });
  await drag(1000);
  await shot("max", { action: "drag +1000px" });
  await drag(-1000);
  await shot("min", { action: "drag -1000px" });
  await drag(120);
  const beforeReload = await measure();

  await page.reload({ waitUntil: "networkidle", timeout: 120_000 });
  await handle.waitFor({ timeout: 30_000 });
  const firstPaint = await page.evaluate(() => window.__railWidthAtDomContentLoaded ?? null);
  await shot("reloaded", { action: "drag +120px, then reload", beforeReload, firstPaint });

  await handle.focus();
  await page.keyboard.press("ArrowRight");
  const arrowRight = await measure();
  await page.keyboard.press("End");
  await shot("keyboard", { action: "focus, ArrowRight, End", arrowRight });

  await handle.dblclick();
  await page.waitForTimeout(100);
  report.steps.push({ name: "double-click", ...(await measure()) });

  const widths = Object.fromEntries(report.steps.map((step) => [step.name, step.railWidth]));
  const ok =
    widths.default === 264 &&
    widths.dragged === 364 &&
    widths.max === 400 &&
    widths.min === 200 &&
    beforeReload.railWidth === 320 &&
    widths.reloaded === 320 &&
    firstPaint === 320 &&
    arrowRight.railWidth === 336 &&
    widths.keyboard === 400 &&
    widths["double-click"] === 264 &&
    report.steps.at(-1).stored === null;
  return ok;
}

async function main() {
  if (!outDir) {
    note("WALLIE_EVIDENCE_DIR is unset; nothing to capture.");
    return 0;
  }
  mkdirSync(outDir, { recursive: true });

  let chromium;
  try {
    ({ chromium } = await import("@playwright/test"));
  } catch (error) {
    note(`playwright is unavailable: ${error.message}`);
    writeReport("skipped");
    return 0;
  }

  const server = spawn("pnpm", ["dev", "--hostname", host, "--port", String(port)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NEXT_PUBLIC_APP_URL: origin,
      NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "evidence-local-key",
      NEXT_TELEMETRY_DISABLED: "1",
      WALLIE_DEPLOY_ENV: process.env.WALLIE_DEPLOY_ENV?.trim() || "preview",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => appendFileSync(join(outDir, "dev-server.log"), chunk));
  server.stderr.on("data", (chunk) => appendFileSync(join(outDir, "dev-server.log"), chunk));

  let browser;
  try {
    if (!(await waitForServer(150_000))) {
      note("The dev server never answered; skipping capture.");
      writeReport("skipped");
      return 0;
    }

    try {
      browser = await chromium.launch({ executablePath: chromiumExecutable() });
    } catch (error) {
      note(`No usable Chromium build: ${error.message.split("\n")[0]}`);
      writeReport("skipped");
      return 0;
    }

    const context = await browser.newContext({
      colorScheme: "light",
      reducedMotion: "reduce",
      viewport: { height: 900, width: 1440 },
    });
    await context.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        const rail = document.querySelector("[data-shell-rail]");
        window.__railWidthAtDomContentLoaded = rail ? rail.getBoundingClientRect().width : null;
      });
    });
    writeReport((await capture(await context.newPage())) ? "captured" : "unexpected");
    return 0;
  } catch (error) {
    note(`Capture failed: ${error.message.split("\n")[0]}`);
    writeReport("failed");
    return 0;
  } finally {
    await browser?.close().catch(() => {});
    // The pnpm wrapper spawns the Next server, so signal the whole group.
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      server.kill("SIGTERM");
    }
  }
}

process.exit(await main());
