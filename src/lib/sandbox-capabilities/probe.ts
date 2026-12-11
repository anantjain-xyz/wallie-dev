import { randomUUID } from "node:crypto";

import {
  CODEX_EXTERNAL_SANDBOX_FLAG,
  CODEX_SANDBOX_MODE,
  codexExecArgs,
} from "@/lib/agent-runner/codex";
import { shellQuote } from "@/lib/sandbox/command";
import type { AgentProvider, SandboxHandle, SandboxProvider } from "@/lib/sandbox/types";
import { getSandboxProviderContract, providerLabel } from "@/lib/sandbox/provider-contract";
import type {
  SandboxCapabilityName,
  SandboxCapabilityReport,
  SandboxCapabilityResult,
} from "@/lib/sandbox-capabilities/contracts";

type CommandResult = {
  code: number;
  stderr: string;
  stdout: string;
};

type ResultOptions = {
  allowEmptySuccess?: boolean;
  emptySuccessDetail?: string;
  successDetail?: (output: string) => string | null;
};

const PLAYWRIGHT_TOOLS_PATH = "/tmp/wallie-capability-playwright";

const PLAYWRIGHT_SMOKE_SCRIPT = String.raw`
const { chromium } = require("playwright");
const deadline = setTimeout(() => {
  console.error("Playwright screenshot smoke timed out after 60 seconds.");
  process.exit(124);
}, 60_000);
(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  await page.setContent("<main style='font-family:sans-serif'><h1>Wallie screenshot smoke</h1></main>");
  await page.screenshot({ path: "/tmp/wallie-playwright-smoke.png", fullPage: true });
  await browser.close();
  clearTimeout(deadline);
})().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
`;

function agentCliCommand(provider: AgentProvider): string {
  switch (provider) {
    case "codex":
      return "command -v codex && codex --version";
    case "claude-code":
      return "command -v claude && claude --version";
    case "cursor":
      return 'cursor_bin="$(command -v cursor-agent || true)"; [ -n "$cursor_bin" ] || cursor_bin="$HOME/.local/bin/cursor-agent"; "$cursor_bin" --version';
    case "opencode":
      return "command -v opencode && opencode --version";
    case "pi":
      return "command -v pi && pi --version";
  }
}

async function run(
  sandbox: SandboxHandle,
  command: string,
  env?: Record<string, string>,
): Promise<CommandResult> {
  const captureId = randomUUID();
  const stdoutPath = `/tmp/wallie-capability-probe-${captureId}.stdout`;
  const stderrPath = `/tmp/wallie-capability-probe-${captureId}.stderr`;
  const wrappedCommand = [
    `stdout_path=${shellQuote(stdoutPath)}`,
    `stderr_path=${shellQuote(stderrPath)}`,
    "(",
    command,
    ') > "$stdout_path" 2> "$stderr_path"',
  ].join("\n");

  const proc = await sandbox.exec("bash", ["-lc", wrappedCommand], {
    cwd: sandbox.repoPath,
    ...(env ? { env } : {}),
  });
  const code = await proc.exitCode;
  const [capturedStdout, capturedStderr] = await Promise.all([
    sandbox.readFile(stdoutPath),
    sandbox.readFile(stderrPath),
  ]);

  let stdout = capturedStdout ?? "";
  let stderr = capturedStderr ?? "";
  let outputSource = "capture-file";
  if (capturedStdout === null && capturedStderr === null) {
    const fallback = await proc.output();
    stdout = fallback.stdout;
    stderr = fallback.stderr;
    outputSource = "sdk-output";
  }

  console.info("[sandbox-capability-probe]", {
    code,
    command: command.slice(0, 200),
    outputSource,
    sandboxId: sandbox.id,
    stderrLen: stderr.length,
    stdoutLen: stdout.length,
  });
  return { code, stderr, stdout };
}

function result(
  command: CommandResult,
  fallback: string,
  options: ResultOptions = {},
): SandboxCapabilityResult {
  const output = (command.stdout || command.stderr).trim().slice(0, 500);
  if (command.code === 0 && (output.length > 0 || options.allowEmptySuccess)) {
    const normalizedDetail = output ? (options.successDetail?.(output) ?? output) : null;
    return {
      detail:
        normalizedDetail ||
        options.emptySuccessDetail ||
        "Command completed successfully with no output.",
      ok: true,
    };
  }
  return { detail: output || fallback, ok: false };
}

async function record(
  report: Partial<SandboxCapabilityReport>,
  name: SandboxCapabilityName,
  command: Promise<CommandResult>,
  fallback: string,
  options?: ResultOptions,
) {
  report[name] = result(await command, fallback, options);
}

export async function probeSandboxCapabilities(input: {
  agentProvider: AgentProvider;
  bootstrapPlaywright?: boolean;
  sandbox: SandboxHandle;
  sandboxProvider?: SandboxProvider;
}): Promise<SandboxCapabilityReport> {
  const report: Partial<SandboxCapabilityReport> = {};
  const sandbox = input.sandbox;

  await record(report, "git", run(sandbox, "git --version"), "git not found");
  await record(report, "node", run(sandbox, "node --version"), "node not found");
  await record(
    report,
    "packageManager",
    run(
      sandbox,
      'for pm in pnpm npm yarn; do if command -v "$pm" >/dev/null 2>&1; then "$pm" --version | sed "s/^/$pm /"; exit 0; fi; done; exit 1',
    ),
    "no package manager found",
  );
  await record(
    report,
    "agentCli",
    run(sandbox, agentCliCommand(input.agentProvider)),
    "agent CLI not found",
  );
  if (input.agentProvider === "codex") {
    report.codexExternalSandbox = codexExternalSandboxResult(
      sandbox.repoPath,
      input.sandboxProvider,
    );
  }

  const playwrightCheck = await run(
    sandbox,
    "node -e \"require.resolve('playwright'); console.log(require('playwright/package.json').version)\"",
  );
  report.playwrightPackage = result(playwrightCheck, "playwright package not found");
  let playwrightEnv: Record<string, string> | undefined;
  let chromiumInstall = "npx playwright install chromium";

  if (!report.playwrightPackage.ok && input.bootstrapPlaywright !== false) {
    // Browser capability is independent of the repository's package graph.
    // Installing into a pnpm-managed checkout can crash npm's dependency resolver.
    playwrightEnv = { NODE_PATH: `${PLAYWRIGHT_TOOLS_PATH}/node_modules` };
    chromiumInstall = `${shellQuote(`${PLAYWRIGHT_TOOLS_PATH}/node_modules/.bin/playwright`)} install chromium`;
    const install = await run(
      sandbox,
      `npm install --prefix ${shellQuote(PLAYWRIGHT_TOOLS_PATH)} --no-package-lock --no-save playwright@^1.56.0 >/tmp/wallie-playwright-install.log 2>&1 && node -e "require.resolve('playwright'); console.log(require('playwright/package.json').version)"`,
      playwrightEnv,
    );
    report.playwrightPackage = result(install, "playwright bootstrap failed");
  }

  if (report.playwrightPackage.ok) {
    await record(
      report,
      "chromium",
      run(sandbox, chromiumInstall, playwrightEnv),
      "chromium install failed",
      {
        allowEmptySuccess: true,
        emptySuccessDetail: "Chromium install completed successfully.",
        successDetail: normalizeChromiumInstallSuccess,
      },
    );
    await record(
      report,
      "screenshotSmoke",
      run(sandbox, `node <<'NODE'\n${PLAYWRIGHT_SMOKE_SCRIPT}\nNODE`, playwrightEnv),
      "playwright screenshot smoke failed",
      {
        allowEmptySuccess: true,
        emptySuccessDetail: "Playwright screenshot smoke passed.",
      },
    );
  } else {
    report.chromium = { detail: "Skipped because Playwright package is unavailable.", ok: false };
    report.screenshotSmoke = {
      detail: "Skipped because Playwright package is unavailable.",
      ok: false,
    };
  }

  return report as SandboxCapabilityReport;
}

export function capabilityReportSucceeded(
  report: Partial<SandboxCapabilityReport>,
  provider: SandboxProvider,
  agentProvider: AgentProvider,
): boolean {
  const capabilityProbes = getSandboxProviderContract(provider).capabilityProbes;
  const required = [
    ...capabilityProbes.required,
    ...capabilityProbes.requiredByAgent[agentProvider],
  ];
  return required.every((name) => report[name]?.ok === true);
}

function codexExternalSandboxResult(
  sandboxRepoPath: string,
  provider?: SandboxProvider,
): SandboxCapabilityResult {
  const args = codexExecArgs("gpt-5.5", sandboxRepoPath);
  const usesExternalSandbox = args.includes(CODEX_EXTERNAL_SANDBOX_FLAG);
  const disablesInnerSandbox = args.some(
    (arg, index) => arg === "--sandbox" && args[index + 1] === CODEX_SANDBOX_MODE,
  );
  const usesSandboxRepo = args.some(
    (arg, index) => arg === "--cd" && args[index + 1] === sandboxRepoPath,
  );
  if (usesExternalSandbox && disablesInnerSandbox && usesSandboxRepo) {
    return {
      detail: `Codex command uses ${providerLabel(provider ?? "vercel")} as the execution boundary.`,
      ok: true,
    };
  }

  return {
    detail: `Codex command is missing external sandbox configuration: ${CODEX_EXTERNAL_SANDBOX_FLAG}, --sandbox ${CODEX_SANDBOX_MODE}, or --cd ${sandboxRepoPath}.`,
    ok: false,
  };
}

function normalizeChromiumInstallSuccess(output: string): string | null {
  if (
    output.includes("BEWARE: your OS is not officially supported by Playwright") &&
    output.includes("downloading fallback build")
  ) {
    return "Chromium install completed successfully using Playwright's fallback Linux build.";
  }
  return null;
}
