import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { CodexCredential } from "@/lib/codex/contracts";
import { BENCHMARK_INFERENCE_PROVIDERS } from "@/lib/factory-benchmarks/inference-providers";
import { shellQuote } from "@/lib/sandbox/command";
import { FakeSandbox } from "@/lib/sandbox/fake";
import type { AgentEvent, AgentRunnerStartInput } from "./types";
import { harnessPath, runnerCalls } from "./test-helpers";

import {
  CODEX_EXTERNAL_SANDBOX_FLAG,
  CODEX_SANDBOX_MODE,
  CodexRunner,
  codexExecArgs,
  parseCodexStreamLine,
} from "./codex";

function expectExternalSandboxMode(command: string) {
  expect(command).toContain(shellQuote(CODEX_EXTERNAL_SANDBOX_FLAG));
  expect(command).toContain(`'--sandbox' '${CODEX_SANDBOX_MODE}'`);
  expect(command).toContain("'--cd' '/vercel/sandbox'");
}

const mcpToolRevisionId = "00000000-0000-4000-8000-000000000001";
const mcpBearerFixture = "wallie-synthetic-mcp-bearer-op558";
const mcpManifest = {
  agentId: "00000000-0000-4000-8000-000000000002",
  servers: [
    {
      toolRevisionId: mcpToolRevisionId,
      serverId: "00000000-0000-4000-8000-000000000003",
      serverSlug: "inventory",
      revisionNumber: 1,
      endpoint: "https://inventory.example.test/mcp",
      operations: ["read_item"],
      auth: {
        kind: "bearer",
        secretBindingId: "00000000-0000-4000-8000-000000000004",
      },
    },
  ],
} satisfies NonNullable<AgentRunnerStartInput["mcp"]>["manifest"];

async function collectRunnerEvents(events: AsyncIterable<AgentEvent>) {
  const result: AgentEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
}

function scriptCodexRun(
  sandbox: FakeSandbox,
  messages: string[],
  finalOutput: string | null,
  exitCode = 0,
  errorMessage?: string,
) {
  sandbox.scriptExec(
    (call) => call.args[1]?.includes("codex 'exec'") ?? false,
    () => {
      if (finalOutput !== null) {
        sandbox.files.set(harnessPath(sandbox, "final-output.md"), {
          data: Buffer.from(finalOutput),
        });
      }
      const stream = [
        ...messages.map((text) => ({
          type: "item.completed",
          item: { type: "agent_message", text },
        })),
        ...(errorMessage ? [{ type: "turn.failed", error: { message: errorMessage } }] : []),
        { type: "turn.completed", usage: { input_tokens: 21, output_tokens: 13 } },
      ]
        .map((event) => JSON.stringify(event))
        .join("\n");
      // Include split transport chunks and a final line without a newline.
      return [
        { data: stream.slice(0, 17), stream: "stdout" },
        { data: stream.slice(17), stream: "stdout" },
      ];
    },
    { exitCode },
  );
}

async function collectCodexRecords(
  records: unknown[],
  credential: CodexCredential = {
    expiresAt: null,
    secret: "fixture-access-token",
    type: "codex_access_token",
  },
  secrets: string[] = [],
  exitCode = 0,
) {
  const sandbox = new FakeSandbox();
  sandbox.scriptExec(
    (call) => call.args[1]?.includes("codex 'exec'") ?? false,
    () => {
      sandbox.files.set(harnessPath(sandbox, "final-output.md"), {
        data: Buffer.from("authoritative file"),
      });
      const stream = records
        .map((record) => (typeof record === "string" ? record : JSON.stringify(record)))
        .join("\n");
      return [
        { stream: "stdout", data: stream.slice(0, 19) },
        { stream: "stdout", data: stream.slice(19) },
      ];
    },
    { exitCode },
  );
  const runner = new CodexRunner({
    credential,
    chatGptAuthStore: {
      loadChatGptAuth: vi.fn().mockResolvedValue(credential),
      markChatGptAuthReconnectRequired: vi.fn(),
      persistChatGptAuthJson: vi.fn(),
    },
  });
  const events: AgentEvent[] = [];
  for await (const event of runner.start({ sessionId: "s", sandbox, prompt: "p", secrets }))
    events.push(event);
  return events;
}

describe("CodexRunner", () => {
  const launchCredentials = [
    { expiresAt: null, secret: "cached-api-key", type: "platform_api_key" },
    { expiresAt: null, secret: "cached-access-token", type: "codex_access_token" },
    {
      authCacheLastRefresh: null,
      credentialGeneration: "11111111-1111-4111-8111-111111111111",
      credentialVersion: 1,
      expiresAt: null,
      reconnectReason: null,
      reconnectRequired: false,
      secret: "cached-auth-json",
      type: "chatgpt_auth_json",
      userId: "user-1",
    },
  ] satisfies CodexCredential[];

  it.each(launchCredentials)(
    "keeps interleaved native tool order and deduplicates snapshots for $type",
    async (credential) => {
      const shell = {
        id: "shell-1",
        type: "command_execution",
        command: "pnpm test",
        aggregated_output: "",
        status: "in_progress",
      };
      const mcp = {
        id: "mcp-1",
        type: "mcp_tool_call",
        server: "docs",
        tool: "read",
        arguments: { path: "guide" },
        status: "in_progress",
      };
      const shellDone = {
        ...shell,
        status: "completed",
        aggregated_output: "tests passed",
        exit_code: 0,
      };
      const events = await collectCodexRecords(
        [
          { type: "item.started", item: shell },
          { type: "item.started", item: mcp },
          { type: "item.completed", item: { type: "agent_message", text: "Still working" } },
          { type: "item.started", item: shell },
          { type: "item.updated", item: { ...shell, aggregated_output: "partial" } },
          {
            type: "item.completed",
            item: { ...mcp, status: "failed", error: { message: "document missing" } },
          },
          { type: "item.completed", item: shellDone },
          { type: "item.completed", item: shellDone },
          { type: "turn.completed", usage: { input_tokens: 4, output_tokens: 2 } },
          { type: "result", summary: "untrusted bookkeeping" },
        ],
        credential,
      );
      expect(events).toEqual([
        { type: "tool_use", tool: "command_execution", input: "pnpm test", callId: "shell-1" },
        { type: "tool_use", tool: "mcp:docs/read", input: '{"path":"guide"}', callId: "mcp-1" },
        { type: "progress", text: "Still working" },
        {
          type: "tool_result",
          tool: "mcp:docs/read",
          output: "document missing",
          status: "error",
          callId: "mcp-1",
        },
        {
          type: "tool_result",
          tool: "command_execution",
          output: "tests passed",
          status: "success",
          exitCode: 0,
          callId: "shell-1",
        },
        {
          type: "usage",
          sourceRecoveryRequired: true,
          usage: { inputTokens: 4, outputTokens: 2, provenance: "measured" },
        },
        {
          type: "completion",
          taskComplete: true,
          summary: "Codex session completed",
          finalOutput: "authoritative file",
        },
      ]);
    },
  );

  describe.each(launchCredentials)("$type deliverables", (credential) => {
    async function collect(
      messages: string[],
      finalOutput: string | null,
      exitCode = 0,
      errorMessage?: string,
    ) {
      const sandbox = new FakeSandbox();
      scriptCodexRun(sandbox, messages, finalOutput, exitCode, errorMessage);
      const runner = new CodexRunner({
        credential,
        chatGptAuthStore: {
          loadChatGptAuth: vi.fn().mockResolvedValue(credential),
          markChatGptAuthReconnectRequired: vi.fn(),
          persistChatGptAuthJson: vi.fn(),
        },
      });
      const events: AgentEvent[] = [];
      for await (const event of runner.start({ sessionId: "s", sandbox, prompt: "p" })) {
        events.push(event);
      }
      const cli = runnerCalls(sandbox).find((call) => call.args[1]?.includes("codex 'exec'"));
      expect(cli?.args[1]).toContain(
        `'--output-last-message' '${harnessPath(sandbox, "final-output.md")}'`,
      );
      return events;
    }

    it("keeps progress in activity and publishes the complete final file only", async () => {
      const finalOutput = `# Delivered\n\nValidation: all checks passed.\n${"Evidence. ".repeat(2000)}\nBlocker: publication needs repository access.\n`;
      const messages = ["Inspecting implementation", "Tests are still running", finalOutput];
      const events = await collect(messages, finalOutput);
      expect(events.filter((event) => event.type === "progress")).toEqual(
        messages.map((text) => ({ type: "progress", text })),
      );
      expect(events.at(-1)).toEqual({
        type: "completion",
        taskComplete: true,
        summary: "Codex session completed",
        finalOutput,
      });
      expect(events).toContainEqual({
        type: "usage",
        sourceRecoveryRequired: true,
        usage: { inputTokens: 21, outputTokens: 13, provenance: "measured" },
      });
    });

    it("publishes final-only output", async () => {
      const events = await collect(["Final deliverable"], "Final deliverable");
      expect(events.at(-1)).toMatchObject({ finalOutput: "Final deliverable" });
    });

    it("publishes the final file even when stdout contains only telemetry", async () => {
      const finalOutput = "\n# Complete\n\nValidation passed.\nBlocker: deployment credentials.\n";
      const events = await collect([], finalOutput);
      expect(events.filter((event) => event.type === "progress")).toEqual([]);
      expect(events.at(-1)).toEqual({
        type: "completion",
        taskComplete: true,
        summary: "Codex session completed",
        finalOutput,
      });
    });

    it.each([null, "", " \n\t"])("fails explicitly when the final file is %j", async (output) => {
      const events = await collect(["Still running checks"], output);
      expect(events.at(-1)).toMatchObject({
        type: "error",
        message: expect.stringContaining("without a final deliverable"),
      });
      expect(events.some((event) => event.type === "completion" && event.finalOutput)).toBe(false);
      expect(events).toContainEqual({ type: "progress", text: "Still running checks" });
    });

    it("retains usage and activity but does not publish a final file after CLI failure", async () => {
      const events = await collect(["Validation failed"], "Partial result", 1);
      expect(events.at(-1)).toMatchObject({ type: "error" });
      expect(events.some((event) => event.type === "completion" && event.finalOutput)).toBe(false);
      expect(events).toContainEqual({ type: "progress", text: "Validation failed" });
      expect(events).toContainEqual(expect.objectContaining({ usage: expect.any(Object) }));
    });

    it.each([
      { exitCode: 1, errorMessage: undefined },
      { exitCode: 0, errorMessage: "Output limit exceeded" },
    ])("retains file-only final output before reporting failure (%j)", async (failure) => {
      const finalOutput = "Validation passed.\nBlocker: publication credentials unavailable.\n";
      const events = await collect([], finalOutput, failure.exitCode, failure.errorMessage);
      const errorIndex = events.findIndex((event) => event.type === "error");
      expect(events.slice(0, errorIndex)).toContainEqual({
        type: "progress",
        text: finalOutput,
      });
      expect(events.slice(0, errorIndex)).toContainEqual(
        expect.objectContaining({ usage: expect.any(Object) }),
      );
      expect(events.some((event) => event.type === "completion" && event.finalOutput)).toBe(false);
    });

    it("does not duplicate the final message already retained in failed activity", async () => {
      const finalOutput = "Validation passed; publication is blocked.";
      const events = await collect([finalOutput], finalOutput, 1);
      expect(events.filter((event) => event.type === "progress")).toEqual([
        { type: "progress", text: finalOutput },
      ]);
    });

    const reconnecting = (attempt: number) => ({
      type: "error",
      message: `Reconnecting... ${attempt}/5 (stream disconnected before completion)`,
    });
    const answer = { type: "item.completed", item: { type: "agent_message", text: "Done" } };
    const turnCompleted = {
      type: "turn.completed",
      usage: { input_tokens: 21, output_tokens: 13 },
    };

    it("publishes when the turn completes after dropped provider streams", async () => {
      const events = await collectCodexRecords(
        [{ type: "turn.started" }, reconnecting(1), reconnecting(2), answer, turnCompleted],
        credential,
      );
      expect(events.at(-1)).toMatchObject({
        type: "completion",
        finalOutput: "authoritative file",
      });
      expect(events.some((event) => event.type === "error")).toBe(false);
    });

    it.each([
      { name: "no turn completes", records: [reconnecting(1), answer], exitCode: 0 },
      {
        name: "the process fails after the turn",
        records: [reconnecting(1), answer, turnCompleted],
        exitCode: 1,
      },
      {
        name: "the error follows the completed turn",
        records: [answer, turnCompleted, reconnecting(1)],
        exitCode: 0,
      },
    ])("reports a stream error when $name", async ({ records, exitCode }) => {
      const events = await collectCodexRecords(records, credential, [], exitCode);
      expect(events.at(-1)).toMatchObject({
        type: "error",
        message: expect.stringContaining("Reconnecting... 1/5"),
      });
      expect(events.some((event) => event.type === "completion" && event.finalOutput)).toBe(false);
    });

    it("does not publish after a provider error even when the process exits zero", async () => {
      const events = await collect(["Checking"], "Partial result", 0, "Output limit exceeded");
      expect(events.at(-1)).toEqual({ type: "error", message: "Output limit exceeded" });
      expect(events.some((event) => event.type === "completion" && event.finalOutput)).toBe(false);
    });
  });

  it.each(
    launchCredentials.flatMap((credential) =>
      ["prompt", "auth directory"].map((setup) => ({ credential, setup, type: credential.type })),
    ),
  )(
    "blocks $type revoked during $setup setup without using cached credentials",
    async ({ credential, setup }) => {
      const sandbox = new FakeSandbox();
      let memberActive = true;
      let releaseSetup!: () => void;
      const pendingSetup = new Promise<void>((resolve) => {
        releaseSetup = resolve;
      });
      let markSetupStarted!: () => void;
      const setupStarted = new Promise<void>((resolve) => {
        markSetupStarted = resolve;
      });
      const writeFile = sandbox.writeFile.bind(sandbox);
      vi.spyOn(sandbox, "writeFile").mockImplementation(async (...args) => {
        if (setup === "prompt") {
          markSetupStarted();
          await pendingSetup;
        }
        await writeFile(...args);
      });
      const exec = sandbox.exec.bind(sandbox);
      vi.spyOn(sandbox, "exec").mockImplementation(async (...args) => {
        if (setup === "auth directory" && args[1]?.[1]?.startsWith("mkdir -p ")) {
          markSetupStarted();
          await pendingSetup;
        }
        return exec(...args);
      });
      const loadCredential = vi.fn(async () => {
        if (!memberActive) throw new Error("Session owner membership revoked");
        return credential;
      });
      const runner = new CodexRunner({ credential, loadCredential });
      const run = (async () => {
        for await (const event of runner.start({ sessionId: "s", sandbox, prompt: "p" })) {
          void event;
        }
      })();
      await setupStarted;
      expect(loadCredential).not.toHaveBeenCalled();
      memberActive = false;
      releaseSetup();
      await expect(run).rejects.toThrow("membership revoked");
      expect(loadCredential).toHaveBeenCalledOnce();
      expect([...sandbox.files.keys()]).toEqual([harnessPath(sandbox, "prompt.txt")]);
      expect(runnerCalls(sandbox)).toEqual([
        expect.objectContaining({ cmd: "sh" }),
        expect.objectContaining({ args: ["-lc", expect.stringMatching(/^mkdir -p /)] }),
      ]);
    },
  );

  it.each(launchCredentials)("delivers freshly loaded $type after setup", async (credential) => {
    const sandbox = new FakeSandbox();
    const fresh = { ...credential, secret: "fresh-authorized-secret" };
    const loadCredential = vi.fn(async () => {
      expect(sandbox.files.has(harnessPath(sandbox, "prompt.txt"))).toBe(true);
      expect(runnerCalls(sandbox).at(-1)?.args[1]).toMatch(/^mkdir -p /);
      return fresh;
    });
    const store = {
      loadChatGptAuth: vi.fn(),
      markChatGptAuthReconnectRequired: vi.fn(),
      persistChatGptAuthJson: vi.fn(),
    };
    const runner = new CodexRunner({ credential, loadCredential, chatGptAuthStore: store });
    expect(loadCredential).not.toHaveBeenCalled();
    for await (const event of runner.start({ sessionId: "s", sandbox, prompt: "p" })) {
      void event;
    }
    expect(loadCredential).toHaveBeenCalledOnce();
    expect(store.loadChatGptAuth).not.toHaveBeenCalled();
    const cli = runnerCalls(sandbox).at(-1)!;
    if (credential.type === "chatgpt_auth_json") {
      expect(await sandbox.readFile(harnessPath(sandbox, "codex/auth.json"))).toBe(fresh.secret);
    } else {
      expect(cli.opts.env).toMatchObject(
        credential.type === "platform_api_key"
          ? { OPENAI_API_KEY: fresh.secret, CODEX_API_KEY: fresh.secret }
          : { CODEX_ACCESS_TOKEN: fresh.secret },
      );
    }
    expect(JSON.stringify(runnerCalls(sandbox))).not.toContain(credential.secret);
  });

  it("has the correct provider name", () => {
    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "test-token", type: "codex_access_token" },
    });
    expect(runner.provider).toBe("codex");
    expect(runner.requiresSandbox).toBe(true);
  });

  it("implements the AgentRunner interface", () => {
    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "test-token", type: "codex_access_token" },
    });
    expect(typeof runner.start).toBe("function");
  });

  it("throws when constructed without a credential", () => {
    expect(
      () =>
        new CodexRunner({
          credential: { expiresAt: null, secret: "", type: "codex_access_token" },
        }),
    ).toThrow(/credential/);
  });

  it("throws when started without a sandbox", async () => {
    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "tok", type: "codex_access_token" },
    });
    const iter = runner.start({ sessionId: "s", prompt: "p" });
    await expect(
      (async () => {
        for await (const _ of iter) {
          void _;
        }
      })(),
    ).rejects.toThrow(/requires a sandbox/);
  });

  it("builds Codex exec args for Vercel's external sandbox boundary", () => {
    expect(codexExecArgs("gpt-5.5", "/vercel/sandbox")).toEqual([
      "exec",
      "--model",
      "gpt-5.5",
      "--sandbox",
      CODEX_SANDBOX_MODE,
      "-c",
      'model_reasoning_effort="xhigh"',
      "-c",
      'cli_auth_credentials_store="file"',
      "-c",
      "mcp_servers={}",
      "-c",
      "apps.github.enabled=false",
      "--disable",
      "plugins",
      "--disable",
      "skill_mcp_dependency_install",
      "--ignore-user-config",
      CODEX_EXTERNAL_SANDBOX_FLAG,
      "--cd",
      "/vercel/sandbox",
      "--json",
      "-",
    ]);
  });

  it("passes the configured reasoning effort to Codex", () => {
    expect(codexExecArgs("gpt-5.6-sol", "/vercel/sandbox", "max")).toContain(
      'model_reasoning_effort="max"',
    );
  });

  it("uses the dated snapshot and config-based feature restrictions for qualified replay", () => {
    const args = codexExecArgs(
      "gpt-4.1-2025-04-14",
      "/vercel/sandbox",
      undefined,
      undefined,
      undefined,
      BENCHMARK_INFERENCE_PROVIDERS.openai,
    );
    expect(args.slice(0, 3)).toEqual(["exec", "--model", "gpt-4.1-2025-04-14"]);
    expect(args).toEqual(
      expect.arrayContaining([
        'model_providers.wallie_benchmark.wire_api="responses"',
        "model_providers.wallie_benchmark.supports_websockets=false",
        "mcp_servers={}",
        "features.apps=false",
        "features.plugins=false",
        "features.skill_mcp_dependency_install=false",
        "features.web_search_request=false",
        'web_search="disabled"',
      ]),
    );
    expect(args).not.toContain("--ignore-user-config");
    expect(args).not.toContain("--disable");
  });

  it("launches with only the approved stdio tools and records verified readiness", async () => {
    const sandbox = new FakeSandbox();
    const loadCredential = vi.fn(async () => launchCredentials[0]!);
    const loadCredentials = vi.fn(async () => new Map([[mcpToolRevisionId, mcpBearerFixture]]));
    sandbox.scriptExec("wallie-credential", () => {
      sandbox.files.set(harnessPath(sandbox, "wallie1.mcp.json.ready"), {
        data: Buffer.from("ready\n"),
      });
      sandbox.files.set(harnessPath(sandbox, "final-output.md"), {
        data: Buffer.from(`Run result returned ${mcpBearerFixture}`),
      });
      return [];
    });
    const events = await collectRunnerEvents(
      new CodexRunner({ loadCredential }).start({
        mcp: { manifest: mcpManifest, loadCredentials },
        scopedCredential: true,
        sandbox,
        sessionId: "mcp-run",
        prompt: "Check the supplied inventory.",
      }),
    );

    expect(loadCredentials).toHaveBeenCalledOnce();
    expect(loadCredential.mock.invocationCallOrder[0]!).toBeLessThan(
      loadCredentials.mock.invocationCallOrder[0]!,
    );
    const launch = sandbox.calls.find(({ args }) => args.includes("wallie-credential"));
    expect(launch?.args.slice(-4)).toEqual([
      "--noprofile",
      "--norc",
      "-c",
      expect.stringContaining("exec codex 'exec'"),
    ]);
    expect(launch?.args.at(-1)).toContain(
      `'mcp_servers={"wallie1"={command="node",args=${JSON.stringify([
        harnessPath(sandbox, "wallie-mcp.cjs"),
        harnessPath(sandbox, "wallie1.mcp.json"),
      ])},enabled_tools=["read_item"],required=true}}'`,
    );
    expect(launch?.args.at(-1)).toContain("'--disable' 'apps'");
    expect(JSON.stringify(launch)).not.toContain("inventory.example.test");
    expect(JSON.stringify(sandbox.calls)).not.toContain(mcpBearerFixture);
    expect(JSON.stringify(events)).not.toContain(mcpBearerFixture);
    const descriptorPath = harnessPath(sandbox, "wallie1.mcp.json");
    expect(sandbox.files.get(descriptorPath)?.mode).toBe(0o600);
    expect(sandbox.calls).toContainEqual(
      expect.objectContaining({
        cmd: "rm",
        args: expect.arrayContaining(["-f", "--", descriptorPath]),
      }),
    );
    expect(events).toEqual([
      {
        type: "mcp_receipt",
        servers: [{ slug: "inventory", revision: 1, operations: ["read_item"] }],
      },
      expect.objectContaining({
        type: "completion",
        finalOutput: "Run result returned [REDACTED]",
      }),
    ]);
  });

  it("fails when the Codex process never verifies the approved tool set", async () => {
    const sandbox = new FakeSandbox();
    const loadCredentials = async () => new Map([[mcpToolRevisionId, mcpBearerFixture]]);
    await expect(
      collectRunnerEvents(
        new CodexRunner({ credential: launchCredentials[0]! }).start({
          mcp: { manifest: mcpManifest, loadCredentials },
          scopedCredential: true,
          sandbox,
          sessionId: "unverified-mcp-run",
          prompt: "Check the supplied inventory.",
        }),
      ),
    ).rejects.toThrow("An approved MCP server did not expose its complete tool scope");

    expect(sandbox.calls).toContainEqual(
      expect.objectContaining({
        cmd: "rm",
        args: expect.arrayContaining(["--", harnessPath(sandbox, "wallie1.mcp.json")]),
      }),
    );
  });

  it("leaves the Codex process unstarted when the current MCP grant is revoked", async () => {
    const sandbox = new FakeSandbox();
    const loadCredentials = async () => {
      throw new Error("The approved MCP grant is no longer current.");
    };
    await expect(
      collectRunnerEvents(
        new CodexRunner({ credential: launchCredentials[0]! }).start({
          mcp: { manifest: mcpManifest, loadCredentials },
          scopedCredential: true,
          sandbox,
          sessionId: "revoked-mcp-run",
          prompt: "Check the supplied inventory.",
        }),
      ),
    ).rejects.toThrow("The approved MCP grant is no longer current");

    expect(sandbox.calls.some(({ args }) => args.includes("wallie-credential"))).toBe(false);
    expect(sandbox.files.has(harnessPath(sandbox, "wallie1.mcp.json"))).toBe(false);
  });

  it.each([
    ["checkout config", "project/nested/.codex/config.toml", true],
    ["ancestor config", "project/.codex/config.toml", true],
    ["machine config", "etc/codex/config.toml", true],
    ["managed config", "etc/codex/managed_config.toml", true],
    ["machine requirements", "etc/codex/requirements.toml", true],
    ["project instructions", "project/nested/AGENTS.md", false],
  ])("checks %s before loading credentials", async (_label, path, blocked) => {
    const fixture = mkdtempSync(join(tmpdir(), "wallie-codex-config-"));
    try {
      const cwd = join(fixture, "project/nested");
      const machineConfig = join(fixture, "etc/codex");
      const file = join(fixture, path);
      mkdirSync(cwd, { recursive: true });
      mkdirSync(machineConfig, { recursive: true });
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "# Fixture config or project instruction\n");

      const sandbox = new FakeSandbox();
      const exec = sandbox.exec.bind(sandbox);
      vi.spyOn(sandbox, "exec").mockImplementation((command, args, options) => {
        if (command === "sh") {
          expect(options?.cwd).toBe(sandbox.repoPath);
          expect(args.at(-1)).toBe("/etc/codex");
          const result = spawnSync(command, [...args.slice(0, -1), machineConfig], {
            cwd,
            timeout: 5_000,
          });
          expect(result.error).toBeUndefined();
          expect(result.status).toBe(blocked ? 1 : 0);
          sandbox.scriptExec("sh", [], { exitCode: result.status ?? 1 });
        }
        return exec(command, args, options);
      });
      const loadCredential = vi.fn(async () => launchCredentials[0]!);
      const runner = new CodexRunner({ loadCredential });
      const run = (async () => {
        for await (const event of runner.start({ sessionId: "s", sandbox, prompt: "p" })) {
          void event;
        }
      })();
      if (blocked) {
        await expect(run).rejects.toThrow(
          "Codex cannot start with project or machine Codex configuration",
        );
        expect(loadCredential).not.toHaveBeenCalled();
        expect(sandbox.calls.map(({ cmd }) => cmd)).toEqual(["sh"]);
        expect(sandbox.files.size).toBe(0);
      } else {
        await run;
        expect(loadCredential).toHaveBeenCalledOnce();
        expectExternalSandboxMode(runnerCalls(sandbox).at(-1)?.args[1] ?? "");
      }
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("logs in with a Codex access token before running exec", async () => {
    const sandbox = new FakeSandbox();
    const readFile = sandbox.readFile.bind(sandbox);
    vi.spyOn(sandbox, "readFile").mockImplementation((path) =>
      path.endsWith("/final-output.md") ? Promise.resolve("Drafted product spec") : readFile(path),
    );
    sandbox.scriptExec(
      (c) => c.cmd === "bash",
      [
        { data: `{"type":"thread.started","thread_id":"thread-1"}\n`, stream: "stdout" },
        { data: `{"type":"turn.started"}\n`, stream: "stdout" },
        { data: `{"type":"text","text":"thinking..."}\n`, stream: "stdout" },
        {
          data: `{"type":"item.completed","item":{"id":"item-1","type":"agent_message","text":"Drafted product spec"}}\n`,
          stream: "stdout",
        },
        {
          data: `{"type":"tool_call","name":"read_file","arguments":{"path":"a.ts"}}\n`,
          stream: "stdout",
        },
        {
          data: `{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":4}}\n`,
          stream: "stdout",
        },
      ],
    );

    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "tok", type: "codex_access_token" },
      effort: "max",
    });
    const events = [];
    for await (const ev of runner.start({
      sessionId: "s1",
      sandbox,
      prompt: "Hello Codex",
    })) {
      events.push(ev);
    }

    expect(events).toEqual([
      { type: "progress", text: "thinking..." },
      { type: "progress", text: "Drafted product spec" },
      { type: "tool_use", tool: "read_file", input: '{"path":"a.ts"}' },
      {
        type: "usage",
        sourceRecoveryRequired: true,
        usage: { inputTokens: 10, outputTokens: 4, provenance: "measured" },
      },
      {
        type: "completion",
        taskComplete: true,
        summary: "Codex session completed",
        finalOutput: "Drafted product spec",
      },
    ]);

    expect(await sandbox.readFile(harnessPath(sandbox, "codex/auth.json"))).toBeNull();
    expect(await sandbox.readFile(harnessPath(sandbox, "prompt.txt"))).toBe("Hello Codex");

    // CLI invocation uses bash -lc to log in, then redirect the prompt file as stdin.
    expect(runnerCalls(sandbox)).toHaveLength(2);
    const [check, call] = runnerCalls(sandbox);
    expect(check.cmd).toBe("sh");
    expect(call.cmd).toBe("bash");
    expect(call.args[0]).toBe("-lc");
    expect(call.args[1]).toContain(`mkdir -p '${harnessPath(sandbox, "codex")}'`);
    expect(call.args[1]).toContain(
      `printf '%s' "$CODEX_ACCESS_TOKEN" | codex login --with-access-token -c 'cli_auth_credentials_store="file"' >/dev/stderr`,
    );
    expect(call.args[1]).toContain("codex 'exec' '--model' 'gpt-6.3-astra'");
    expect(call.args[1]).toContain(`'-c' 'model_reasoning_effort="max"'`);
    expect(call.args[1]).toContain(`'-c' 'cli_auth_credentials_store="file"'`);
    expect(call.args[1]).toContain(`'-c' 'mcp_servers={}'`);
    expect(call.args[1]).toContain(`'-c' 'apps.github.enabled=false'`);
    expect(call.args[1]).not.toContain("'--disable' 'apps'");
    expectExternalSandboxMode(call.args[1]!);
    expect(call.args[1]).toContain(`< '${harnessPath(sandbox, "prompt.txt")}'`);
    expect(call.opts.env).toMatchObject({
      CODEX_ACCESS_TOKEN: "tok",
      CODEX_HOME: harnessPath(sandbox, "codex"),
      GIT_AUTHOR_EMAIL: "287554934+wallie-dev[bot]@users.noreply.github.com",
      GIT_AUTHOR_NAME: "wallie-dev[bot]",
      GIT_COMMITTER_EMAIL: "287554934+wallie-dev[bot]@users.noreply.github.com",
      GIT_COMMITTER_NAME: "wallie-dev[bot]",
    });
    expect(call.opts.env).not.toHaveProperty("OPENAI_API_KEY");
  });

  it("injects an OpenAI API key env var for platform API credentials", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("bash", []);

    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "sk-test", type: "platform_api_key" },
    });
    for await (const _ of runner.start({ sessionId: "s", sandbox, prompt: "p" })) {
      void _;
    }

    expect(runnerCalls(sandbox)[1]?.args[1]).toBe(`mkdir -p '${harnessPath(sandbox, "codex")}'`);
    const execCall = runnerCalls(sandbox)[2]!;
    expectExternalSandboxMode(execCall.args[1]!);
    expect(execCall.opts.env).toMatchObject({
      CODEX_API_KEY: "sk-test",
      OPENAI_API_KEY: "sk-test",
    });
    expect(execCall.opts.env).not.toHaveProperty("CODEX_ACCESS_TOKEN");
    expect(execCall.args[1]).not.toContain("codex login --with-access-token");
  });

  it("reloads the latest ChatGPT auth without a lease and persists refreshed auth.json", async () => {
    const configuredAuthJson = JSON.stringify({
      auth_mode: "chatgpt",
      tokens: {
        access_token: "configured-access-token-value",
        refresh_token: "configured-refresh-token-value",
      },
    });
    const currentAuthJson = JSON.stringify({
      auth_mode: "chatgpt",
      tokens: {
        access_token: "current-access-token-value",
        refresh_token: "current-refresh-token-value",
      },
    });
    const refreshedAuthJson = JSON.stringify({
      auth_mode: "chatgpt",
      last_refresh: "2026-05-19T00:00:00.000Z",
      tokens: {
        access_token: "access-token-value-refreshed",
        refresh_token: "refresh-token-value-refreshed",
      },
    });
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      (call) =>
        call.cmd === "bash" &&
        (call.args[1]?.includes(`mkdir -p '${harnessPath(sandbox, "codex")}'`) ?? false),
      [],
    );
    sandbox.scriptExec(
      (call) => call.args[1]?.includes("codex 'exec'") ?? false,
      (call) => {
        expect(
          sandbox.files.get(harnessPath(sandbox, "codex/auth.json"))?.data.toString("utf8"),
        ).toBe(currentAuthJson);
        void call;
        sandbox.files.set(harnessPath(sandbox, "codex/auth.json"), {
          data: Buffer.from(refreshedAuthJson, "utf8"),
          mode: 0o600,
        });
        return [
          {
            data: `{"type":"result","summary":"done","usage":{"input_tokens":1,"output_tokens":1}}\n`,
            stream: "stdout",
          },
        ];
      },
    );
    const currentCredential = {
      authCacheLastRefresh: null,
      credentialGeneration: "22222222-2222-4222-8222-222222222222",
      credentialVersion: 8,
      expiresAt: null,
      reconnectReason: null,
      reconnectRequired: false,
      secret: currentAuthJson,
      type: "chatgpt_auth_json" as const,
      userId: "user-1",
    };
    const store = {
      loadChatGptAuth: vi.fn().mockResolvedValue(currentCredential),
      markChatGptAuthReconnectRequired: vi.fn(),
      persistChatGptAuthJson: vi.fn().mockResolvedValue(true),
    };

    const runner = new CodexRunner({
      chatGptAuthStore: store,
      credential: {
        authCacheLastRefresh: null,
        credentialGeneration: "11111111-1111-4111-8111-111111111111",
        credentialVersion: 7,
        expiresAt: null,
        reconnectReason: null,
        reconnectRequired: false,
        secret: configuredAuthJson,
        type: "chatgpt_auth_json",
        userId: "user-1",
      },
    });

    const events = [];
    const onCheckpointSensitiveValues =
      vi.fn<NonNullable<AgentRunnerStartInput["onCheckpointSensitiveValues"]>>();
    for await (const ev of runner.start({
      onCheckpointSensitiveValues,
      prompt: "p",
      sandbox,
      sessionId: "s",
    })) {
      if (ev.type === "usage") {
        expect(store.persistChatGptAuthJson).not.toHaveBeenCalled();
        const read = onCheckpointSensitiveValues.mock.calls[0]?.[0];
        if (!read) throw new Error("Missing checkpoint credential reader");
        const signal = new AbortController().signal;
        await expect(read(signal)).resolves.toEqual([
          refreshedAuthJson,
          "access-token-value-refreshed",
          "refresh-token-value-refreshed",
        ]);
        expect(store.persistChatGptAuthJson).not.toHaveBeenCalled();
        const unreadable = vi
          .spyOn(sandbox, "readFile")
          .mockRejectedValueOnce(new Error(refreshedAuthJson));
        await expect(read(signal)).rejects.toThrow(
          /^Could not verify current Codex credentials for the Retry checkpoint\.$/,
        );
        unreadable.mockRestore();
      }
      events.push(ev);
    }

    expect(events).toContainEqual({
      type: "usage",
      sourceRecoveryRequired: true,
      usage: { inputTokens: 1, outputTokens: 1, provenance: "measured" },
    });
    expect(store.loadChatGptAuth).toHaveBeenCalledWith({ userId: "user-1" });
    expect(store.persistChatGptAuthJson).toHaveBeenCalledWith({
      authJson: refreshedAuthJson,
      metadata: {
        accountEmail: null,
        accountId: null,
        lastRefresh: "2026-05-19T00:00:00.000Z",
      },
      previousCredentialGeneration: "22222222-2222-4222-8222-222222222222",
      previousCredentialVersion: 8,
      userId: "user-1",
    });
    expect(runnerCalls(sandbox)[1]?.args[1]).toBe(`mkdir -p '${harnessPath(sandbox, "codex")}'`);
    expectExternalSandboxMode(runnerCalls(sandbox)[2]?.args[1] ?? "");
    expect(runnerCalls(sandbox)[2]?.opts.env).toMatchObject({
      CI: "1",
      CODEX_HOME: harnessPath(sandbox, "codex"),
      GIT_AUTHOR_EMAIL: "287554934+wallie-dev[bot]@users.noreply.github.com",
      GIT_AUTHOR_NAME: "wallie-dev[bot]",
      GIT_COMMITTER_EMAIL: "287554934+wallie-dev[bot]@users.noreply.github.com",
      GIT_COMMITTER_NAME: "wallie-dev[bot]",
    });
  });

  it("does not mark ChatGPT auth reconnect required for token-limit failures", async () => {
    const authJson = JSON.stringify({
      auth_mode: "chatgpt",
      tokens: {
        access_token: "access-token-value-1234567890",
        refresh_token: "refresh-token-value-1234567890",
      },
    });
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      (call) =>
        call.cmd === "bash" &&
        (call.args[1]?.includes(`mkdir -p '${harnessPath(sandbox, "codex")}'`) ?? false),
      [],
    );
    sandbox.scriptExec(
      (call) => call.args[1]?.includes("codex 'exec'") ?? false,
      [{ data: "context token limit exceeded\n", stream: "stderr" }],
      { exitCode: 1 },
    );
    const credential = {
      authCacheLastRefresh: null,
      credentialGeneration: "11111111-1111-4111-8111-111111111111",
      credentialVersion: 7,
      expiresAt: null,
      reconnectReason: null,
      reconnectRequired: false,
      secret: authJson,
      type: "chatgpt_auth_json" as const,
      userId: "user-1",
    };
    const store = {
      loadChatGptAuth: vi.fn().mockResolvedValue(credential),
      markChatGptAuthReconnectRequired: vi.fn(),
      persistChatGptAuthJson: vi.fn().mockResolvedValue(true),
    };
    const runner = new CodexRunner({
      chatGptAuthStore: store,
      credential,
    });

    const events = [];
    for await (const ev of runner.start({
      prompt: "p",
      runId: "00000000-0000-0000-0000-000000000001",
      sandbox,
      sessionId: "s",
    })) {
      events.push(ev);
    }

    expect(events).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("context token limit exceeded"),
        type: "error",
      }),
    );
    expect(store.markChatGptAuthReconnectRequired).not.toHaveBeenCalled();
  });

  it.each(["401 unauthorized\n", "api_key=unknown-key unauthorized\n"])(
    "marks ChatGPT auth reconnect required before display redaction (%s)",
    async (stderr) => {
      const authJson = JSON.stringify({
        auth_mode: "chatgpt",
        tokens: {
          access_token: "access-token-value-1234567890",
          refresh_token: "refresh-token-value-1234567890",
        },
      });
      const rewrittenAuthJson = JSON.stringify({
        auth_mode: "chatgpt",
        last_refresh: "2026-05-19T00:00:00.000Z",
        tokens: {
          access_token: "invalid-refreshed-access-token",
          refresh_token: "invalid-refreshed-refresh-token",
        },
      });
      const sandbox = new FakeSandbox();
      sandbox.scriptExec(
        (call) =>
          call.cmd === "bash" &&
          (call.args[1]?.includes(`mkdir -p '${harnessPath(sandbox, "codex")}'`) ?? false),
        [],
      );
      sandbox.scriptExec(
        (call) => call.args[1]?.includes("codex 'exec'") ?? false,
        () => {
          sandbox.files.set(harnessPath(sandbox, "codex/auth.json"), {
            data: Buffer.from(rewrittenAuthJson, "utf8"),
            mode: 0o600,
          });
          return [{ data: stderr, stream: "stderr" }];
        },
        { exitCode: 1 },
      );
      const credential = {
        authCacheLastRefresh: null,
        credentialGeneration: "11111111-1111-4111-8111-111111111111",
        credentialVersion: 7,
        expiresAt: null,
        reconnectReason: null,
        reconnectRequired: false,
        secret: authJson,
        type: "chatgpt_auth_json" as const,
        userId: "user-1",
      };
      const store = {
        loadChatGptAuth: vi.fn().mockResolvedValue(credential),
        markChatGptAuthReconnectRequired: vi.fn(),
        persistChatGptAuthJson: vi.fn().mockResolvedValue(true),
      };
      const runner = new CodexRunner({
        chatGptAuthStore: store,
        credential,
      });

      for await (const _ of runner.start({
        prompt: "p",
        runId: "00000000-0000-0000-0000-000000000001",
        sandbox,
        sessionId: "s",
      })) {
        void _;
      }

      expect(store.markChatGptAuthReconnectRequired).toHaveBeenCalledWith({
        previousCredentialGeneration: "11111111-1111-4111-8111-111111111111",
        previousCredentialVersion: 7,
        reason: "The saved ChatGPT Codex sign-in is no longer valid. Reconnect Codex in Settings.",
        userId: "user-1",
      });
      expect(store.persistChatGptAuthJson).not.toHaveBeenCalled();
    },
  );

  it.each([500, 501])(
    "marks stderr clipping at the 500-character boundary (%i)",
    async (length) => {
      const sandbox = new FakeSandbox();
      sandbox.scriptExec("bash", [{ data: "x".repeat(length), stream: "stderr" }], { exitCode: 1 });
      const runner = new CodexRunner({
        credential: { expiresAt: null, secret: "tok", type: "codex_access_token" },
      });
      const events = [];
      for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" }))
        events.push(event);
      expect(events).toEqual([
        {
          type: "error",
          message: `codex CLI exited with code 1: ${"x".repeat(500)}`,
          ...(length > 500 ? { captureTruncated: true } : {}),
        },
      ]);
    },
  );

  it("redacts unknown credential patterns before clipping stderr", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      "bash",
      [{ data: `${"x".repeat(490)} sk-${"a".repeat(60)} ${"y".repeat(100)}`, stream: "stderr" }],
      { exitCode: 1 },
    );
    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "tok", type: "codex_access_token" },
    });
    const events = [];
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" }))
      events.push(event);
    expect(events[0]).toMatchObject({ type: "error", captureTruncated: true });
    expect(JSON.stringify(events)).not.toContain("sk-");
  });

  it("emits an error event when the CLI exits non-zero", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("bash", [{ data: "fatal: auth failed\n", stream: "stderr" }], {
      exitCode: 1,
    });

    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "tok", type: "codex_access_token" },
    });
    const events = [];
    for await (const ev of runner.start({ sessionId: "s", sandbox, prompt: "p" })) {
      events.push(ev);
    }

    expect(events[0]).toMatchObject({ type: "error" });
    expect((events[0] as { message: string }).message).toContain("exited with code 1");
    expect((events[0] as { message: string }).message).toContain("auth failed");
  });

  it("surfaces a targeted error when Codex's inner sandbox fails under Vercel", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      "bash",
      [{ data: "bwrap: No permissions to create a new namespace\n", stream: "stderr" }],
      {
        exitCode: 1,
      },
    );

    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "tok", type: "codex_access_token" },
    });
    const events = [];
    for await (const ev of runner.start({ sessionId: "s", sandbox, prompt: "p" })) {
      events.push(ev);
    }

    expect(events[0]).toMatchObject({ type: "error" });
    expect((events[0] as { message: string }).message).toContain("inner Bubblewrap sandbox");
    expect((events[0] as { message: string }).message).toContain(CODEX_EXTERNAL_SANDBOX_FLAG);
    expect((events[0] as { message: string }).message).toContain(
      "bwrap: No permissions to create a new namespace",
    );
  });

  it("does not classify unrelated bwrap stderr as a Vercel inner sandbox failure", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      "bash",
      [{ data: "bwrap failed while parsing an unrelated argument\n", stream: "stderr" }],
      {
        exitCode: 1,
      },
    );

    const runner = new CodexRunner({
      credential: { expiresAt: null, secret: "tok", type: "codex_access_token" },
    });
    const events = [];
    for await (const ev of runner.start({ sessionId: "s", sandbox, prompt: "p" })) {
      events.push(ev);
    }

    expect(events[0]).toMatchObject({ type: "error" });
    expect((events[0] as { message: string }).message).not.toContain("inner Bubblewrap sandbox");
    expect((events[0] as { message: string }).message).toContain(
      "bwrap failed while parsing an unrelated argument",
    );
  });
});

describe("parseCodexStreamLine", () => {
  it.each([
    {
      type: "command_execution",
      command: "cat a.ts",
      aggregated_output: "sensitive result",
      exit_code: 0,
    },
    { type: "future_tool_result", content: "sensitive result" },
  ])("marks discarded completed $type without retaining raw material", (item) => {
    expect(parseCodexStreamLine(JSON.stringify({ type: "item.completed", item }))).toEqual([
      {
        type: "capture_gap",
        reason: "unsupported_event",
      },
    ]);
  });

  it.each(["thread.started", "turn.started"])("ignores routine %s framing", (type) => {
    expect(
      parseCodexStreamLine(
        JSON.stringify({ type, item: { type: "command_execution", id: "item-1" } }),
      ),
    ).toEqual([]);
  });

  it("parses text events", () => {
    expect(parseCodexStreamLine('{"type":"text","text":"hello"}')).toEqual([
      {
        type: "progress",
        text: "hello",
      },
    ]);
  });

  it("parses assistant messages as progress", () => {
    expect(parseCodexStreamLine('{"type":"message","role":"assistant","content":"hi"}')).toEqual([
      {
        type: "progress",
        text: "hi",
      },
    ]);
  });

  it("parses tool calls", () => {
    expect(
      parseCodexStreamLine('{"type":"tool_call","name":"read_file","arguments":{"path":"a.ts"}}'),
    ).toEqual([
      {
        type: "tool_use",
        tool: "read_file",
        input: '{"path":"a.ts"}',
      },
    ]);
  });

  it("parses current Codex item.completed agent messages as progress", () => {
    expect(
      parseCodexStreamLine(
        '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"artifact-output"}}',
      ),
    ).toEqual([
      {
        type: "progress",
        text: "artifact-output",
      },
    ]);
  });

  it("parses current Codex turn.completed usage as completion metadata", () => {
    expect(
      parseCodexStreamLine(
        '{"type":"turn.completed","usage":{"input_tokens":15762,"cached_input_tokens":2432,"output_tokens":34,"reasoning_output_tokens":26}}',
      ),
    ).toEqual([
      {
        type: "completion",
        taskComplete: true,
        summary: "Codex turn completed",
        usage: { inputTokens: 15762, outputTokens: 34, provenance: "measured" },
      },
    ]);
  });

  it.each([
    { type: "turn.failed", error: { message: "Output limit exceeded" } },
    { type: "error", message: "Output limit exceeded" },
  ])("preserves provider errors from $type", (event) => {
    expect(parseCodexStreamLine(JSON.stringify(event))).toEqual([
      {
        type: "error",
        message: "Output limit exceeded",
      },
    ]);
  });

  it.each(["turn.completed", "result"])("accepts measured zero usage for %s", (type) => {
    expect(
      parseCodexStreamLine(JSON.stringify({ type, usage: { input_tokens: 0, output_tokens: 0 } })),
    ).toMatchObject([
      {
        type: "completion",
        usage: { inputTokens: 0, outputTokens: 0, provenance: "measured" },
      },
    ]);
  });

  it.each([
    { input_tokens: 1 },
    { output_tokens: 1 },
    { input_tokens: -1, output_tokens: 1 },
    { input_tokens: 1, output_tokens: -1 },
    { input_tokens: 1.5, output_tokens: 1 },
    { input_tokens: Number.MAX_SAFE_INTEGER + 1, output_tokens: 1 },
    { input_tokens: Number.NaN, output_tokens: 1 },
    { input_tokens: 1, output_tokens: Number.POSITIVE_INFINITY },
    { input_tokens: "1", output_tokens: 1 },
    { input_tokens: null, output_tokens: 1 },
  ])("omits malformed or partial Codex usage %j", (usage) => {
    expect(parseCodexStreamLine(JSON.stringify({ type: "turn.completed", usage }))).toEqual([
      {
        type: "completion",
        taskComplete: true,
        summary: "Codex turn completed",
      },
    ]);
  });

  it("omits non-finite Codex usage decoded from JSON", () => {
    expect(
      parseCodexStreamLine('{"type":"result","usage":{"input_tokens":1e400,"output_tokens":1}}'),
    ).toEqual([
      {
        type: "completion",
        taskComplete: true,
        summary: "Codex run finished",
      },
    ]);
  });

  it("parses result events as completion", () => {
    expect(parseCodexStreamLine('{"type":"result","summary":"done"}')).toEqual([
      {
        type: "completion",
        taskComplete: true,
        summary: "done",
      },
    ]);
  });

  it("preserves non-JSON stdout as progress", () => {
    expect(parseCodexStreamLine("plain output line")).toEqual([
      {
        type: "progress",
        text: "plain output line",
      },
    ]);
  });

  it("returns no events for empty lines", () => {
    expect(parseCodexStreamLine("")).toEqual([]);
    expect(parseCodexStreamLine("   ")).toEqual([]);
  });
});

// Wire fixtures: https://github.com/openai/codex/blob/main/codex-rs/exec/src/exec_events.rs
// Native start/completion mapping: https://github.com/openai/codex/blob/main/codex-rs/exec/src/event_processor_with_jsonl_output.rs
describe("native Codex tool records", () => {
  it.each([
    { status: "completed", exit_code: 0, aggregated_output: "", expected: "success" },
    { status: "failed", exit_code: 2, aggregated_output: "test failure", expected: "error" },
    {
      status: "declined",
      exit_code: null,
      aggregated_output: "permission declined",
      expected: "error",
    },
  ])(
    "retains observed command input and $status output without inventing a start",
    async ({ expected, ...result }) => {
      const events = await collectCodexRecords([
        {
          type: "item.completed",
          item: { id: "c1", type: "command_execution", command: "check", ...result },
        },
      ]);
      expect(events.slice(0, -1)).toEqual([
        { type: "tool_use", tool: "command_execution", input: "check", callId: "c1" },
        {
          type: "tool_result",
          tool: "command_execution",
          output: result.aggregated_output,
          status: expected,
          callId: "c1",
          ...(result.exit_code === null ? {} : { exitCode: result.exit_code }),
        },
      ]);
    },
  );

  it("marks an orphan output without inventing missing command input", async () => {
    const events = await collectCodexRecords([
      {
        type: "item.completed",
        item: {
          id: "orphan",
          type: "command_execution",
          status: "completed",
          aggregated_output: "actual output",
          exit_code: 0,
        },
      },
    ]);
    expect(events.slice(0, -1)).toEqual([
      { type: "capture_gap", reason: "missing_tool_call" },
      {
        type: "tool_result",
        tool: "command_execution",
        output: "actual output",
        status: "success",
        exitCode: 0,
        callId: "orphan",
      },
    ]);
  });

  it.each([
    {},
    { aggregated_output: null },
    { status: "in_progress", aggregated_output: "partial" },
  ])(
    "reports one unresolved gap when a started command has no actual result (%j)",
    async (completion) => {
      const call = {
        id: "unfinished",
        type: "command_execution",
        command: "check",
        status: "in_progress",
      };
      const events = await collectCodexRecords([
        { type: "item.started", item: call },
        { type: "item.completed", item: { ...call, status: "completed", ...completion } },
        { type: "item.completed", item: { ...call, status: "completed", ...completion } },
      ]);
      expect(events.filter((event) => event.type === "capture_gap")).toEqual([
        { type: "capture_gap", reason: "missing_tool_result", callId: "unfinished" },
      ]);
      expect(events.filter((event) => event.type === "tool_result")).toEqual([]);
      expect(events.filter((event) => event.type === "tool_use")).toHaveLength(1);
    },
  );

  it("retains MCP text in order while marking discarded binary and metadata fields", async () => {
    const item = {
      id: "m1",
      type: "mcp_tool_call",
      server: "docs",
      tool: "read",
      arguments: { path: "guide" },
      status: "completed",
      result: {
        content: [
          { type: "text", text: "first" },
          { type: "image", data: "hidden-base64", mimeType: "image/png" },
          { type: "text", text: "second" },
        ],
        structured_content: { raw: "hidden-structured" },
        _meta: { raw: "hidden-meta" },
        meta: { raw: "hidden-other-meta" },
      },
    };
    const events = await collectCodexRecords([
      { type: "item.completed", item },
      { type: "item.completed", item },
    ]);
    expect(events.slice(0, -1)).toEqual([
      { type: "tool_use", tool: "mcp:docs/read", input: '{"path":"guide"}', callId: "m1" },
      { type: "capture_gap", reason: "unsupported_event", callId: "m1" },
      {
        type: "tool_result",
        tool: "mcp:docs/read",
        output: "first\nsecond",
        status: "success",
        captureTruncated: true,
        callId: "m1",
      },
    ]);
    expect(JSON.stringify(events)).not.toContain("hidden-");
  });

  it("marks structured-only MCP output instead of inventing a textual result", async () => {
    const events = await collectCodexRecords([
      {
        type: "item.completed",
        item: {
          id: "m2",
          type: "mcp_tool_call",
          server: "docs",
          tool: "read",
          arguments: {},
          status: "completed",
          result: { content: [], structured_content: { raw: "hidden-structured" } },
        },
      },
    ]);
    expect(events.filter((event) => event.type === "tool_result")).toEqual([]);
    expect(events.filter((event) => event.type === "capture_gap")).toEqual([
      { type: "capture_gap", reason: "unsupported_event", callId: "m2" },
      { type: "capture_gap", reason: "missing_tool_result", callId: "m2" },
    ]);
    expect(JSON.stringify(events)).not.toContain("hidden-structured");
  });

  it("accepts an observed empty MCP response", () => {
    expect(
      parseCodexStreamLine(
        JSON.stringify({
          type: "item.completed",
          item: {
            id: "m3",
            type: "mcp_tool_call",
            server: "docs",
            tool: "read",
            arguments: {},
            status: "completed",
            result: { content: [], structured_content: null },
          },
        }),
      ),
    ).toEqual([
      { type: "tool_use", tool: "mcp:docs/read", input: "{}", callId: "m3" },
      { type: "tool_result", tool: "mcp:docs/read", output: "", status: "success", callId: "m3" },
    ]);
  });

  it("redacts known and unknown credentials in native input and output", async () => {
    const events = await collectCodexRecords(
      [
        {
          type: "item.completed",
          item: {
            id: "safe",
            type: "command_execution",
            command: 'echo {"api_key":"unregistered-value"}',
            status: "failed",
            exit_code: 1,
            aggregated_output:
              "known-value " +
              JSON.stringify({ command: 'echo {"password":"unregistered-password"}' }),
          },
        },
      ],
      undefined,
      ["known-value"],
    );
    expect(JSON.stringify(events)).not.toContain("unregistered-");
    expect(JSON.stringify(events)).not.toContain("known-value");
    expect(events.some((event) => event.type === "tool_result")).toBe(true);
  });

  it.each([
    '{"type":"item.completed","item":',
    "null",
    '[{"raw":"hidden"}',
    JSON.stringify({ type: "future_event", raw: "hidden" }),
  ])("does not echo raw unsupported JSON (%s)", (line) => {
    expect(parseCodexStreamLine(line)).toEqual([
      { type: "capture_gap", reason: "unsupported_event" },
    ]);
  });
});
