import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentProvider, SandboxHandle } from "@/lib/sandbox/types";

import { probeSandboxCapabilities } from "./probe";

const AGENT_COMMANDS: Record<AgentProvider, string> = {
  "claude-code": "claude --version",
  codex: "codex --version",
  cursor: '"$cursor_bin" --version',
  opencode: "opencode --version",
  pi: "pi --version",
};
const REPORTED_COMMANDS = {
  git: "git --version",
  node: "node --version",
  packageManager: "for pm in",
} as const;

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("probeSandboxCapabilities output", () => {
  // Fix: 2e379914 (#117)
  it("reports what each version command printed, for every agent, although every command ends before its live log stream is read", async () => {
    const text = fc
      .string({ maxLength: 40, minLength: 1, unit: "grapheme" })
      .filter((value) => value.trim().length > 0);
    await fc.assert(
      fc.asyncProperty(
        fc.record({ agentCli: text, git: text, node: text, packageManager: text }),
        fc.constantFrom("stdout" as const, "stderr" as const),
        fc.boolean(),
        fc.constantFrom(...(Object.keys(AGENT_COMMANDS) as AgentProvider[])),
        async (printed, stream, captureFileReadable, agentProvider) => {
          const commands = { ...REPORTED_COMMANDS, agentCli: AGENT_COMMANDS[agentProvider] };
          const names = Object.keys(commands) as Array<keyof typeof commands>;
          const files = new Map<string, string>();
          const sandbox: SandboxHandle = {
            exec: async (_cmd, args) => {
              const script = args.at(-1) ?? "";
              const name = names.find((key) => script.includes(commands[key]));
              const output = {
                stderr: "",
                stdout: "",
                ...(name ? { [stream]: printed[name] } : {}),
              };
              for (const target of ["stdout", "stderr"] as const) {
                const path = script.match(new RegExp(`/tmp/\\S+\\.${target}`))?.[0];
                if (path && captureFileReadable) files.set(path, output[target]);
              }
              return {
                exitCode: Promise.resolve(0),
                kill: async () => undefined,
                // Forward-only: the command is over, so a new subscriber gets nothing.
                logs: async function* () {},
                output: async () => output,
              };
            },
            id: "sandbox-1",
            readFile: async (path) => files.get(path) ?? null,
            repoPath: "/repo",
            stop: async () => undefined,
            writeFile: async () => undefined,
          };

          const report = await probeSandboxCapabilities({ agentProvider, sandbox });

          for (const name of names) {
            expect(report[name]).toEqual({ detail: printed[name].trim(), ok: true });
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
