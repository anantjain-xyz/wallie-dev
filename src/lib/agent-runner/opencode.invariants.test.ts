import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import type { FactoryMcpManifest } from "@/lib/factory-mcp/manifest";
import { FakeSandbox, type FakeExecCall } from "@/lib/sandbox/fake";
import type { SandboxExecHandle, SandboxExecOptions } from "@/lib/sandbox/types";
import { OpenCodeRunner, parseOpenCodeLine, type OpenCodeRunnerAuth } from "./opencode";
import { harnessPath, isOpenCodeCatalogRefresh } from "./test-helpers";
import type { AgentEvent, AgentRunnerStartInput } from "./types";

const lowerAlphanumeric = [..."abcdefghijklmnopqrstuvwxyz0123456789"];
const slug = fc
  .tuple(
    fc.constantFrom(...lowerAlphanumeric),
    fc.string({ unit: fc.constantFrom(...lowerAlphanumeric, ".", "_", "-"), maxLength: 10 }),
    fc.constantFrom(...lowerAlphanumeric),
  )
  .map((parts) => parts.join(""));
const providerId = fc.oneof(
  { weight: 1, arbitrary: fc.constant("opencode") },
  { weight: 2, arbitrary: fc.constantFrom("opencode-go", "openrouter", "anthropic", "opencode.x") },
  { weight: 2, arbitrary: slug },
);
const modelId = fc.array(slug, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("/"));
const secret = fc
  .string({ unit: fc.constantFrom(..."ABCDEFGHJKLMNPQRSTUVWXYZ23456789"), minLength: 16 })
  .map((value) => `key-${value}`);

/** Authentication that satisfies whichever provider the model names. */
function authFor(provider: string, key = "key-SATISFIES-THE-PROVIDER"): OpenCodeRunnerAuth {
  return provider === "opencode"
    ? { credential: { secret: key } }
    : { providerCredentials: { [provider]: { secret: key } } };
}

const isShell = ({ cmd }: FakeExecCall) => cmd === "bash" || cmd === "sh";
const isCatalog = (call: FakeExecCall) =>
  isShell(call) && call.args.some((arg) => arg.includes("opencode models "));
const isLookup = (call: FakeExecCall) => isCatalog(call) && !isOpenCodeCatalogRefresh(call);
const isRun = (call: FakeExecCall) => isShell(call) && !isCatalog(call);

async function collect(
  runner: OpenCodeRunner,
  sandbox: FakeSandbox,
  input: Partial<AgentRunnerStartInput> = {},
): Promise<{ events: AgentEvent[]; error?: unknown }> {
  const events: AgentEvent[] = [];
  try {
    for await (const event of runner.start({
      sandbox,
      sessionId: "session",
      prompt: "task",
      ...input,
    }))
      events.push(event);
    return { events };
  } catch (error) {
    return { events, error };
  }
}

const errorMessages = (events: AgentEvent[]) =>
  events.flatMap((event) => (event.type === "error" ? [event.message] : []));

const jsonLines = (records: unknown[]) => [
  { stream: "stdout" as const, data: records.map((record) => JSON.stringify(record)).join("\n") },
];

type ServerShape = { auth: "none" | "bearer"; operations: string[] };
const mcpServers = fc.array(
  fc.record({
    auth: fc.constantFrom("none" as const, "bearer" as const),
    operations: fc.uniqueArray(fc.constantFrom("read_item", "list_items", "search"), {
      minLength: 1,
    }),
  }),
  { minLength: 1, maxLength: 3 },
);
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;

function mcpInput(servers: ServerShape[]): Partial<AgentRunnerStartInput> {
  const manifest: FactoryMcpManifest = {
    agentId: uuid(1),
    servers: servers.map(({ auth, operations }, index) => ({
      toolRevisionId: uuid(100 + index),
      serverId: uuid(200 + index),
      serverSlug: `server-${index}`,
      revisionNumber: 1,
      endpoint: `https://server-${index}.example.test/mcp`,
      operations,
      auth:
        auth === "none" ? { kind: "none" } : { kind: "bearer", secretBindingId: uuid(300 + index) },
    })),
  };
  return {
    scopedCredential: true,
    mcp: {
      manifest,
      loadCredentials: async () =>
        new Map(
          servers.flatMap(({ auth }, index) =>
            auth === "bearer" ? [[uuid(100 + index), `mcp-bearer-fixture-${index}`] as const] : [],
          ),
        ),
    },
  };
}

const REPLAY_MODEL = "openai/gpt-4.1-2025-04-14";

describe("OpenCode credentials", () => {
  // Fix: 37f627ba (#397)
  it("stores the provider's key under its own id, plus only the Zen key, or refuses, naming that provider", async () => {
    await fc.assert(
      fc.asyncProperty(
        providerId,
        modelId,
        fc.option(secret, { nil: undefined }),
        fc.dictionary(slug, secret, { maxKeys: 2, noNullPrototype: true }),
        fc.option(secret, { nil: undefined }),
        fc.boolean(),
        async (provider, model, zen, otherKeys, ownKey, late) => {
          const providerCredentials = Object.fromEntries(
            Object.entries({
              ...otherKeys,
              ...(provider !== "opencode" && ownKey ? { [provider]: ownKey } : {}),
            })
              .filter(([id]) => id !== "opencode" && (id !== provider || ownKey))
              .map(([id, value]) => [id, { secret: value }]),
          );
          const auth = { credential: zen ? { secret: zen } : null, providerCredentials };
          const expected = provider === "opencode" ? zen : ownKey;
          const sandbox = new FakeSandbox();
          let error: unknown;
          try {
            const reference = `${provider}/${model}`;
            const runner = new OpenCodeRunner(
              late
                ? { model: reference, loadAuth: async () => auth }
                : { model: reference, ...auth },
            );
            ({ error } = await collect(runner, sandbox));
          } catch (thrown) {
            error = thrown;
          }

          if (!expected) {
            expect(String(error)).toMatch(
              provider === "opencode" ? /OpenCode Zen API key/ : `provider "${provider}"`,
            );
            expect(sandbox.calls.some(isRun)).toBe(false);
            return;
          }
          expect(error).toBeUndefined();
          const stored = JSON.parse(
            (await sandbox.readFile(harnessPath(sandbox, "data/opencode/auth.json"))) ?? "",
          );
          expect(stored).toEqual({
            ...(zen ? { opencode: { type: "api", key: zen } } : {}),
            [provider]: { type: "api", key: expected },
          });
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("OpenCode error events", () => {
  // Fix: ffd228bd (#641)
  it("reports an error object without a message as one fixed text, never its contents", () => {
    const isBlank = (value: unknown) => typeof value !== "string" || !value.trim();
    const messageOf = (value: unknown) =>
      typeof value === "object" && value !== null
        ? Object.getOwnPropertyDescriptor(value, "message")?.value
        : undefined;
    const errorObject = fc
      .dictionary(
        fc.oneof(
          fc.constantFrom("name", "data", "metadata", "message", "headers", "responseBody"),
          fc.string({ maxLength: 8 }),
        ),
        fc.oneof(
          fc.jsonValue({ maxDepth: 2 }),
          fc.record({ message: fc.constantFrom("", "  ", null, 7), token: secret }),
          secret,
        ),
        { maxKeys: 6, noNullPrototype: true },
      )
      .filter((value) => isBlank(messageOf(value)) && isBlank(messageOf(value.data)));

    fc.assert(
      fc.property(errorObject, fc.boolean(), (error, nested) => {
        const line = JSON.stringify(
          nested ? { type: "error", error } : { type: "error", message: error },
        );
        expect(parseOpenCodeLine(line)?.events).toEqual([
          { type: "capture_gap", reason: "unsupported_event" },
          { type: "error", message: "OpenCode session failed." },
        ]);
      }),
      { numRuns: 300 },
    );
  });
});

/**
 * Runs the generated shell commands for real, with the machine-wide managed
 * paths redirected under `machineRoot` and the caller choosing the inherited environment.
 */
class LocalShellSandbox extends FakeSandbox {
  constructor(
    private readonly checkout: string,
    private readonly machineRoot: string,
    private readonly inherited: NodeJS.ProcessEnv,
  ) {
    super();
  }

  override async exec(
    cmd: string,
    args: string[],
    opts: SandboxExecOptions = {},
  ): Promise<SandboxExecHandle> {
    this.calls.push({ cmd, args, opts });
    const result = spawnSync(
      cmd,
      args.map((arg) =>
        arg
          .replaceAll("/etc/opencode", `${this.machineRoot}/etc/opencode`)
          .replaceAll("/Library/", `${this.machineRoot}/Library/`),
      ),
      {
        cwd: opts.cwd === "/tmp" ? "/tmp" : this.checkout,
        encoding: "utf8",
        env: { ...this.inherited, ...opts.env },
      },
    );
    return {
      logs: async function* () {
        yield { stream: "stdout" as const, data: result.stdout };
        yield { stream: "stderr" as const, data: result.stderr };
      },
      output: async () => ({ stdout: result.stdout, stderr: result.stderr }),
      exitCode: Promise.resolve(result.status ?? 1),
      kill: async () => undefined,
    };
  }

  override async writeFile(path: string, data: string | Buffer, opts: { mode?: number } = {}) {
    await super.writeFile(path, data, opts);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { mode: opts.mode });
  }
}

describe("OpenCode environment isolation", () => {
  // Fix: 34a24a89 (#668)
  it("keeps every OpenCode directory in the run directory and checks the actual user's managed preferences, whatever it inherits", async () => {
    const actualUser = userInfo().username;
    const environment = fc.record(
      {
        USER: fc.constantFrom("", "someone-else", actualUser),
        OPENCODE_TEST_HOME: fc.constant("elsewhere/test-home"),
        OPENCODE_TEST_MANAGED_CONFIG_DIR: fc.constant("elsewhere/test-managed"),
        TMPDIR: fc.constant("elsewhere/tmp"),
        XDG_CONFIG_HOME: fc.constant("elsewhere/xdg-config"),
        XDG_CACHE_HOME: fc.constant("elsewhere/xdg-cache"),
      },
      { requiredKeys: [] },
    );
    await fc.assert(
      fc.asyncProperty(
        environment,
        fc.constantFrom("none", "actual user", "another user"),
        fc.boolean(),
        async (inherited, managedFor, withMcp) => {
          const base = realpathSync(mkdtempSync(join(tmpdir(), "wallie-opencode-isolation-")));
          let runDirectory: string | undefined;
          try {
            const [bin, home, checkout, machine, seen] = [
              "bin",
              "home",
              "checkout",
              "machine",
              "seen",
            ].map((name) => join(base, name)) as [string, string, string, string, string];
            for (const path of [bin, home, checkout, machine, seen]) mkdirSync(path);
            // The stub records the environment each OpenCode process receives.
            writeFileSync(join(bin, "opencode"), `#!/bin/sh\nenv -0 > ${seen}/$1\n`);
            chmodSync(join(bin, "opencode"), 0o755);
            writeFileSync(join(home, ".bash_profile"), `export PATH="${bin}:$PATH"\n`);
            if (managedFor !== "none") {
              const owner = managedFor === "actual user" ? actualUser : "unrelated-user";
              const preferences = join(machine, "Library/Managed Preferences", owner);
              mkdirSync(preferences, { recursive: true });
              writeFileSync(join(preferences, "ai.opencode.managed.plist"), "managed");
            }
            const sandbox = new LocalShellSandbox(checkout, machine, {
              NODE_ENV: "test",
              PATH: `${bin}:${process.env.PATH}`,
              HOME: home,
              ...Object.fromEntries(
                Object.entries(inherited).map(([name, value]) => [
                  name,
                  value.startsWith("elsewhere/") ? join(base, value) : value,
                ]),
              ),
            });
            await collect(
              new OpenCodeRunner({ credential: { secret: "key-ZEN" }, model: "opencode/model" }),
              sandbox,
              withMcp ? mcpInput([{ auth: "none", operations: ["read_item"] }]) : {},
            );
            runDirectory = dirname(harnessPath(sandbox, "prompt.txt"));

            const launched = readdirSync(seen).sort();
            if (managedFor === "actual user") {
              expect(launched).toEqual([]);
              return;
            }
            expect(launched).toEqual(["models", "run"]);
            for (const command of launched) {
              const received = Object.fromEntries(
                readFileSync(join(seen, command), "utf8")
                  .split("\0")
                  .filter(Boolean)
                  .map((entry) => {
                    const equals = entry.indexOf("=");
                    return [entry.slice(0, equals), entry.slice(equals + 1)] as const;
                  }),
              );
              expect(received).not.toHaveProperty("OPENCODE_TEST_HOME");
              expect(received).not.toHaveProperty("OPENCODE_TEST_MANAGED_CONFIG_DIR");
              for (const name of [
                "HOME",
                "TMPDIR",
                "XDG_CONFIG_HOME",
                "XDG_DATA_HOME",
                "XDG_STATE_HOME",
                "XDG_CACHE_HOME",
                "OPENCODE_CONFIG",
                "OPENCODE_CONFIG_DIR",
              ]) {
                expect(`${name}=${received[name]}/`).toContain(`${name}=${runDirectory}/`);
              }
            }
          } finally {
            rmSync(base, { recursive: true, force: true });
            if (runDirectory && existsSync(runDirectory))
              rmSync(runDirectory, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 25, endOnFailure: true },
    );
  }, 60_000);
});

/** OpenCode's documented rule: the last matching pattern wins and this permission defaults to "ask". */
function externalDirectoryDecision(config: unknown, path: string): unknown {
  const { permission } = config as { permission?: { external_directory?: unknown } };
  const rule = permission?.external_directory;
  if (typeof rule !== "object" || rule === null) return rule ?? "ask";
  const directory = `${dirname(path)}/*`;
  return Object.entries(rule)
    .filter(([pattern]) =>
      new RegExp(
        `^${pattern
          .split("*")
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*")}$`,
      ).test(directory),
    )
    .reduce<unknown>((_, [, decision]) => decision, "ask");
}

async function writtenConfig(servers: ServerShape[] | null, provider: string): Promise<unknown> {
  const sandbox = new FakeSandbox();
  await collect(
    new OpenCodeRunner({ model: `${provider}/model`, ...authFor(provider) }),
    sandbox,
    servers ? mcpInput(servers) : {},
  );
  expect(sandbox.calls.some(isRun)).toBe(true);
  return JSON.parse(
    (await sandbox.readFile(harnessPath(sandbox, "config/opencode/opencode.json"))) ?? "",
  );
}

const pathSegments = fc.array(slug, { minLength: 1, maxLength: 4 }).map((parts) => parts.join("/"));

describe("OpenCode permissions", () => {
  // Fix: f801e1a0 (#972)
  it("allows every run file under /tmp in every config, with and without MCP servers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.option(mcpServers),
        providerId,
        fc.uniqueArray(pathSegments, { minLength: 1, maxLength: 4 }),
        async (servers, provider, files) => {
          const config = await writtenConfig(servers, provider);
          for (const file of files)
            expect(externalDirectoryDecision(config, `/tmp/${file}`)).toBe("allow");
        },
      ),
      { numRuns: 60 },
    );
  });

  // Fix: 54a0e99c (#1062)
  it("decides every directory outside the checkout without asking: allow in a run, deny in a replay", async () => {
    const outside = fc
      .tuple(
        fc.constantFrom("/", "/usr/", "/home/", "/root/.cache/", "/opt/", "/tmp/"),
        pathSegments,
      )
      .map((parts) => parts.join(""));
    await fc.assert(
      fc.asyncProperty(
        fc.option(mcpServers),
        providerId,
        fc.tuple(slug, fc.array(outside, { minLength: 1, maxLength: 5 })),
        async (servers, provider, [name, paths]) => {
          const config = await writtenConfig(servers, provider);
          const sandbox = new FakeSandbox();
          await collect(
            new OpenCodeRunner({
              isolatedBenchmark: true,
              executablePath: "/opt/opencode",
              model: REPLAY_MODEL,
            }),
            sandbox,
          );
          const replayConfig: unknown = JSON.parse(
            (await sandbox.readFile(harnessPath(sandbox, "config/opencode/opencode.json"))) ?? "",
          );
          // Always include one toolchain-style path so no case only samples /tmp.
          for (const path of [`/usr/lib/${name}/index.js`, ...paths]) {
            expect(externalDirectoryDecision(config, path)).toBe("allow");
            expect(externalDirectoryDecision(replayConfig, path)).toBe("deny");
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

describe("OpenCode unknown models", () => {
  // Fix: 4e9ee92a (#969)
  it("names a configured model the provider listing omits, and its alias when listed", async () => {
    await fc.assert(
      fc.asyncProperty(
        providerId,
        modelId,
        fc.uniqueArray(modelId, { maxLength: 4 }),
        fc.record({ listed: fc.boolean(), alias: fc.boolean(), exitCode: fc.constantFrom(0, 1) }),
        fc.array(fc.constantFrom("", "Refreshing models...", "unrelated-provider/some-model")),
        async (provider, model, others, { listed, alias, exitCode }, noise) => {
          const reference = `${provider}/${model}`;
          const listing = [
            ...others.filter((other) => other !== model).map((other) => `${provider}/${other}`),
            ...(alias ? [`${provider}/~${model}`] : []),
            ...(listed ? [reference] : []),
          ];
          const sandbox = new FakeSandbox();
          sandbox.scriptExec(
            isRun,
            jsonLines([{ type: "error", error: { name: "UnknownError", data: {} } }]),
            { exitCode },
          );
          sandbox.scriptExec(isLookup, [
            { stream: "stdout", data: [...noise, ...listing, ...noise].join("\n") },
          ]);
          const { events, error } = await collect(
            new OpenCodeRunner({ model: reference, ...authFor(provider) }),
            sandbox,
          );

          expect(error).toBeUndefined();
          const messages = errorMessages(events);
          expect(messages.length).toBeGreaterThan(0);
          expect(events.some((event) => event.type === "completion")).toBe(false);
          // An empty listing proves nothing about the model.
          const unknown = !listed && listing.length > 0;
          expect(messages.some((message) => message.includes(`"${reference}"`))).toBe(unknown);
          expect(messages.some((message) => message.includes(`"${provider}/~${model}"`))).toBe(
            unknown && alias,
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe("OpenCode rejected permissions", () => {
  const tokens = fc.record({ input: fc.nat(5_000), output: fc.nat(5_000) });
  const activity = fc.oneof(
    fc.record({ kind: fc.constant("tool" as const), failed: fc.boolean(), tokens }),
    fc.record({ kind: fc.constant("text" as const), tokens }),
    fc.record({ kind: fc.constant("rejected" as const), tokens }),
  );
  const rejection = "The user rejected permission to use this specific tool call.";

  // Fix: 54a0e99c (#1062)
  it("fails a run that ends on a rejected permission, naming it and keeping its usage", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(activity, { maxLength: 4 }),
        fc.option(activity, { freq: 2, nil: undefined }),
        slug,
        fc.boolean(),
        async (before, after, tool, finishesLastStep) => {
          const steps = [
            ...before,
            { kind: "rejected" as const, tokens: { input: 1, output: 1 } },
            ...(after ? [after] : []),
          ];
          const usage = { inputTokens: 0, outputTokens: 0 };
          let finished = 0;
          const records = steps.flatMap((step, index) => {
            const messageID = `message-${index}`;
            const isLast = index === steps.length - 1;
            const tail =
              isLast && step.kind === "rejected" && !finishesLastStep
                ? []
                : [
                    {
                      type: "step_finish",
                      part: {
                        messageID,
                        reason: step.kind === "text" ? "stop" : "tool-calls",
                        tokens: step.tokens,
                      },
                    },
                  ];
            if (tail.length) {
              finished += 1;
              usage.inputTokens += step.tokens.input;
              usage.outputTokens += step.tokens.output;
            }
            const failed = step.kind === "rejected" || (step.kind === "tool" && step.failed);
            const body =
              step.kind === "text"
                ? {
                    type: "text",
                    part: { id: `text-${index}`, messageID, text: `answer ${index}` },
                  }
                : {
                    type: "tool_use",
                    part: {
                      callID: `call-${index}`,
                      messageID,
                      tool: `${tool}-${index}`,
                      state: failed
                        ? {
                            status: "error",
                            input: {},
                            error: step.kind === "rejected" ? rejection : "Command failed.",
                          }
                        : { status: "completed", input: {}, output: "done" },
                    },
                  };
            return [{ type: "step_start", part: { messageID } }, body, ...tail];
          });
          const sandbox = new FakeSandbox();
          sandbox.scriptExec(isRun, jsonLines(records));
          const { events } = await collect(
            new OpenCodeRunner({ model: "opencode/model", ...authFor("opencode") }),
            sandbox,
          );

          const completions = events.filter((event) => event.type === "completion");
          const last = steps.length - 1;
          if (steps[last]?.kind === "rejected") {
            expect(errorMessages(events)).toEqual([expect.stringContaining(`"${tool}-${last}"`)]);
            expect(completions).toEqual(
              finished
                ? [
                    expect.objectContaining({
                      taskComplete: false,
                      usage: expect.objectContaining(usage),
                    }),
                  ]
                : [],
            );
          } else {
            expect(errorMessages(events)).toEqual([]);
            expect(completions).toEqual([expect.objectContaining({ taskComplete: true })]);
          }
        },
      ),
      { numRuns: 120 },
    );
  });
});

/**
 * After a generated number of microtasks the catalog refresh exits, or its
 * deadline passes while it still runs.
 */
class SlowCatalogSandbox extends FakeSandbox {
  readonly order: string[] = [];

  constructor(
    private readonly delay: number,
    private readonly refreshExit: number | "never",
    private readonly passDeadline: () => void,
  ) {
    super();
  }

  override async exec(cmd: string, args: string[], opts: SandboxExecOptions = {}) {
    const call = { cmd, args, opts };
    const handle = await super.exec(cmd, args, opts);
    if (cmd === "mkdir" || cmd === "rm") return handle;
    if (!isOpenCodeCatalogRefresh(call)) {
      this.order.push("agent");
      return handle;
    }
    const settle = async () => {
      for (let turn = 0; turn < this.delay; turn += 1) await Promise.resolve();
      if (this.refreshExit === "never") {
        this.passDeadline();
        return new Promise<number>(() => undefined);
      }
      this.order.push("refresh over");
      return this.refreshExit;
    };
    const kill = async () => {
      this.order.push("refresh over");
    };
    return { ...handle, exitCode: settle(), kill };
  }
}

describe("OpenCode model catalog", () => {
  // Fix: 771e3355 (#1088)
  it("refreshes the provider's catalog, until it exits or is stopped at its deadline, before every launch except a replay", async () => {
    await fc.assert(
      fc.asyncProperty(
        providerId,
        modelId,
        fc.constantFrom("run", "scoped", "mcp", "replay"),
        fc.nat(20),
        fc.constantFrom(0, 1, "never" as const),
        async (provider, model, mode, delay, refreshExit) => {
          const deadline = new AbortController();
          const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
          const sandbox = new SlowCatalogSandbox(delay, refreshExit, () => deadline.abort());
          try {
            await collect(
              mode === "replay"
                ? new OpenCodeRunner({
                    isolatedBenchmark: true,
                    executablePath: "/opt/opencode",
                    model: REPLAY_MODEL,
                  })
                : new OpenCodeRunner({ model: `${provider}/${model}`, ...authFor(provider) }),
              sandbox,
              mode === "mcp"
                ? mcpInput([{ auth: "none", operations: ["read_item"] }])
                : mode === "scoped"
                  ? { scopedCredential: true }
                  : {},
            );
          } finally {
            timeout.mockRestore();
          }
          expect(sandbox.order).toEqual(mode === "replay" ? ["agent"] : ["refresh over", "agent"]);
          if (mode === "replay") return;

          // The refresh is only useful for the same provider and the same cache.
          const refresh = sandbox.calls.find(isOpenCodeCatalogRefresh);
          const launch = sandbox.calls.find(isRun);
          expect(refresh?.args.at(-1)).toContain(`opencode models '${provider}' --refresh`);
          const cache = (call: FakeExecCall | undefined) =>
            call?.opts.env?.XDG_CACHE_HOME ??
            /XDG_CACHE_HOME=([^']+)'/.exec(call?.args.at(-1) ?? "")?.[1];
          expect(cache(refresh)).toBeTruthy();
          expect(cache(refresh)).toBe(cache(launch));
        },
      ),
      { numRuns: 80 },
    );
  });
});
