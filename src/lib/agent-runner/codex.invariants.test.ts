import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AGENT_EFFORT_LEVELS } from "@/lib/agent-config/contracts";
import { CODEX_CREDENTIAL_TYPES, type CodexCredentialType } from "@/lib/codex/contracts";
import { FakeSandbox } from "@/lib/sandbox/fake";
import type { SandboxExecHandle, SandboxExecOptions } from "@/lib/sandbox/types";

import { CodexRunner } from "./codex";
import {
  approvedMcp,
  codexCredential,
  codexCredentialOptions,
  collectEvents,
  findLaunch,
  sandboxAt,
  shellCommands,
  stdout,
  transport,
  type Transport,
} from "./runner-launch.fixtures";

const words = fc
  .array(fc.stringMatching(/^[a-z]{2,8}$/), { maxLength: 4, minLength: 1 })
  .map((parts) => parts.join(" "));
const credentialType = fc.constantFrom(...CODEX_CREDENTIAL_TYPES);

/** Runs Codex with a CLI that prints these lines and leaves this final output. */
async function runCodex(input: {
  exitCode: number;
  finalOutput: string | undefined;
  lines: readonly string[];
  split: Transport;
  type: CodexCredentialType;
}) {
  const sandbox = sandboxAt("/workspace");
  const { finalOutput } = input;
  sandbox.scriptExec(
    (call) => findLaunch([call], "codex") !== undefined,
    (call) => {
      const { argv } = findLaunch([call], "codex")!;
      if (finalOutput !== undefined) {
        sandbox.files.set(argv[argv.indexOf("--output-last-message") + 1], {
          data: Buffer.from(finalOutput),
        });
      }
      return stdout(input.lines, input.split);
    },
    { exitCode: input.exitCode },
  );
  const { error, events } = await collectEvents(
    new CodexRunner(codexCredentialOptions(codexCredential(input.type), false)),
    sandbox,
  );
  expect(error).toBeUndefined();
  return events;
}

type Line = { message?: string; usage?: { input: number; output: number }; wire: unknown };
const agentMessage: fc.Arbitrary<Line> = fc.oneof(
  words.map((text) => ({
    message: text,
    wire: { item: { id: "item-1", text, type: "agent_message" }, type: "item.completed" },
  })),
  fc.array(words, { maxLength: 3, minLength: 1 }).map((parts) => ({
    message: parts.join("\n"),
    wire: {
      item: { content: parts.map((text) => ({ text, type: "text" })), type: "agent_message" },
      type: "item.completed",
    },
  })),
);
const tokens = fc.record({ input: fc.nat(), output: fc.nat() });
const usageRecord: fc.Arbitrary<Line> = fc
  .tuple(tokens, fc.constantFrom("turn.completed", "result"))
  .map(([usage, type]) => ({
    usage,
    wire: { type, usage: { input_tokens: usage.input, output_tokens: usage.output } },
  }));
const bookkeeping: fc.Arbitrary<Line> = fc
  .oneof(
    fc.constantFrom(
      { thread_id: "thread-1", type: "thread.started" },
      { type: "turn.started" },
      { item: { id: "item-2", type: "reasoning" }, type: "item.completed" },
      { item: { id: "item-3", text: "partial", type: "agent_message" }, type: "item.updated" },
    ),
    fc
      .record({ detail: words, name: fc.stringMatching(/^[a-z]{3,8}\.[a-z]{3,8}$/) })
      .map(({ detail, name }) => ({ detail, type: `future.${name}` })),
    fc.constantFrom(null, 7, [1], {}),
  )
  .map((wire) => ({ wire }));
const failure = words.map((message) => ({ error: { message }, type: "turn.failed" }));

describe("the Codex event stream", () => {
  // Fix: 04a0d1c4 (#126)
  it("yields every agent message and usage record in order, whatever other event types surround them", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.oneof(agentMessage, usageRecord, bookkeeping), { maxLength: 8 }),
        transport,
        credentialType,
        async (stream, split, type) => {
          const events = await runCodex({
            exitCode: 0,
            finalOutput: "# Deliverable",
            lines: stream.map(({ wire }) => JSON.stringify(wire)),
            split,
            type,
          });
          expect(
            events.flatMap((event): unknown[] => {
              if (event.type === "progress") return [event.text];
              if (event.type !== "usage") return [];
              return [{ input: event.usage.inputTokens, output: event.usage.outputTokens }];
            }),
          ).toEqual(stream.flatMap(({ message, usage }) => message ?? usage ?? []));
        },
      ),
      { numRuns: 200 },
    );
  });

  // Fix: 2e83c3e8 (#614)
  it("is a completed task only with exit code 0, no failed turn and a final deliverable", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.oneof(agentMessage, usageRecord), { maxLength: 3 }),
        fc.option(failure, { nil: undefined }),
        fc.array(fc.oneof(agentMessage, usageRecord), { maxLength: 2 }),
        fc.constantFrom(0, 0, 0, 1, 137),
        fc.oneof(
          { arbitrary: words, weight: 4 },
          { arbitrary: fc.constantFrom(undefined, "", " \n"), weight: 1 },
        ),
        fc.tuple(transport, credentialType),
        async (before, failed, after, exitCode, finalOutput, [split, type]) => {
          const lines = [
            ...before.map(({ wire }) => wire),
            ...(failed ? [failed] : []),
            ...after.map(({ wire }) => wire),
          ].map((wire) => JSON.stringify(wire));
          const events = await runCodex({ exitCode, finalOutput, lines, split, type });
          const succeeded = exitCode === 0 && !failed && Boolean(finalOutput?.trim());

          expect(
            events.flatMap((event) =>
              event.type === "completion" && event.taskComplete ? [event.finalOutput] : [],
            ),
          ).toEqual(succeeded ? [finalOutput] : []);
          expect(events.some((event) => event.type === "error")).toBe(!succeeded);
        },
      ),
      { numRuns: 300 },
    );
  });
});

type Configuration = {
  effort?: (typeof AGENT_EFFORT_LEVELS)[number];
  kind: "personal" | "factory" | "replay";
  late: boolean;
  model: string;
  servers: number;
  type: CodexCredentialType;
};
const configuration: fc.Arbitrary<Configuration> = fc
  .record({
    effort: fc.option(fc.constantFrom(...AGENT_EFFORT_LEVELS), { nil: undefined }),
    kind: fc.constantFrom("personal" as const, "factory" as const, "replay" as const),
    late: fc.boolean(),
    model: fc.stringMatching(/^[a-z0-9.-]{1,16}$/),
    servers: fc.nat({ max: 3 }),
    type: credentialType,
  })
  .map((value) => ({
    ...value,
    servers: value.kind === "factory" ? value.servers : 0,
    // Factory bindings hold a platform key only.
    type: value.kind === "personal" ? value.type : "platform_api_key",
  }));

async function launchCodex(value: Configuration, repoPath = "/workspace") {
  const { effort, kind, late, model } = value;
  const sandbox = sandboxAt(repoPath);
  const runner = new CodexRunner(
    kind === "replay"
      ? {
          effort,
          executablePath: "/opt/codex",
          inferenceProviderId: "openai",
          isolatedBenchmark: true,
          model,
        }
      : { ...codexCredentialOptions(codexCredential(value.type), late), effort, model },
  );
  await collectEvents(runner, sandbox, kind === "factory" ? approvedMcp(value.servers) : {});
  const started = findLaunch(sandbox.calls, "codex");
  if (!started) throw new Error("Codex was not launched.");
  const valuesOf = (flag: string) =>
    started.argv.flatMap((word, index) => (word === flag ? [started.argv[index + 1]] : []));
  return { ...started, sandbox, valuesOf };
}

describe("the Codex command line", () => {
  // Fix: 9164bb9f (#139)
  it("turns off the inner sandbox and works in the sandbox's checkout for every configuration", async () => {
    await fc.assert(
      fc.asyncProperty(
        configuration,
        fc.constantFrom("/vercel/sandbox", "/home/user/wallie/repo", "/srv/a b"),
        async (value, repoPath) => {
          const { argv, valuesOf } = await launchCodex(value, repoPath);
          expect(valuesOf("--sandbox")).toEqual(["danger-full-access"]);
          expect(argv).toContain("--dangerously-bypass-approvals-and-sandbox");
          expect(valuesOf("--cd")).toEqual([repoPath]);
        },
      ),
    );
  });

  // Fix: 43b4c232 (#352)
  it("of a run that is not a replay ignores user configuration, connected apps and every MCP server except the approved ones", async () => {
    await fc.assert(
      fc.asyncProperty(
        configuration.filter(({ kind }) => kind !== "replay"),
        async (value) => {
          const { argv, valuesOf } = await launchCodex(value);
          expect(argv).toContain("--ignore-user-config");
          const servers = valuesOf("-c").filter((setting) => setting.startsWith("mcp_servers="));
          expect(servers).toHaveLength(1);
          expect([...servers[0].matchAll(/"(\w+)"=\{/g)].map(([, name]) => name)).toEqual(
            Array.from({ length: value.servers }, (_, index) => `wallie${index + 1}`),
          );
          expect(
            valuesOf("-c").includes("apps.github.enabled=false") ||
              valuesOf("--disable").includes("apps"),
          ).toBe(true);
        },
      ),
    );
  });

  // Fix: 036bc144 (#666)
  it("turns off plugins and tools installed by skills for every configuration", async () => {
    await fc.assert(
      fc.asyncProperty(configuration, async (value) => {
        const { valuesOf } = await launchCodex(value);
        const disabled = [
          ...valuesOf("--disable"),
          ...valuesOf("-c").flatMap(
            (setting) => /^features\.(\w+)=false$/.exec(setting)?.[1] ?? [],
          ),
        ];
        expect(disabled).toEqual(
          expect.arrayContaining(["plugins", "skill_mcp_dependency_install"]),
        );
      }),
    );
  });

  // Fix: 04a0d1c4 (#126)
  it.each(
    [
      ...CODEX_CREDENTIAL_TYPES.map((type) => ({ kind: "personal" as const, type })),
      { kind: "factory" as const, type: "platform_api_key" as const },
      { kind: "replay" as const, type: "platform_api_key" as const },
    ].flatMap(({ kind, type }) =>
      [true, false].map(
        (late) =>
          [kind, type, late ? "loaded late" : "known up front", { kind, late, type }] as const,
      ),
    ),
  )(
    "starts only after CODEX_HOME was created: %s run, %s %s",
    async (_kind, _type, _late, value) => {
      const { call, sandbox } = await launchCodex({ ...value, model: "gpt", servers: 0 });
      const setting = call.args.find((arg) => arg.startsWith("CODEX_HOME="));
      const home = call.opts.env?.CODEX_HOME ?? setting?.slice("CODEX_HOME=".length);
      expect(home).toMatch(/^\/tmp\/./);

      const commands = sandbox.calls
        .slice(0, sandbox.calls.indexOf(call) + 1)
        .flatMap(({ args, cmd }) =>
          cmd === "bash" || cmd === "sh" ? shellCommands(args.at(-1)!) : [[cmd, ...args]],
        );
      const firstUse = commands.findIndex(
        (command) => command.includes("codex") || command[0] === "env",
      );
      const created = commands
        .slice(0, firstUse < 0 ? undefined : firstUse)
        .filter(([program]) => program === "mkdir")
        .map((command) => command.at(-1));
      expect(created).toContain(home);
    },
  );
});

/** Runs the configuration check for real, with /etc redirected, and nothing else. */
class ConfigCheckSandbox extends FakeSandbox {
  constructor(
    override readonly repoPath: string,
    private readonly etcCodex: string,
  ) {
    super();
  }

  override async exec(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxExecHandle> {
    const handle = await super.exec(cmd, args, opts);
    if (cmd !== "sh") return handle;
    const { status } = spawnSync(
      cmd,
      args.map((arg) => (arg === "/etc/codex" ? this.etcCodex : arg)),
      { cwd: opts.cwd },
    );
    return { ...handle, exitCode: Promise.resolve(status ?? 1) };
  }
}

describe("Codex configuration found on the machine", () => {
  let base: string;
  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "wallie-codex-config-")));
  });
  afterAll(() => rmSync(base, { force: true, recursive: true }));

  const place = fc.oneof(
    fc.record({ file: fc.constant("config.toml"), where: fc.nat({ max: 3 }) }),
    fc.record({
      file: fc.constantFrom("config.toml", "managed_config.toml", "requirements.toml"),
      where: fc.constant("etc" as const),
    }),
  );
  const harmless = fc.record({
    file: fc.constantFrom("AGENTS.md", "prompts.md", "config.toml.bak"),
    where: fc.oneof(fc.nat({ max: 3 }), fc.constant("etc" as const)),
  });

  // Fix: 036bc144 (#666)
  it("in the checkout, any parent directory or /etc/codex stops the run before a credential is loaded", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(place, { nil: undefined }),
        fc.array(harmless, { maxLength: 2 }),
        fc.constantFrom("file", "dangling link", "directory"),
        async (config, others, form) => {
          const root = mkdtempSync(join(base, "run-"));
          const directories = [
            root,
            join(root, "work"),
            join(root, "work/team"),
            join(root, "work/team/repo"),
          ];
          mkdirSync(directories[3], { recursive: true });
          mkdirSync(join(root, "etc"));
          const pathOf = ({ file, where }: { file: string; where: number | "etc" }) =>
            where === "etc"
              ? join(root, "etc/codex", file)
              : join(directories[where], ".codex", file);
          for (const other of others) {
            mkdirSync(dirname(pathOf(other)), { recursive: true });
            writeFileSync(pathOf(other), "harmless");
          }
          if (config) {
            const path = pathOf(config);
            mkdirSync(dirname(path), { recursive: true });
            if (form === "file") writeFileSync(path, '[mcp_servers.other]\ncommand="tool"\n');
            else if (form === "directory") mkdirSync(path);
            else symlinkSync(join(root, "missing"), path);
          }

          const sandbox = new ConfigCheckSandbox(directories[3], join(root, "etc/codex"));
          let loads = 0;
          await collectEvents(
            new CodexRunner({
              loadCredential: async () => {
                loads += 1;
                return codexCredential("platform_api_key");
              },
            }),
            sandbox,
          );
          expect({ launched: Boolean(findLaunch(sandbox.calls, "codex")), loads }).toEqual(
            config ? { launched: false, loads: 0 } : { launched: true, loads: 1 },
          );
        },
      ),
      { numRuns: 60 },
    );
  });
});
