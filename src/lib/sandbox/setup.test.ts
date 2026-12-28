import { describe, expect, it, vi } from "vitest";

import { prepareSessionSandbox } from "./setup";
import type { AgentProvider, SandboxHandle } from "./types";

/** Prepares a sandbox whose commands all end with `result`; returns what it was asked to run. */
async function prepare({
  agentProvider = "codex",
  provider,
  repoAlreadyCloned,
  result = { exitCode: 0, stdout: "" },
}: Pick<Parameters<typeof prepareSessionSandbox>[0], "provider" | "repoAlreadyCloned"> & {
  agentProvider?: AgentProvider;
  result?: { exitCode: number; stdout: string };
}) {
  const exec = vi.fn<SandboxHandle["exec"]>(async () => ({
    exitCode: Promise.resolve(result.exitCode),
    kill: vi.fn(),
    logs: async function* () {},
    output: async () => ({ stderr: "", stdout: result.stdout }),
  }));
  await prepareSessionSandbox({
    handle: {
      exec,
      id: "sandbox-1",
      readFile: vi.fn(),
      repoPath: "/home/user/wallie/repo",
      stop: vi.fn(),
      writeFile: vi.fn(),
    },
    provider,
    repoAlreadyCloned,
    request: {
      agentProvider,
      baseBranch: "main",
      branch: "wallie/test",
      installationToken: "gh-secret",
      repoFullName: "acme/app",
      sessionId: "session-1",
    },
  });
  return { exec, setupScript: exec.mock.calls[0]?.[1]?.[1] ?? "" };
}

describe("prepareSessionSandbox", () => {
  it("bootstraps from an existing directory before creating the repository path", async () => {
    const { exec } = await prepare({ provider: "e2b", repoAlreadyCloned: false });

    expect(exec).toHaveBeenCalledWith(
      "bash",
      [
        "-lc",
        expect.stringMatching(
          /mkdir -p '\/home\/user\/wallie\/repo'[\s\S]*sudo swapon \/tmp\/wallie\.swap[\s\S]*sudo n 22/,
        ),
      ],
      expect.objectContaining({ cwd: "/tmp" }),
    );
  });

  it("adds the official GitHub CLI repository before installing gh on Vercel", async () => {
    const { setupScript } = await prepare({ provider: "vercel", repoAlreadyCloned: true });

    expect(setupScript).toContain("sudo dnf install -y dnf-plugins-core");
    expect(setupScript).toContain(
      "sudo dnf config-manager --add-repo https://cli.github.com/packages/rpm/gh-cli.repo",
    );
    expect(setupScript).toContain("sudo dnf install -y gh --repo gh-cli");
    expect(setupScript).not.toContain("sudo dnf install -y gh &&");
    expect(setupScript).toContain("gh --version >/dev/null");
  });

  it("installs OpenCode v1 for OpenCode sessions", async () => {
    const { setupScript } = await prepare({
      agentProvider: "opencode",
      provider: "vercel",
      repoAlreadyCloned: true,
    });

    expect(setupScript).toContain("npm install -g opencode-ai@1");
  });

  it("includes stdout when setup fails without useful stderr", async () => {
    await expect(
      prepare({
        provider: "e2b",
        repoAlreadyCloned: false,
        result: { exitCode: 1, stdout: "Node version is unsupported" },
      }),
    ).rejects.toThrow("stdout: Node version is unsupported");
  });

  it.each(["e2b", "daytona", "vercel"] as const)(
    "enables pnpm through Corepack when missing on %s sandboxes",
    async (provider) => {
      const { setupScript } = await prepare({
        agentProvider: "opencode",
        provider,
        repoAlreadyCloned: true,
      });

      expect(setupScript).toContain("command -v pnpm >/dev/null 2>&1");
      expect(setupScript).toContain('"$corepack_bin" enable pnpm');
      expect(setupScript).toContain('sudo env PATH="$PATH" "$corepack_bin" enable pnpm');
    },
  );
});
