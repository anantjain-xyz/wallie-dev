#!/usr/bin/env node
// Screenshot routes of the local app for visual proof. Starts `next dev` with
// the placeholder Supabase configuration the Playwright suite uses, captures
// each route, then stops the whole server process group.
//
// Usage: node .claude/skills/ui-proof/capture.mjs [options] <route>...
//
//   --out <dir>        Output directory (default .wallie/proof, git-ignored).
//   --label <name>     File name prefix, e.g. before or after.
//   --viewport <WxH>   Viewport size (default 1440x900).
//   --mobile           Also capture a 390x844 viewport.
//   --dark             Capture with the dark color scheme.
//   --viewport-only    Capture the viewport instead of the full page.
//   --wait-for <css>   Wait for this selector on every route before capturing.
//   --base-url <url>   Use a server that is already running instead of starting one.
//   --port <n>         Port for the server this script starts (default: a free one).
//
// Routes are paths such as /dev/settings. The script runs in the checkout of
// the current directory, so it can capture a base-branch worktree unchanged.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

const READY_TIMEOUT_MS = 180_000;
const NAVIGATION_TIMEOUT_MS = 90_000;
const MOBILE = { width: 390, height: 844 };

function fail(message) {
  console.error(`ui-proof: ${message}`);
  process.exit(2);
}

function parseArguments(argv) {
  const options = {
    baseUrl: null,
    dark: false,
    fullPage: true,
    label: null,
    mobile: false,
    out: ".wallie/proof",
    port: null,
    routes: [],
    viewport: { width: 1440, height: 900 },
    waitFor: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) fail(`${argument} needs a value.`);
      index += 1;
      return next;
    };
    if (argument === "--out") options.out = value();
    else if (argument === "--label") options.label = value();
    else if (argument === "--base-url") options.baseUrl = value().replace(/\/+$/, "");
    else if (argument === "--wait-for") options.waitFor = value();
    else if (argument === "--mobile") options.mobile = true;
    else if (argument === "--dark") options.dark = true;
    else if (argument === "--viewport-only") options.fullPage = false;
    else if (argument === "--port") {
      options.port = Number(value());
      if (!Number.isInteger(options.port) || options.port < 1)
        fail("--port must be a port number.");
    } else if (argument === "--viewport") {
      const match = /^(\d+)x(\d+)$/.exec(value());
      if (!match) fail("--viewport must look like 1440x900.");
      options.viewport = { width: Number(match[1]), height: Number(match[2]) };
    } else if (argument.startsWith("--")) fail(`unknown option ${argument}.`);
    else options.routes.push(argument.startsWith("/") ? argument : `/${argument}`);
  }
  if (options.routes.length === 0) fail("give at least one route, e.g. /dev/settings.");
  return options;
}

// The cloud container ships its own Playwright with a matching Chromium, found
// through NODE_PATH. The repository pins a different Chromium build that the
// container cannot download, so prefer the container's and fall back to the
// repository's on machines that installed the pinned browser.
function loadChromium(root) {
  const candidates = [
    ["playwright", createRequire(import.meta.url)],
    ["@playwright/test", createRequire(join(root, "package.json"))],
  ];
  for (const [name, require] of candidates) {
    try {
      return require(name).chromium;
    } catch {
      // Try the next candidate.
    }
  }
  return fail("Playwright is not installed here. Run `pnpm install`.");
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

async function waitUntilReady(url, child, logPath) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      fail(
        `the dev server exited early (code ${child.exitCode}). Another \`next dev\` in this checkout is the usual cause. Log: ${logPath}`,
      );
    }
    try {
      await fetch(url, { signal: AbortSignal.timeout(5_000) });
      return;
    } catch {
      await new Promise((done) => setTimeout(done, 1_000));
    }
  }
  fail(
    `the dev server did not answer on ${url} within ${READY_TIMEOUT_MS / 1000} s. Log: ${logPath}`,
  );
}

async function startServer(root, outDirectory, requestedPort) {
  const port = requestedPort ?? (await freePort());
  const baseUrl = `http://localhost:${port}`;
  const logPath = join(outDirectory, "dev-server.log");
  const log = [];
  // Same placeholders as playwright.config.ts: fixture routes need a preview
  // deployment and never reach Supabase.
  const child = spawn("pnpm", ["dev", "--hostname", "localhost", "--port", String(port)], {
    cwd: root,
    detached: true,
    env: {
      ...process.env,
      NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL ?? baseUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
        process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "playwright-local-key",
      NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321",
      NEXT_TELEMETRY_DISABLED: "1",
      WALLIE_DEPLOY_ENV: process.env.WALLIE_DEPLOY_ENV?.trim() || "preview",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const record = (chunk) => {
    log.push(chunk.toString());
    writeFileSync(logPath, log.join(""));
  };
  child.stdout.on("data", record);
  child.stderr.on("data", record);

  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    // `pnpm dev` leaves `next-server` running when only its own pid is
    // signalled, so signal the process group this script created.
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      try {
        process.kill(-child.pid, signal);
      } catch {
        return;
      }
      spawnSync("sleep", ["1"]);
    }
  };
  process.on("exit", stop);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      stop();
      process.exit(130);
    });
  }

  await waitUntilReady(baseUrl, child, logPath);
  return { baseUrl, stop };
}

function fileName(route, options, variant) {
  const slug = route.replace(/^\/+|\/+$/g, "").replace(/[^a-zA-Z0-9]+/g, "-") || "home";
  return `${[options.label, slug, variant, options.dark ? "dark" : null].filter(Boolean).join("-")}.png`;
}

async function capture(browser, baseUrl, route, viewport, options, path) {
  const context = await browser.newContext({
    colorScheme: options.dark ? "dark" : "light",
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
    viewport,
  });
  try {
    const page = await context.newPage();
    const response = await page.goto(`${baseUrl}${route}`, {
      timeout: NAVIGATION_TIMEOUT_MS,
      waitUntil: "networkidle",
    });
    const status = response?.status() ?? 0;
    if (status >= 400) {
      throw new Error(
        `${route} answered ${status}. Fixture routes under /dev need WALLIE_DEPLOY_ENV=preview on the server.`,
      );
    }
    if (options.waitFor) await page.waitForSelector(options.waitFor, { timeout: 30_000 });
    // The Next.js dev indicator is not part of the product.
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ animations: "disabled", fullPage: options.fullPage, path });
  } finally {
    await context.close();
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const toplevel = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = toplevel.status === 0 ? toplevel.stdout.trim() : process.cwd();
  const outDirectory = resolve(root, options.out);
  mkdirSync(outDirectory, { recursive: true });

  const chromium = loadChromium(root);
  const server = options.baseUrl
    ? { baseUrl: options.baseUrl, stop: () => {} }
    : await startServer(root, outDirectory, options.port);
  const browser = await chromium.launch();
  const failures = [];
  try {
    const viewports = [["", options.viewport], ...(options.mobile ? [["mobile", MOBILE]] : [])];
    for (const route of options.routes) {
      for (const [variant, viewport] of viewports) {
        const path = join(outDirectory, fileName(route, options, variant));
        try {
          await capture(browser, server.baseUrl, route, viewport, options, path);
          console.log(path);
        } catch (error) {
          rmSync(path, { force: true });
          failures.push(
            `${route}${variant ? ` (${variant})` : ""}: ${String(error.message ?? error).split("\n")[0]}`,
          );
        }
      }
    }
  } finally {
    await browser.close();
    server.stop();
  }
  if (failures.length > 0) {
    console.error(`ui-proof: ${failures.length} capture(s) failed:\n- ${failures.join("\n- ")}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`ui-proof: ${String(error?.stack ?? error)}`);
  process.exit(1);
});
