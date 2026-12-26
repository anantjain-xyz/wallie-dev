import { WALLIE_GITHUB_BOT_COMMIT_AUTHOR } from "./commit-author";
import { runBufferedSandboxCommand, shellQuote } from "./command";
import {
  assertValidSandboxCheckpoint,
  checkoutSandboxCheckpoint,
  SandboxCheckpointRecoveryError,
} from "./checkout";
import type { CreateSessionSandboxInput, SandboxHandle, SandboxProvider } from "./types";

const PLAYWRIGHT_SYSTEM_PACKAGES = [
  "alsa-lib",
  "atk",
  "at-spi2-atk",
  "cairo",
  "cups-libs",
  "gtk3",
  "libdrm",
  "libXcomposite",
  "libXdamage",
  "libXfixes",
  "libXrandr",
  "libxkbcommon",
  "mesa-libgbm",
  "nspr",
  "nss",
  "pango",
].join(" ");

const NODE_VERSION_CHECK =
  "node -e " +
  shellQuote(
    "const [major,minor]=process.versions.node.split('.').map(Number); if (major < 22 || (major === 22 && minor < 13)) process.exit(1)",
  );

/** The global Playwright version every session sandbox gets. Its range is repeated in BROWSER_CHECK. */
export const PLAYWRIGHT_PACKAGE = "playwright@^1.56.0";

// The timer and process.exit bound a launch or close that hangs; Playwright kills its browser on exit.
const BROWSER_CHECK_SCRIPT = `
setTimeout(() => process.exit(1), 20000);
const playwright = process.argv[1] + "/playwright";
const { version } = require(playwright + "/package.json");
if (!/^1\\.(5[6-9]|[6-9]\\d|\\d{3,})\\.\\d+$/.test(version)) process.exit(1);
require(playwright).chromium.launch({ headless: true })
  .then((browser) => browser.close())
  .then(() => process.exit(0), () => process.exit(1));
`;

/**
 * Succeeds only when the image already has the global Playwright and a Chromium that launches.
 * A launch also proves the system libraries. Without a global `playwright` it stops at `command -v`.
 */
export const BROWSER_CHECK = `(
    command -v playwright &&
    global_packages="$(npm root -g)" &&
    node -e ${shellQuote(BROWSER_CHECK_SCRIPT)} "$global_packages"
  ) >/dev/null 2>&1`;

export async function prepareSessionSandbox(input: {
  handle: SandboxHandle;
  provider: SandboxProvider;
  repoAlreadyCloned: boolean;
  request: CreateSessionSandboxInput;
}): Promise<void> {
  const { handle, provider, repoAlreadyCloned, request } = input;
  request.signal?.throwIfAborted();
  const mode = request.mode ?? { kind: "fresh-branch" as const };
  if (mode.kind === "checkpoint") {
    assertValidSandboxCheckpoint(mode);
    await initializeCheckpointRepository({ handle, repoAlreadyCloned, request });
    await checkoutSandboxCheckpoint({
      sandbox: handle,
      branch: request.branch,
      checkpoint: mode,
      signal: request.signal,
    });
    await runSetupScript(
      handle,
      [
        "set -euo pipefail",
        resolveMemoryBootstrap(provider),
        resolveNodeBootstrap(provider),
        resolveGitHubCliBootstrap(provider),
        resolveAgentCliInstall(request.agentProvider),
        resolveBrowserBootstrap(provider),
      ].join(" && "),
      request,
    );
    return;
  }
  const revision = mode.kind === "checkout-pr" ? mode.prBranch : request.baseBranch;
  const checkoutArgs =
    mode.kind === "fresh-branch"
      ? `checkout -B ${shellQuote(request.branch)}`
      : `checkout ${shellQuote(request.branch)}`;

  const script = [
    "set -euo pipefail",
    `mkdir -p ${shellQuote(handle.repoPath)}`,
    `printf "https://x-access-token:%s@github.com\\n" "$GH_TOKEN" > "$HOME/.git-credentials"`,
    `chmod 600 "$HOME/.git-credentials"`,
    `git config --global credential.helper store`,
    repoAlreadyCloned
      ? "true"
      : [
          `rmdir ${shellQuote(handle.repoPath)} 2>/dev/null || true`,
          `git clone --depth 1 --branch ${shellQuote(revision)} ${shellQuote(`https://github.com/${request.repoFullName}.git`)} ${shellQuote(handle.repoPath)}`,
        ].join(" && "),
    `git -C ${shellQuote(handle.repoPath)} config user.email ${shellQuote(WALLIE_GITHUB_BOT_COMMIT_AUTHOR.email)}`,
    `git -C ${shellQuote(handle.repoPath)} config user.name ${shellQuote(WALLIE_GITHUB_BOT_COMMIT_AUTHOR.name)}`,
    `git -C ${shellQuote(handle.repoPath)} ${checkoutArgs}`,
    resolveMemoryBootstrap(provider),
    resolveNodeBootstrap(provider),
    resolveGitHubCliBootstrap(provider),
    resolveAgentCliInstall(request.agentProvider),
    resolveBrowserBootstrap(provider),
  ].join(" && ");

  await runSetupScript(handle, script, request);
}

/** An empty checkout never resolves the repository's moving default branch. */
export async function initializeCheckpointRepository(input: {
  handle: SandboxHandle;
  repoAlreadyCloned: boolean;
  request: CreateSessionSandboxInput;
}): Promise<void> {
  const { handle, request } = input;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(request.repoFullName)) {
    throw new SandboxCheckpointRecoveryError("invalid_input");
  }
  request.signal?.throwIfAborted();
  const script = [
    "set -euo pipefail",
    `mkdir -p ${shellQuote(handle.repoPath)}`,
    `printf "https://x-access-token:%s@github.com\\n" "$GH_TOKEN" > "$HOME/.git-credentials"`,
    `chmod 600 "$HOME/.git-credentials"`,
    "git config --global credential.helper store",
    ...(input.repoAlreadyCloned
      ? []
      : [
          `git init -q ${shellQuote(handle.repoPath)}`,
          `git -C ${shellQuote(handle.repoPath)} remote add origin ${shellQuote(`https://github.com/${request.repoFullName}.git`)}`,
        ]),
    `git -C ${shellQuote(handle.repoPath)} config user.email ${shellQuote(WALLIE_GITHUB_BOT_COMMIT_AUTHOR.email)}`,
    `git -C ${shellQuote(handle.repoPath)} config user.name ${shellQuote(WALLIE_GITHUB_BOT_COMMIT_AUTHOR.name)}`,
  ].join(" && ");
  const { exitCode: code } = await runBufferedSandboxCommand(handle, "bash", ["-lc", script], {
    cwd: "/tmp",
    env: { CI: "1", GH_TOKEN: request.installationToken, GIT_TERMINAL_PROMPT: "0" },
    signal: request.signal,
  });
  request.signal?.throwIfAborted();
  if (code !== 0) throw new SandboxCheckpointRecoveryError("repository_setup_failed", code);
}

async function runSetupScript(
  handle: SandboxHandle,
  script: string,
  request: CreateSessionSandboxInput,
) {
  const { exitCode: code, ...output } = await runBufferedSandboxCommand(
    handle,
    "bash",
    ["-lc", script],
    {
      cwd: "/tmp",
      env: { CI: "1", GH_TOKEN: request.installationToken },
      signal: request.signal,
    },
  );
  request.signal?.throwIfAborted();
  if (code !== 0) {
    throw new Error(`Sandbox setup failed (exit ${code}): ${formatFailureOutput(output)}`);
  }
}

function resolveMemoryBootstrap(provider: SandboxProvider): string {
  if (provider !== "e2b") return "true";

  // E2B's standard base template has 512 MB of RAM. Chromium cannot reserve
  // V8's code range at that limit, even though Hobby accounts allow more
  // memory. A small swap file keeps the zero-config base template usable.
  return `(
    if ! swapon --show=NAME --noheadings 2>/dev/null | grep -Fxq '/tmp/wallie.swap'; then
      sudo fallocate -l 1G /tmp/wallie.swap &&
      sudo chmod 600 /tmp/wallie.swap &&
      sudo mkswap /tmp/wallie.swap >/dev/null &&
      sudo swapon /tmp/wallie.swap
    fi
  )`;
}

/** Provision the same Node runtime in a fresh utility sandbox without injecting credentials. */
export async function prepareUtilitySandboxNode(
  sandbox: SandboxHandle,
  provider: SandboxProvider,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { exitCode: code } = await runBufferedSandboxCommand(
    sandbox,
    "bash",
    ["--noprofile", "--norc", "-c", resolveNodeBootstrap(provider) + " >/dev/null 2>&1"],
    { cwd: "/tmp", env: { CI: "1", BASH_ENV: "/dev/null" }, signal },
  );
  signal.throwIfAborted();
  if (code !== 0) throw new Error("The utility sandbox could not prepare its Node runtime.");
}

const PNPM_BOOTSTRAP = `(
  command -v pnpm >/dev/null 2>&1 ||
  ! command -v corepack >/dev/null 2>&1 || (
    corepack_bin="$(command -v corepack)" &&
    (
      "$corepack_bin" enable pnpm 2>/dev/null ||
      (command -v sudo >/dev/null 2>&1 && sudo env PATH="$PATH" "$corepack_bin" enable pnpm)
    ) &&
    hash -r &&
    command -v pnpm >/dev/null 2>&1
  )
)`;

function resolveNodeBootstrap(provider: SandboxProvider): string {
  if (provider !== "e2b") return `(${NODE_VERSION_CHECK}) && ${PNPM_BOOTSTRAP}`;

  return `(
    ${NODE_VERSION_CHECK} || (
      if command -v sudo >/dev/null 2>&1; then
        sudo npm install -g n && sudo n 22
      else
        npm install -g n && n 22
      fi &&
      hash -r &&
      ${NODE_VERSION_CHECK}
    )
  ) && ${PNPM_BOOTSTRAP}`;
}

function resolveGitHubCliBootstrap(provider: SandboxProvider): string {
  const install =
    provider === "vercel"
      ? `(
        sudo dnf install -y dnf-plugins-core &&
        sudo dnf config-manager --add-repo https://cli.github.com/packages/rpm/gh-cli.repo &&
        sudo dnf install -y gh --repo gh-cli
      )`
      : `(
        if command -v sudo >/dev/null 2>&1; then
          sudo apt-get update && sudo apt-get install -y gh
        else
          apt-get update && apt-get install -y gh
        fi
      )`;

  return `(
    command -v gh >/dev/null 2>&1 || ${install}
  ) && gh --version >/dev/null`;
}

function formatFailureOutput(output: { stderr: string; stdout: string }): string {
  const details = [
    output.stderr.trim() ? `stderr: ${output.stderr.trim().slice(-500)}` : null,
    output.stdout.trim() ? `stdout: ${output.stdout.trim().slice(-500)}` : null,
  ].filter(Boolean);
  return details.join("\n") || "(no output)";
}

function resolveBrowserBootstrap(provider: SandboxProvider): string {
  if (provider === "vercel") {
    return `(
      sudo dnf install -y ${PLAYWRIGHT_SYSTEM_PACKAGES} &&
      npm install -g playwright@^1.56.0 &&
      playwright install chromium
    )`;
  }

  return `(
    ${BROWSER_CHECK} || (
      npm install -g ${PLAYWRIGHT_PACKAGE} &&
      if command -v sudo >/dev/null 2>&1; then sudo playwright install-deps chromium; else playwright install-deps chromium; fi &&
      playwright install chromium
    )
  )`;
}

function resolveAgentCliInstall(provider: CreateSessionSandboxInput["agentProvider"]): string {
  switch (provider) {
    case "codex":
      return "npm install -g @openai/codex";
    case "claude-code":
      return "npm install -g @anthropic-ai/claude-code";
    case "cursor":
      return 'curl -fsS https://cursor.com/install | bash && if [ -x "$HOME/.local/bin/cursor-agent" ]; then ln -sf "$HOME/.local/bin/cursor-agent" /usr/local/bin/cursor-agent 2>/dev/null || true; fi';
    case "opencode":
      return "npm install -g opencode-ai@1";
    case "pi":
      return "npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1";
  }
}
