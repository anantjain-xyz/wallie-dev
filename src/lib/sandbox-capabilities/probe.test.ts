import { describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";
import { probeSandboxCapabilities } from "@/lib/sandbox-capabilities/probe";

/** Makes the command whose script contains `matcher` print `stdout`. */
function scriptOutput(sandbox: FakeSandbox, matcher: string, stdout: string) {
  sandbox.scriptExec(
    (call) => call.args.join(" ").includes(matcher),
    [{ data: stdout, stream: "stdout" }],
  );
}

function scriptBaseSuccess(sandbox: FakeSandbox, agentCommand = "claude --version") {
  scriptOutput(sandbox, "git --version", "git version 2.45.0\n");
  scriptOutput(sandbox, "node --version", "v22.0.0\n");
  scriptOutput(sandbox, "for pm in", "npm 10.0.0\n");
  scriptOutput(sandbox, agentCommand, "1.0.0\n");
}

describe("probeSandboxCapabilities", () => {
  it("reports a fully screenshot-capable sandbox", async () => {
    const sandbox = new FakeSandbox();
    scriptBaseSuccess(sandbox);
    scriptOutput(sandbox, "require.resolve('playwright')", "1.56.0\n");
    scriptOutput(sandbox, "npx playwright install chromium", "chromium ready\n");
    scriptOutput(sandbox, "Wallie screenshot smoke", "screenshot ok\n");

    const report = await probeSandboxCapabilities({
      agentProvider: "claude-code",
      sandbox,
    });

    expect(report.git.ok).toBe(true);
    expect(report.agentCli.ok).toBe(true);
    expect(report.playwrightPackage.ok).toBe(true);
    expect(report.chromium.ok).toBe(true);
    expect(report.screenshotSmoke.ok).toBe(true);
    expect(
      sandbox.calls.some((call) =>
        call.args.join(" ").includes("Playwright screenshot smoke timed out after 60 seconds"),
      ),
    ).toBe(true);
  });

  it("reports Playwright as missing when bootstrap is disabled", async () => {
    const sandbox = new FakeSandbox();
    scriptBaseSuccess(sandbox);
    sandbox.scriptExec(
      (call) => call.args.join(" ").includes("require.resolve('playwright')"),
      [{ data: "missing\n", stream: "stderr" }],
      { exitCode: 1 },
    );

    const report = await probeSandboxCapabilities({
      agentProvider: "claude-code",
      bootstrapPlaywright: false,
      sandbox,
    });

    expect(report.playwrightPackage.ok).toBe(false);
    expect(report.chromium.detail).toMatch(/Skipped/);
    expect(report.screenshotSmoke.ok).toBe(false);
  });

  it("reports Codex external-sandbox command configuration without a model call", async () => {
    const sandbox = new FakeSandbox();
    scriptBaseSuccess(sandbox, "codex --version");

    const report = await probeSandboxCapabilities({
      agentProvider: "codex",
      bootstrapPlaywright: false,
      sandbox,
    });

    expect(report.agentCli.ok).toBe(true);
    expect(report.codexExternalSandbox).toEqual({
      detail: "Codex command uses Vercel Sandbox as the execution boundary.",
      ok: true,
    });
    expect(sandbox.calls.every((call) => !call.args.join(" ").includes("codex 'exec'"))).toBe(true);
  });

  it("allows the Chromium install and the screenshot smoke to succeed without output", async () => {
    const sandbox = new FakeSandbox();
    scriptBaseSuccess(sandbox);
    scriptOutput(sandbox, "require.resolve('playwright')", "1.56.0\n");
    sandbox.scriptExec(
      (call) => call.args.join(" ").includes("npx playwright install chromium"),
      [],
    );
    sandbox.scriptExec((call) => call.args.join(" ").includes("Wallie screenshot smoke"), []);

    const report = await probeSandboxCapabilities({
      agentProvider: "claude-code",
      sandbox,
    });

    expect(report.chromium).toEqual({
      detail: "Chromium install completed successfully.",
      ok: true,
    });
    expect(report.screenshotSmoke.ok).toBe(true);
    expect(report.screenshotSmoke.detail).toBe("Playwright screenshot smoke passed.");
  });

  it("normalizes expected Chromium fallback build warnings", async () => {
    const sandbox = new FakeSandbox();
    scriptBaseSuccess(sandbox);
    scriptOutput(sandbox, "require.resolve('playwright')", "1.60.0\n");
    sandbox.scriptExec(
      (call) => call.args.join(" ").includes("npx playwright install chromium"),
      [
        {
          data: [
            "BEWARE: your OS is not officially supported by Playwright; downloading fallback build for ubuntu24.04-x64.\n",
            "BEWARE: your OS is not officially supported by Playwright; downloading fallback build for ubuntu24.04-x64.\n",
          ].join(""),
          stream: "stdout",
        },
      ],
    );
    sandbox.scriptExec((call) => call.args.join(" ").includes("Wallie screenshot smoke"), []);

    const report = await probeSandboxCapabilities({
      agentProvider: "claude-code",
      sandbox,
    });

    expect(report.chromium).toEqual({
      detail: "Chromium install completed successfully using Playwright's fallback Linux build.",
      ok: true,
    });
  });

  it("treats exit-zero with empty output as failure", async () => {
    const sandbox = new FakeSandbox();

    const report = await probeSandboxCapabilities({
      agentProvider: "claude-code",
      bootstrapPlaywright: false,
      sandbox,
    });

    expect(report.git.ok).toBe(false);
    expect(report.git.detail).toBe("git not found");
    expect(report.node.ok).toBe(false);
    expect(report.node.detail).toBe("node not found");
    expect(report.packageManager.ok).toBe(false);
    expect(report.agentCli.ok).toBe(false);
  });

  it("bootstraps browser tooling independently of the repository's dependency graph", async () => {
    const sandbox = new FakeSandbox();
    scriptBaseSuccess(sandbox);
    sandbox.scriptExec(
      (call) => call.args.join(" ").includes("require.resolve('playwright')"),
      [{ data: "missing\n", stream: "stderr" }],
      { exitCode: 1 },
    );
    scriptOutput(sandbox, "npm install --prefix", "1.56.0\n");
    scriptOutput(sandbox, "/node_modules/.bin/playwright' install chromium", "chromium ready\n");
    scriptOutput(sandbox, "Wallie screenshot smoke", "screenshot ok\n");

    const report = await probeSandboxCapabilities({
      agentProvider: "claude-code",
      sandbox,
    });

    expect(report.playwrightPackage.ok).toBe(true);
    expect(report.screenshotSmoke.ok).toBe(true);
    const install = sandbox.calls.find((call) => call.args.join(" ").includes("npm install"));
    expect(install?.args.join(" ")).toContain(
      "npm install --prefix '/tmp/wallie-capability-playwright' --no-package-lock --no-save",
    );
    const smoke = sandbox.calls.find((call) =>
      call.args.join(" ").includes("Wallie screenshot smoke"),
    );
    expect(smoke?.opts.env).toEqual({
      NODE_PATH: "/tmp/wallie-capability-playwright/node_modules",
    });
  });
});
