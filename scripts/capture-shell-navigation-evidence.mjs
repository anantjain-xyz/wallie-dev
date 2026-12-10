/**
 * Captures review screenshots of the app-shell navigation footer.
 *
 * The compact ("Workspace pages") drawer omits the Shortcuts entry, while the
 * desktop rail keeps it. This script renders the hermetic /dev/pipeline-layout
 * fixture (no database or auth) and writes two PNGs into $WALLIE_EVIDENCE_DIR:
 * mobile-drawer.png (390x844, drawer open) and desktop-sidebar.png (1280x800).
 *
 * It is evidence tooling, so it never fails a validation run: a missing browser
 * or an unreachable dev server is reported in capture.json and exits 0.
 */
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const outDir = process.env.WALLIE_EVIDENCE_DIR;
const port = Number(process.env.EVIDENCE_CAPTURE_PORT ?? 3217);
const host = "127.0.0.1";
const origin = `http://${host}:${port}`;
const fixturePath = "/dev/pipeline-layout";
const notes = [];

function note(message) {
  notes.push(message);
  console.log(message);
}

function writeCaptureReport(status) {
  if (!outDir) return;
  writeFileSync(join(outDir, "capture.json"), JSON.stringify({ status, notes }, null, 2));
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
    writeCaptureReport("skipped");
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
      SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY ?? "evidence-local-secret",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => appendFileSync(join(outDir, "dev-server.log"), chunk));
  server.stderr.on("data", (chunk) => appendFileSync(join(outDir, "dev-server.log"), chunk));

  let browser;
  try {
    if (!(await waitForServer(90_000))) {
      note("The dev server never answered; skipping capture.");
      writeCaptureReport("skipped");
      return 0;
    }

    try {
      browser = await chromium.launch({ executablePath: chromiumExecutable() });
    } catch (error) {
      note(`No usable Chromium build: ${error.message.split("\n")[0]}`);
      writeCaptureReport("skipped");
      return 0;
    }

    const mobile = await browser.newPage({ viewport: { height: 844, width: 390 } });
    await mobile.goto(`${origin}${fixturePath}`, { waitUntil: "networkidle", timeout: 120_000 });
    await mobile.getByRole("button", { name: /Workspace navigation/u }).click();
    await mobile.getByRole("dialog", { name: "Workspace pages" }).waitFor({ timeout: 30_000 });
    const drawerShortcuts = await mobile.getByRole("button", { name: "Shortcuts" }).count();
    const apiDocs = mobile.getByRole("link", { name: "API docs (opens in a new tab)" });
    const apiDocsBox = await apiDocs.boundingBox();
    note(`drawer Shortcuts buttons: ${drawerShortcuts}`);
    note(`drawer API docs height: ${apiDocsBox?.height ?? 0}`);
    await mobile.screenshot({ path: join(outDir, "mobile-drawer.png") });

    const desktop = await browser.newPage({ viewport: { height: 800, width: 1280 } });
    await desktop.goto(`${origin}${fixturePath}`, { waitUntil: "networkidle", timeout: 120_000 });
    const railShortcuts = await desktop.getByRole("button", { name: "Shortcuts" }).count();
    note(`desktop rail Shortcuts buttons: ${railShortcuts}`);
    await desktop.screenshot({ path: join(outDir, "desktop-sidebar.png") });

    writeCaptureReport(
      drawerShortcuts === 0 && railShortcuts === 1 && (apiDocsBox?.height ?? 0) >= 43.5
        ? "captured"
        : "unexpected",
    );
    return 0;
  } catch (error) {
    note(`Capture failed: ${error.message.split("\n")[0]}`);
    writeCaptureReport("failed");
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
