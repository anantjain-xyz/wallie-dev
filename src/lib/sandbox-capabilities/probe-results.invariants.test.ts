import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SANDBOX_PROVIDER_IDS, type AgentProvider, type SandboxHandle } from "@/lib/sandbox/types";

import type { SandboxCapabilityName, SandboxCapabilityReport } from "./contracts";
import { capabilityReportSucceeded, probeSandboxCapabilities } from "./probe";

const AGENT_CLIS: Record<AgentProvider, string> = {
  "claude-code": "claude --version",
  codex: "codex --version",
  cursor: '"$cursor_bin" --version',
  opencode: "opencode --version",
  pi: "pi --version",
};
const AGENTS = Object.keys(AGENT_CLIS) as AgentProvider[];
const COMMANDS = [
  "git",
  "node",
  "packageManager",
  "agentCli",
  "playwrightCheck",
  "playwrightInstall",
  "chromium",
  "screenshotSmoke",
] as const;
type Command = (typeof COMMANDS)[number];

function identify(script: string): Command {
  if (script.includes("git --version")) return "git";
  if (script.includes("node --version")) return "node";
  if (script.includes("for pm in")) return "packageManager";
  if (Object.values(AGENT_CLIS).some((cli) => script.includes(cli))) return "agentCli";
  if (/\binstall\b.* playwright@/.test(script)) return "playwrightInstall";
  if (script.includes("install chromium")) return "chromium";
  if (script.includes("chromium.launch")) return "screenshotSmoke";
  if (script.includes("require.resolve('playwright')")) return "playwrightCheck";
  throw new Error(`The test does not know this probe command: ${script}`);
}

type Outcome = { code: number; stderr: string; stdout: string };
type Execution = { command: Command; cwd?: string; env?: Record<string, string>; script: string };

/** A sandbox whose commands end as told; `sdk` is what its SDK then reports they printed. */
function sandboxWith(
  outcomes: Record<Command, Outcome>,
  options: {
    repoPath?: string;
    sdk?: (printed: Outcome) => { stderr: string; stdout: string };
  } = {},
) {
  const executions: Execution[] = [];
  const files = new Map<string, string>();
  const captures: string[] = [];
  const sandbox: SandboxHandle = {
    exec: async (_cmd, args, execution) => {
      const script = args.at(-1) ?? "";
      const command = identify(script);
      const outcome = outcomes[command];
      executions.push({ command, cwd: execution?.cwd, env: execution?.env, script });
      for (const stream of ["stdout", "stderr"] as const) {
        const path = script.match(new RegExp(`'(/tmp/[^']+\\.${stream})'`))?.[1];
        if (!path) continue;
        captures.push(path);
        files.set(path, outcome[stream]);
      }
      return {
        exitCode: Promise.resolve(outcome.code),
        kill: async () => undefined,
        logs: async function* () {},
        output: async () => options.sdk?.(outcome) ?? outcome,
      };
    },
    id: "sandbox-1",
    readFile: async (path) => files.get(path) ?? null,
    repoPath: options.repoPath ?? "/repo",
    stop: async () => undefined,
    writeFile: async () => undefined,
  };
  return { captures, executions, sandbox };
}

const visible = fc.string({ maxLength: 30, minLength: 1 }).filter((value) => value.trim() !== "");
const outcomeOf = (code: fc.Arbitrary<number>, text: fc.Arbitrary<string>) =>
  fc
    .tuple(code, text, fc.boolean())
    .map(([exit, printed, onStderr]) =>
      onStderr
        ? { code: exit, stderr: printed, stdout: "" }
        : { code: exit, stderr: "", stdout: printed },
    );
const anyOutcome = outcomeOf(
  fc.oneof({ weight: 3, arbitrary: fc.constant(0) }, fc.constantFrom(1, 124, 127)),
  fc.oneof(
    { weight: 2, arbitrary: fc.constantFrom("", " ", "\n") },
    { weight: 3, arbitrary: visible },
  ),
);
const every = (outcome: fc.Arbitrary<Outcome>) =>
  fc.record(
    Object.fromEntries(COMMANDS.map((command) => [command, outcome])) as Record<
      Command,
      fc.Arbitrary<Outcome>
    >,
  );
const agentProvider = fc.constantFrom(...AGENTS);

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("probeSandboxCapabilities", () => {
  // Fix: 49448449 (#116)
  it("reports a tool as present only when its command exits 0 and prints something; only the Chromium install and the screenshot may succeed silently", async () => {
    await fc.assert(
      fc.asyncProperty(
        every(anyOutcome),
        agentProvider,
        fc.boolean(),
        async (outcomes, agent, bootstrap) => {
          const { sandbox } = sandboxWith(outcomes);
          const report = await probeSandboxCapabilities({
            agentProvider: agent,
            bootstrapPlaywright: bootstrap,
            sandbox,
          });
          const exits = (command: Command) => outcomes[command].code === 0;
          const proves = (command: Command) =>
            exits(command) && (outcomes[command].stdout + outcomes[command].stderr).trim() !== "";
          const playwright =
            proves("playwrightCheck") || (bootstrap && proves("playwrightInstall"));
          expect(
            Object.fromEntries(Object.entries(report).map(([name, entry]) => [name, entry.ok])),
          ).toEqual({
            agentCli: proves("agentCli"),
            chromium: playwright && exits("chromium"),
            git: proves("git"),
            node: proves("node"),
            packageManager: proves("packageManager"),
            playwrightPackage: playwright,
            screenshotSmoke: playwright && exits("screenshotSmoke"),
            ...(agent === "codex" ? { codexExternalSandbox: true } : {}),
          });
        },
      ),
    );
  });

  // Fix: f163957d (#119)
  it("judges each command by the files it alone wrote, however much of its output the SDK lost", async () => {
    await fc.assert(
      fc.asyncProperty(
        every(outcomeOf(fc.constantFrom(0, 1), visible)),
        agentProvider,
        fc.double({ max: 0.9, min: 0, noNaN: true }),
        async (outcomes, agent, kept) => {
          const lose = (text: string) => text.slice(0, Math.floor(text.length * kept));
          const { captures, sandbox } = sandboxWith(outcomes, {
            sdk: ({ stderr, stdout }) => ({ stderr: lose(stderr), stdout: lose(stdout) }),
          });
          const report = await probeSandboxCapabilities({ agentProvider: agent, sandbox });
          for (const name of ["git", "node", "packageManager", "agentCli"] as const) {
            const { code, stderr, stdout } = outcomes[name];
            expect(report[name]).toEqual({ detail: (stdout + stderr).trim(), ok: code === 0 });
          }
          expect(new Set(captures).size).toBe(captures.length);
        },
      ),
    );
  });

  // Fix: 713e139a (#564)
  it("installs packages only into a directory outside the repository checkout, whatever the commands return", async () => {
    let installs = 0;
    await fc.assert(
      fc.asyncProperty(
        every(anyOutcome),
        agentProvider,
        fc.constantFrom("/vercel/sandbox", "/home/user/repo", "/workspace/app", "/tmp/repo"),
        async (outcomes, agent, repoPath) => {
          const { executions, sandbox } = sandboxWith(outcomes, { repoPath });
          await probeSandboxCapabilities({ agentProvider: agent, sandbox });
          for (const { cwd, script } of executions) {
            for (const [, options] of script.matchAll(
              /\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|ci|add)\b([^\n>&;]*)/g,
            )) {
              installs += 1;
              const prefix = options.match(/--prefix[ =]'?([^\s']+)/)?.[1];
              const target = `${prefix ?? cwd ?? repoPath}/`;
              expect(target.startsWith("/") && !target.startsWith(`${repoPath}/`), script).toBe(
                true,
              );
            }
          }
        },
      ),
    );
    expect(installs).toBeGreaterThan(0);
  });
});

describe("capabilityReportSucceeded", () => {
  // Fix: 66e300de (#312)
  it("depends only on the seven common probes, plus the external sandbox probe for Codex, for every provider, agent and report", () => {
    const common: SandboxCapabilityName[] = [
      "git",
      "node",
      "packageManager",
      "agentCli",
      "playwrightPackage",
      "chromium",
      "screenshotSmoke",
    ];
    const names = [...common, "codexExternalSandbox" as const];
    const states = [{ detail: null, ok: true }, { detail: null, ok: false }, undefined];
    const wrong: unknown[] = [];
    for (let index = 0; index < states.length ** names.length; index += 1) {
      const report: Partial<SandboxCapabilityReport> = {};
      names.forEach((name, digit) => {
        const state = states[Math.floor(index / states.length ** digit) % states.length];
        if (state) report[name] = state;
      });
      for (const provider of SANDBOX_PROVIDER_IDS) {
        for (const agent of AGENTS) {
          const expected = (agent === "codex" ? names : common).every((name) => report[name]?.ok);
          if (capabilityReportSucceeded(report, provider, agent) !== expected) {
            wrong.push({ agent, expected, provider, report });
          }
        }
      }
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});
