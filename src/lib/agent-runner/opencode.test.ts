import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import type { FactoryMcpManifest } from "@/lib/factory-mcp/manifest";
import { FakeSandbox, type FakeExecCall } from "@/lib/sandbox/fake";
import { harnessPath, isOpenCodeCatalogRefresh, runnerCalls } from "./test-helpers";
import type { AgentEvent, AgentRunnerStartInput } from "./types";

import { OpenCodeRunner, openCodeGitCredentialConfig, parseOpenCodeLine } from "./opencode";

it("keeps the checkout's GitHub credential available through the isolated home", () => {
  const directory = mkdtempSync(join(tmpdir(), "wallie-opencode-git-"));
  try {
    const home = join(directory, "isolated");
    const file = join(directory, "approved .git-credentials");
    const key = "synthetic-approved-checkout-token";
    mkdirSync(home);
    writeFileSync(file, `https://x-access-token:${key}@github.com\n`, { mode: 0o600 });
    const credentialForHost = (host: string) =>
      spawnSync("git", ["credential", "fill"], {
        encoding: "utf8",
        cwd: directory,
        input: `protocol=https\nhost=${host}\n\n`,
        env: {
          ...openCodeGitCredentialConfig,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
          HOME: home,
          NODE_ENV: "test",
          PATH: process.env.PATH,
          WALLIE_GIT_CREDENTIAL_FILE: file,
        },
      });
    const approved = credentialForHost("github.com");
    expect(approved.status).toBe(0);
    expect(approved.stdout).toContain(`password=${key}`);
    const unrelated = credentialForHost("unrelated.example.test");
    expect(unrelated.status).not.toBe(0);
    expect(unrelated.stdout).not.toContain(key);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const credential = { secret: "zen-secret-key-1234567890" };
// These runs exercise the Zen key path; the recommended default model is an
// OpenRouter model that needs a provider key instead.
const ZEN_MODEL = "opencode/gpt-5.6-sol";
const toolRevisionId = "00000000-0000-4000-8000-000000000001";
const toolBearer = "opencode-approved-mcp-fixture";
const approvedMcp = {
  agentId: "00000000-0000-4000-8000-000000000002",
  servers: [
    {
      toolRevisionId,
      serverId: "00000000-0000-4000-8000-000000000003",
      serverSlug: "reference",
      revisionNumber: 2,
      endpoint: "https://reference.example.test/mcp",
      operations: ["read_item"],
      auth: { kind: "bearer", secretBindingId: "00000000-0000-4000-8000-000000000004" },
    },
  ],
} satisfies FactoryMcpManifest;

async function collectOpenCode(runner: OpenCodeRunner, input: AgentRunnerStartInput) {
  const events: AgentEvent[] = [];
  for await (const event of runner.start(input)) events.push(event);
  return events;
}

const isCatalog = ({ args }: Pick<FakeExecCall, "args">) =>
  args.some((arg) => arg.includes("opencode models "));
const isRefresh = isOpenCodeCatalogRefresh;
/** The catalog lookup that follows a run that failed before any model step. */
const isLookup = (call: Pick<FakeExecCall, "args">) => isCatalog(call) && !isRefresh(call);
/** The `opencode run` launch. Left unscripted, the catalog refresh before it succeeds silently. */
const isRun = (call: FakeExecCall) => /^(ba)?sh$/.test(call.cmd) && !isCatalog(call);
/** Runner commands other than the catalog refresh that precedes every run. */
const launches = (sandbox: FakeSandbox) => runnerCalls(sandbox).filter((call) => !isRefresh(call));

async function collectOpenCodeRecords(records: unknown[], exitCode = 0) {
  const sandbox = new FakeSandbox();
  const stream = records.map((record) => JSON.stringify(record)).join("\n");
  sandbox.scriptExec(
    isRun,
    [
      { stream: "stdout", data: stream.slice(0, 27) },
      { stream: "stdout", data: stream.slice(27) },
    ],
    { exitCode },
  );
  const events: AgentEvent[] = [];
  for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
    sandbox,
    sessionId: "tool-results",
    prompt: "p",
  }))
    events.push(event);
  return events;
}

describe("OpenCodeRunner", () => {
  it("registers only the requested dated OpenAI model in the offline benchmark configuration", async () => {
    const sandbox = new FakeSandbox();
    const modelId = "gpt-4.1-2025-04-14";
    const model = `openai/${modelId}`;
    sandbox.scriptExec("env", []);
    await collectOpenCode(
      new OpenCodeRunner({ isolatedBenchmark: true, executablePath: "/opt/opencode", model }),
      { sandbox, sessionId: "qualified-replay", prompt: "Change the local fixture" },
    );

    const configFile = harnessPath(sandbox, "config/opencode/opencode.json");
    const config = JSON.parse((await sandbox.readFile(configFile)) ?? "");
    expect(config).toMatchObject({
      enabled_providers: ["openai"],
      model,
      small_model: model,
    });
    expect(config.provider).toEqual({
      openai: {
        npm: "@ai-sdk/openai",
        options: { baseURL: "https://api.openai.com/v1" },
        whitelist: [modelId],
        models: { [modelId]: { name: modelId } },
      },
    });
    expect(sandbox.calls.some(isCatalog)).toBe(false);
    const launch = sandbox.calls.find(({ cmd }) => cmd === "env");
    expect(launch?.args.slice(-6)).toEqual([
      expect.stringContaining("OPENCODE_DISABLE_MODELS_FETCH"),
      "run",
      "--format",
      "json",
      "--model",
      model,
    ]);
  });

  it("loads the approved MCP bridge with only the selected model credential and removes its files", async () => {
    const sandbox = new FakeSandbox();
    const modelKey = "selected-provider-secret-key";
    const loadAuth = vi.fn(async () => ({
      credential,
      providerCredentials: {
        second: { secret: modelKey },
        unused: { secret: "unused-provider-secret-key" },
      },
    }));
    const loadCredentials = vi.fn(async () => new Map([[toolRevisionId, toolBearer]]));
    sandbox.scriptExec(isRun, () => {
      sandbox.files.set(harnessPath(sandbox, "wallie1.mcp.json.ready"), {
        data: Buffer.from("ready\n"),
        mode: 0o600,
      });
      return [
        {
          stream: "stdout",
          data: [
            { type: "text", part: { id: "text", messageID: "final", text: toolBearer } },
            { type: "step_finish", part: { messageID: "final", reason: "stop" } },
          ]
            .map((event) => JSON.stringify(event))
            .join("\n"),
        },
      ];
    });
    const events = await collectOpenCode(new OpenCodeRunner({ model: "second/model", loadAuth }), {
      sandbox,
      sessionId: "pinned-mcp",
      prompt: "Read the reference",
      scopedCredential: true,
      mcp: { manifest: approvedMcp, loadCredentials },
    });

    const configPath = harnessPath(sandbox, "config/opencode/opencode.json");
    const bridgePath = harnessPath(sandbox, "wallie-mcp.cjs");
    const descriptorPath = harnessPath(sandbox, "wallie1.mcp.json");
    const authPath = harnessPath(sandbox, "data/opencode/auth.json");
    expect(JSON.parse((await sandbox.readFile(configPath)) ?? "")).toEqual({
      enabled_providers: ["second"],
      mcp: {
        wallie1: { type: "local", enabled: true, command: ["node", bridgePath, descriptorPath] },
      },
      share: "disabled",
      permission: { external_directory: "allow" },
    });
    expect(JSON.parse((await sandbox.readFile(authPath)) ?? "")).toEqual({
      second: { type: "api", key: modelKey },
    });
    expect(await sandbox.readFile(descriptorPath)).toContain(toolBearer);
    expect(loadCredentials).toHaveBeenCalledAfter(loadAuth);
    const [refresh, launch] = sandbox.calls.filter(({ cmd }) => cmd === "sh");
    // The refresh can read the staged credential, so it runs in the same clean environment.
    expect(refresh?.args[1]).toMatch(
      /\nexec env -i PATH="\$PATH" .*'OPENCODE_PURE=1' OPENCODE_DISABLE_MODELS_FETCH=1 opencode models 'second' --refresh$/,
    );
    expect(refresh?.opts.env).toBeUndefined();
    expect(launch?.args[1]).toContain("opencode 'run' ");
    expect(launch?.args[1]).toContain('exec env -i PATH="$PATH"');
    expect(launch?.args[1]).toContain('WALLIE_GIT_CREDENTIAL_FILE="$HOME/.git-credentials"');
    expect(launch?.args[1]).toContain(
      `'HOME=${harnessPath(sandbox, "prompt.txt").replace(/\/prompt\.txt$/, "")}'`,
    );
    expect(launch?.args[1]).toContain("'OPENCODE_DISABLE_PROJECT_CONFIG=1'");
    expect(launch?.args[1]).toContain("'OPENCODE_PURE=1'");
    expect(launch?.opts.env).toBeUndefined();
    expect(JSON.stringify(sandbox.calls)).not.toContain(toolBearer);
    expect(JSON.stringify(sandbox.calls)).not.toContain(modelKey);
    expect(JSON.stringify(events)).not.toContain(toolBearer);
    expect(events).toContainEqual({
      type: "mcp_receipt",
      servers: [{ slug: "reference", revision: 2, operations: ["read_item"] }],
    });
    expect(events.at(-1)).toMatchObject({ type: "completion", finalOutput: "[REDACTED]" });
    expect(sandbox.calls).toContainEqual(
      expect.objectContaining({
        cmd: "rm",
        args: expect.arrayContaining([
          "--",
          configPath,
          harnessPath(sandbox, "config/opencode/AGENTS.md"),
          bridgePath,
          descriptorPath,
          `${descriptorPath}.ready`,
          authPath,
        ]),
      }),
    );
  });

  it("removes the MCP config on setup failure before launching OpenCode", async () => {
    const sandbox = new FakeSandbox();
    const runner = new OpenCodeRunner({ credential, model: ZEN_MODEL });
    await expect(
      collectOpenCode(runner, {
        sandbox,
        sessionId: "revoked-mcp",
        prompt: "Read the reference",
        scopedCredential: true,
        mcp: {
          manifest: approvedMcp,
          loadCredentials: async () => {
            throw new Error("MCP operation grant revoked");
          },
        },
      }),
    ).rejects.toThrow("MCP operation grant revoked");
    expect(sandbox.calls.some(({ cmd }) => cmd === "sh")).toBe(false);
    expect(sandbox.files.has(harnessPath(sandbox, "data/opencode/auth.json"))).toBe(false);
    expect(sandbox.calls).toContainEqual(
      expect.objectContaining({
        cmd: "rm",
        args: expect.arrayContaining(["--", harnessPath(sandbox, "config/opencode/opencode.json")]),
      }),
    );
  });

  it("fails closed when the approved MCP server cannot verify its complete tool scope", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        stream: "stdout",
        data: JSON.stringify({
          type: "step_finish",
          part: { cost: 0.01, tokens: { input: 7, output: 4 } },
        }),
      },
    ]);
    const events: AgentEvent[] = [];
    const run = async () => {
      for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
        sandbox,
        sessionId: "unverified-mcp",
        prompt: "Read the reference",
        scopedCredential: true,
        mcp: {
          manifest: approvedMcp,
          loadCredentials: async () => new Map([[toolRevisionId, toolBearer]]),
        },
      }))
        events.push(event);
    };
    await expect(run()).rejects.toMatchObject({
      name: "McpAdapterError",
      message: "An approved MCP server did not expose its complete tool scope.",
    });
    expect(events).toEqual([
      {
        type: "completion",
        taskComplete: false,
        summary: "OpenCode session ended unsuccessfully",
        usage: {
          inputTokens: 7,
          outputTokens: 4,
          provenance: "measured",
          costUsd: 0.01,
          costProvenance: "measured",
        },
      },
    ]);
    expect(sandbox.calls).toContainEqual(
      expect.objectContaining({
        cmd: "rm",
        args: expect.arrayContaining(["--", harnessPath(sandbox, "wallie1.mcp.json")]),
      }),
    );
  });

  it("preserves terminal tool snapshots in order without replaying calls or results", async () => {
    // CLI terminal ToolPart snapshots: v1 callID and the current renderer's id.
    const completed = {
      type: "tool_use",
      part: {
        id: "part-read",
        callID: "call-read",
        tool: "read",
        state: { status: "completed", input: { filePath: "README.md" }, output: "# Wallie" },
      },
    };
    const failed = {
      type: "tool_use",
      part: {
        id: "call-shell",
        tool: "bash",
        state: { status: "error", input: { command: "pnpm test" }, error: "Test failed" },
      },
    };
    const events = await collectOpenCodeRecords([
      completed,
      failed,
      completed,
      failed,
      { type: "step_start", part: { messageID: "final" } },
      { type: "text", part: { id: "final-text", messageID: "final", text: "Tests need repair." } },
      {
        type: "step_finish",
        part: { messageID: "final", reason: "stop", cost: 0, tokens: { input: 7, output: 2 } },
      },
    ]);
    expect(events).toEqual([
      { type: "tool_use", callId: "call-read", tool: "read", input: '{"filePath":"README.md"}' },
      {
        type: "tool_result",
        callId: "call-read",
        tool: "read",
        output: "# Wallie",
        status: "success",
      },
      { type: "tool_use", callId: "call-shell", tool: "bash", input: '{"command":"pnpm test"}' },
      {
        type: "tool_result",
        callId: "call-shell",
        tool: "bash",
        output: "Test failed",
        status: "error",
      },
      { type: "progress", text: "Tests need repair." },
      {
        type: "completion",
        taskComplete: true,
        summary: "OpenCode session completed",
        finalOutput: "Tests need repair.",
        usage: {
          inputTokens: 7,
          outputTokens: 2,
          provenance: "measured",
          costUsd: 0,
          costProvenance: "measured",
        },
      },
    ]);
  });

  it.each([
    { attachments: [{ type: "file", url: "data:image/png;base64,private-image" }] },
    { metadata: { truncated: true, outputPath: "/private/provider-metadata" } },
    { time: { start: 1, end: 2, compacted: 3 } },
  ])(
    "marks omitted tool material before its result and suppresses replay gaps (%j)",
    async (extra) => {
      const record = {
        type: "tool_use",
        part: {
          callID: "call-partial",
          tool: "custom-mcp-tool",
          state: { status: "completed", input: {}, output: "visible text", ...extra },
        },
      };
      const events = await collectOpenCodeRecords([record, record]);
      expect(events.slice(0, -1)).toEqual([
        { type: "tool_use", callId: "call-partial", tool: "custom-mcp-tool", input: "{}" },
        { type: "capture_gap", callId: "call-partial", reason: "unsupported_event" },
        {
          type: "tool_result",
          callId: "call-partial",
          tool: "custom-mcp-tool",
          output: "visible text",
          status: "success",
          captureTruncated: true,
        },
      ]);
      expect(JSON.stringify(events)).not.toContain("private-image");
      expect(JSON.stringify(events)).not.toContain("provider-metadata");
    },
  );

  it.each([
    { status: "completed" },
    { status: "completed", output: null },
    { status: "completed", output: { secret: "provider-envelope" } },
    { status: "error" },
    { status: "error", error: ["provider-envelope"] },
  ])(
    "labels a missing or unsupported result and retains the unresolved call (%j)",
    async (state) => {
      const events = await collectOpenCodeRecords([
        {
          type: "tool_use",
          part: {
            callID: "unfinished",
            tool: "read",
            state: { ...state, input: { path: "a.ts" } },
          },
        },
      ]);
      expect(events.slice(0, -1)).toEqual([
        { type: "tool_use", callId: "unfinished", tool: "read", input: '{"path":"a.ts"}' },
        { type: "capture_gap", callId: "unfinished", reason: "unsupported_event" },
        { type: "capture_gap", callId: "unfinished", reason: "missing_tool_result" },
      ]);
      expect(JSON.stringify(events)).not.toContain("provider-envelope");
    },
  );

  it("retains an observed result without inventing unavailable input", async () => {
    const events = await collectOpenCodeRecords([
      {
        type: "tool_use",
        part: {
          callID: "result-only",
          tool: "read",
          state: { status: "completed", output: "observed" },
        },
      },
    ]);
    expect(events.slice(0, -1)).toEqual([
      { type: "capture_gap", callId: "result-only", reason: "unsupported_event" },
      { type: "capture_gap", reason: "missing_tool_call" },
      {
        type: "tool_result",
        callId: "result-only",
        tool: "read",
        output: "observed",
        status: "success",
      },
    ]);
  });

  it("retains long result text and redacts known secrets without metadata leakage", async () => {
    const output = `${"line\n".repeat(2_000)}${credential.secret}`;
    const events = await collectOpenCodeRecords([
      {
        type: "tool_use",
        part: {
          callID: "long-result",
          tool: "bash",
          state: {
            status: "completed",
            input: { command: "pnpm test" },
            output,
            metadata: { raw: "private-metadata" },
          },
        },
      },
    ]);
    expect(events[1]).toEqual({
      type: "tool_result",
      callId: "long-result",
      tool: "bash",
      output: `${"line\n".repeat(2_000)}[REDACTED]`,
      status: "success",
    });
    expect(JSON.stringify(events)).not.toContain(credential.secret);
    expect(JSON.stringify(events)).not.toContain("private-metadata");
  });

  it.each(["cancel", "disconnect"])(
    "does not complete an unresolved call after %s",
    async (interruption) => {
      const sandbox = new FakeSandbox();
      const controller = new AbortController();
      const originalExec = sandbox.exec.bind(sandbox);
      vi.spyOn(sandbox, "exec").mockImplementation(async (cmd, args, opts) => {
        const proc = await originalExec(cmd, args, opts);
        if (cmd !== "bash") return proc;
        return {
          ...proc,
          logs: async function* () {
            yield {
              stream: "stdout",
              data: `${JSON.stringify({ type: "tool_use", part: { callID: "pending", tool: "read", state: { status: "completed", input: { path: "a.ts" } } } })}\n`,
            };
            throw new Error(`stream disconnected ${credential.secret}`);
          },
        };
      });
      const events: AgentEvent[] = [];
      const run = async () => {
        for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
          sandbox,
          sessionId: "interrupted",
          prompt: "p",
          signal: controller.signal,
        })) {
          events.push(event);
          if (interruption === "cancel" && event.type === "tool_use")
            controller.abort(new Error("attempt canceled"));
        }
      };
      await expect(run()).rejects.toThrow(
        interruption === "cancel" ? "attempt canceled" : "stream disconnected [REDACTED]",
      );
      expect(events[0]).toEqual({
        type: "tool_use",
        callId: "pending",
        tool: "read",
        input: '{"path":"a.ts"}',
      });
      expect(
        events.some((event) => event.type === "tool_result" || event.type === "completion"),
      ).toBe(false);
    },
  );

  it.each([
    { progress: [] },
    { progress: ["Inspecting the implementation", "Tests are still running"] },
  ])(
    "publishes every text part in the final stop step and retains prior activity (%j)",
    async ({ progress }) => {
      const finalParts = [
        `\n# Delivered\n\n${"Validation passed. ".repeat(1_000)}`,
        "Blocker: publication requires credentials.  \n\n",
      ];
      const records = [
        ...progress.flatMap((text, index) => [
          { type: "step_start", part: { messageID: `progress-${index}` } },
          { type: "text", part: { id: `text-${index}`, messageID: `progress-${index}`, text } },
          {
            type: "step_finish",
            part: {
              messageID: `progress-${index}`,
              reason: "tool-calls",
              tokens: { input: 10, output: 4 },
            },
          },
        ]),
        { type: "step_start", part: { messageID: "final" } },
        ...finalParts.map((text, index) => ({
          type: "text",
          part: { id: `final-${index}`, messageID: "final", text },
        })),
        // Repeated part updates must not duplicate the final response.
        { type: "text", part: { id: "final-1", messageID: "final", text: finalParts[1] } },
        {
          type: "step_finish",
          part: { messageID: "final", reason: "stop", tokens: { input: 10, output: 4 } },
        },
      ];
      const sandbox = new FakeSandbox();
      sandbox.scriptExec(isRun, [
        { stream: "stdout", data: records.map((record) => JSON.stringify(record)).join("\n") },
      ]);
      const events = [];
      for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
        sandbox,
        sessionId: "final-output",
        prompt: "p",
      }))
        events.push(event);

      expect(events.filter((event) => event.type === "progress")).toEqual([
        ...progress.map((text) => ({ type: "progress", text })),
        ...[...finalParts, finalParts[1]].map((text) => ({ type: "progress", text })),
      ]);
      expect(events.at(-1)).toEqual({
        type: "completion",
        taskComplete: true,
        summary: "OpenCode session completed",
        finalOutput: finalParts.join("\n"),
        usage: {
          inputTokens: 10 * (progress.length + 1),
          outputTokens: 4 * (progress.length + 1),
          provenance: "measured",
        },
      });
    },
  );

  it.each([
    { reason: "tool-calls", messageID: "message", hasText: true, beginsAnotherStep: false },
    { reason: "stop", messageID: undefined, hasText: true, beginsAnotherStep: false },
    { reason: "stop", messageID: "message", hasText: false, beginsAnotherStep: false },
    { reason: "stop", messageID: "message", hasText: true, beginsAnotherStep: true },
  ])(
    "does not promote partial or unidentified output to a final deliverable (%j)",
    async ({ reason, messageID, hasText, beginsAnotherStep }) => {
      const sandbox = new FakeSandbox();
      const records = [
        ...(hasText
          ? [{ type: "text", part: { id: "text", messageID, text: "Tests are still running" } }]
          : []),
        { type: "step_finish", part: { messageID, reason, tokens: { input: 3, output: 2 } } },
        ...(beginsAnotherStep ? [{ type: "step_start", part: { messageID: "next" } }] : []),
      ];
      sandbox.scriptExec(isRun, [
        { stream: "stdout", data: records.map((record) => JSON.stringify(record)).join("\n") },
      ]);
      const events = [];
      for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
        sandbox,
        sessionId: "missing-final",
        prompt: "p",
      }))
        events.push(event);
      expect(events.at(-1)).toMatchObject({
        type: "completion",
        usage: { inputTokens: 3, outputTokens: 2 },
      });
      expect(events.at(-1)).not.toHaveProperty("finalOutput");
      if (hasText) expect(events[0]).toEqual({ type: "progress", text: "Tests are still running" });
    },
  );

  it.each([0, 7])(
    "retains usage and activity when an error follows final text (exit %i)",
    async (exitCode) => {
      const sandbox = new FakeSandbox();
      const records = [
        {
          type: "text",
          part: { id: "text", messageID: "final", text: "Delivered; blocker remains" },
        },
        {
          type: "step_finish",
          part: { messageID: "final", reason: "stop", tokens: { input: 3, output: 2 } },
        },
        { type: "error", message: "Provider stopped" },
      ];
      sandbox.scriptExec(
        isRun,
        [{ stream: "stdout", data: records.map((record) => JSON.stringify(record)).join("\n") }],
        { exitCode },
      );
      const events = [];
      for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
        sandbox,
        sessionId: "error-final",
        prompt: "p",
      }))
        events.push(event);
      expect(events[0]).toEqual({ type: "progress", text: "Delivered; blocker remains" });
      expect(events[1]).toMatchObject({
        type: "completion",
        taskComplete: false,
        usage: { inputTokens: 3, outputTokens: 2 },
      });
      expect(events[1]).not.toHaveProperty("finalOutput");
      expect(events.some((event) => event.type === "completion" && event.taskComplete)).toBe(false);
      expect(events.at(-1)).toMatchObject({ type: "error" });
    },
  );

  it("requires a matching credential for the configured model provider", async () => {
    expect(() => new OpenCodeRunner({ credential: { secret: "" }, model: ZEN_MODEL })).toThrow(
      /OpenCode Zen API key/,
    );
    expect(
      () =>
        new OpenCodeRunner({
          model: "opencode-go/glm-5.3",
          credential: { secret: "zen-secret-key-1234567890" },
        }),
    ).toThrow(/API key for provider "opencode-go"/);
    expect(() => new OpenCodeRunner({ model: "gpt-5.6-sol" })).toThrow(
      /"<provider-id>\/<model-id>"/,
    );

    const runner = new OpenCodeRunner({ credential, model: ZEN_MODEL });
    expect(runner.provider).toBe("opencode");
    expect(runner.requiresSandbox).toBe(true);
    await expect(
      (async () => {
        for await (const event of runner.start({ prompt: "p", sessionId: "s" })) {
          void event;
        }
      })(),
    ).rejects.toThrow(/requires a sandbox/);
  });

  it.each(["opencode/gpt-5.6-sol", "opencode-go/glm-5.3"])(
    "blocks %s authentication when the creator is removed during prompt setup",
    async (model) => {
      const sandbox = new FakeSandbox();
      let activeMember = true;
      let beginPromptWrite!: () => void;
      const promptWriteStarted = new Promise<void>((resolve) => {
        beginPromptWrite = resolve;
      });
      let finishPromptWrite!: () => void;
      const promptWriteFinished = new Promise<void>((resolve) => {
        finishPromptWrite = resolve;
      });
      const writeFile = sandbox.writeFile.bind(sandbox);
      const write = vi.spyOn(sandbox, "writeFile").mockImplementation(async (path, data, opts) => {
        if (path.endsWith("/prompt.txt")) {
          beginPromptWrite();
          await promptWriteFinished;
        }
        await writeFile(path, data, opts);
      });
      const loadAuth = vi.fn(async () => {
        if (!activeMember) throw new Error("Session creator is no longer an active member");
        return { credential, providerCredentials: { "opencode-go": credential } };
      });
      const runner = new OpenCodeRunner({ model, loadAuth });
      const running = (async () => {
        for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "revoked" })) {
          void event;
        }
      })();

      await promptWriteStarted;
      expect(loadAuth).not.toHaveBeenCalled();
      expect(runnerCalls(sandbox)).toHaveLength(0);
      activeMember = false;
      finishPromptWrite();

      await expect(running).rejects.toThrow("Session creator is no longer an active member");
      expect(loadAuth).toHaveBeenCalledOnce();
      expect(write.mock.calls.map(([path]) => path)).toEqual([
        harnessPath(sandbox, "prompt.txt"),
        harnessPath(sandbox, "config/opencode/opencode.json"),
      ]);
      expect(sandbox.files.has(harnessPath(sandbox, "data/opencode/auth.json"))).toBe(false);
      expect(runnerCalls(sandbox)).toHaveLength(0);
    },
  );

  it.each(["opencode/gpt-5.6-sol", "opencode-go/glm-5.3"])(
    "does not fall back to eager credentials when current %s authentication is unavailable",
    async (model) => {
      const sandbox = new FakeSandbox();
      const runner = new OpenCodeRunner({
        model,
        credential,
        providerCredentials: { "opencode-go": credential },
        loadAuth: async () => ({}),
      });

      await expect(
        (async () => {
          for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "missing" })) {
            void event;
          }
        })(),
      ).rejects.toThrow(/requires an .*API key/);

      expect(sandbox.files.has(harnessPath(sandbox, "data/opencode/auth.json"))).toBe(false);
      expect(runnerCalls(sandbox)).toHaveLength(0);
    },
  );

  it("loads refreshed custom and optional Zen credentials after setup and redacts both", async () => {
    const sandbox = new FakeSandbox();
    const freshZenSecret = "fresh-zen-key-1234567890";
    const freshProviderSecret = "fresh-provider-key-1234567890";
    let currentAuth = {
      credential,
      providerCredentials: { "opencode-go": { secret: "old-provider-key-1234567890" } },
    };
    const writeFile = sandbox.writeFile.bind(sandbox);
    vi.spyOn(sandbox, "writeFile").mockImplementation(async (path, data, opts) => {
      if (path.endsWith("/prompt.txt")) {
        currentAuth = {
          credential: { secret: freshZenSecret },
          providerCredentials: { "opencode-go": { secret: freshProviderSecret } },
        };
      }
      await writeFile(path, data, opts);
    });
    sandbox.scriptExec(isRun, [
      {
        data: `${JSON.stringify({ type: "text", part: { text: `${freshZenSecret} ${freshProviderSecret}` } })}\n`,
        stream: "stdout",
      },
    ]);
    const loadAuth = vi.fn(async () => currentAuth);
    const runner = new OpenCodeRunner({
      ...currentAuth,
      model: "opencode-go/glm-5.3",
      loadAuth,
    });
    const events = [];
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "refreshed" })) {
      events.push(event);
    }

    const authPath = harnessPath(sandbox, "data/opencode/auth.json");
    expect(await sandbox.readFile(authPath)).toBe(
      `${JSON.stringify({
        opencode: { type: "api", key: freshZenSecret },
        "opencode-go": { type: "api", key: freshProviderSecret },
      })}\n`,
    );
    expect(sandbox.files.get(authPath)?.mode).toBe(0o600);
    expect(loadAuth).toHaveBeenCalledOnce();
    expect(launches(sandbox)).toHaveLength(1);
    expect(JSON.stringify(runnerCalls(sandbox))).not.toContain(freshZenSecret);
    expect(JSON.stringify(runnerCalls(sandbox))).not.toContain(freshProviderSecret);
    expect(events).toContainEqual({ type: "progress", text: "[REDACTED] [REDACTED]" });
    expect(JSON.stringify(events)).not.toContain(freshZenSecret);
    expect(JSON.stringify(events)).not.toContain(freshProviderSecret);
  });

  it("uses isolated auth, parses partial NDJSON, totals usage, and captures continuation", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data: `{"type":"text","sessionID":"native-42","part":{"text":"work`,
        stream: "stdout",
      },
      { data: `ing"}}\n{"type":"tool_use","sessionID":"native-42",`, stream: "stdout" },
      {
        data:
          `"part":{"tool":"bash","callID":"call-ls","state":{"status":"completed",` +
          `"input":{"command":"ls"},"output":"README.md"}}}\n` +
          `{"type":"step_finish","sessionID":"native-42","part":{"tokens":{"input":10,"output":4}}}\n` +
          `{"type":"step_finish","sessionID":"native-42","part":{"tokens":{"input":7,"output":3}}}`,
        stream: "stdout",
      },
    ]);

    const runner = new OpenCodeRunner({
      credential,
      model: "opencode/gpt-5.6-sol",
    });
    const events = [];
    for await (const event of runner.start({
      continueSessionId: "native-previous",
      prompt: "Implement it",
      runId: "run/1",
      sandbox,
      sessionId: "session-1",
    })) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: "progress", text: "working" },
      { type: "tool_use", tool: "bash", callId: "call-ls", input: `{"command":"ls"}` },
      {
        type: "tool_result",
        tool: "bash",
        callId: "call-ls",
        output: "README.md",
        status: "success",
      },
      {
        type: "completion",
        taskComplete: true,
        summary: "OpenCode session: native-42",
        usage: { inputTokens: 17, outputTokens: 7, provenance: "measured" },
      },
    ]);

    const authPath = harnessPath(sandbox, "data/opencode/auth.json");
    const promptPath = harnessPath(sandbox, "prompt.txt");
    expect(await sandbox.readFile(authPath)).toBe(
      `${JSON.stringify({ opencode: { type: "api", key: credential.secret } })}\n`,
    );
    expect(sandbox.files.get(authPath)?.mode).toBe(0o600);
    expect(await sandbox.readFile(promptPath)).toBe("Implement it");
    expect(sandbox.files.get(promptPath)?.mode).toBe(0o600);

    const [call] = launches(sandbox);
    expect(call.cmd).toBe("bash");
    expect(call.args[1]).toContain(
      "opencode 'run' '--format' 'json' '--model' 'opencode/gpt-5.6-sol'",
    );
    expect(call.args[1]).not.toContain("'--auto'");
    expect(call.args[1]).toContain("for managed_dir in /etc/opencode");
    expect(call.args[1]).toContain('export WALLIE_GIT_CREDENTIAL_FILE="$HOME/.git-credentials"');
    expect(call.args[1]).toContain(`export HOME='${promptPath.replace(/\/prompt\.txt$/, "")}'`);
    expect(call.args[1]).toContain("unset OPENCODE_TEST_HOME OPENCODE_TEST_MANAGED_CONFIG_DIR");
    expect(call.args[1]).toContain("'--session' 'native-previous'");
    expect(call.args[1]).toContain(`< '${promptPath}'`);
    expect(call.args.join(" ")).not.toContain(credential.secret);
    expect(call.opts.env).toMatchObject({
      CI: "1",
      XDG_DATA_HOME: harnessPath(sandbox, "data"),
      XDG_CONFIG_HOME: harnessPath(sandbox, "config"),
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_CONFIG_CONTENT: "{}",
    });
    // `opencode run` rejects every permission ask, so external directories
    // must be allowed up front inside the sandbox boundary.
    expect(
      JSON.parse(
        (await sandbox.readFile(harnessPath(sandbox, "config/opencode/opencode.json"))) ?? "",
      ),
    ).toEqual({ mcp: {}, permission: { external_directory: "allow" } });
    expect(JSON.stringify(call.opts)).not.toContain(credential.secret);
  });

  it("emits an explicit error when OpenCode exits 0 after auto-rejecting a tool permission", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data:
          `${JSON.stringify({
            type: "step_start",
            sessionID: "ses_perm_reject",
            part: { messageID: "m1" },
          })}\n` +
          `${JSON.stringify({
            type: "tool_use",
            sessionID: "ses_perm_reject",
            part: {
              id: "call-perm",
              tool: "bash",
              state: {
                status: "error",
                input: { command: "cat /etc/profile.d/*" },
                error: "The user rejected permission to use this specific tool call.",
              },
            },
          })}\n` +
          JSON.stringify({
            type: "step_finish",
            sessionID: "ses_perm_reject",
            part: {
              messageID: "m1",
              reason: "tool-calls",
              cost: 0.001,
              tokens: { input: 100, output: 12 },
            },
          }),
        stream: "stdout",
      },
    ]);

    const events = await collectOpenCode(new OpenCodeRunner({ credential, model: ZEN_MODEL }), {
      prompt: "Implement it",
      sandbox,
      sessionId: "s",
    });

    expect(events).toEqual([
      {
        type: "tool_use",
        tool: "bash",
        callId: "call-perm",
        input: '{"command":"cat /etc/profile.d/*"}',
      },
      {
        type: "tool_result",
        tool: "bash",
        callId: "call-perm",
        output: "The user rejected permission to use this specific tool call.",
        status: "error",
      },
      {
        type: "completion",
        taskComplete: false,
        summary: "OpenCode session ended unsuccessfully",
        usage: {
          inputTokens: 100,
          outputTokens: 12,
          provenance: "measured",
          costUsd: 0.001,
          costProvenance: "measured",
        },
      },
      {
        type: "error",
        message:
          'OpenCode aborted after auto-rejecting a permission request for "bash" in non-interactive mode.',
      },
    ]);
  });

  it("still completes normally if OpenCode recovers after a rejected tool permission", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data:
          `${JSON.stringify({
            type: "tool_use",
            sessionID: "ses_perm_recover",
            part: {
              id: "call-perm",
              tool: "bash",
              state: {
                status: "error",
                input: { command: "cat /etc/profile.d/*" },
                error: "The user rejected permission to use this specific tool call.",
              },
            },
          })}\n` +
          `${JSON.stringify({
            type: "step_start",
            sessionID: "ses_perm_recover",
            part: { messageID: "m2" },
          })}\n` +
          `${JSON.stringify({
            type: "text",
            sessionID: "ses_perm_recover",
            part: { id: "t1", messageID: "m2", text: "Completed deliverable." },
          })}\n` +
          JSON.stringify({
            type: "step_finish",
            sessionID: "ses_perm_recover",
            part: { messageID: "m2", reason: "stop", tokens: { input: 20, output: 5 } },
          }),
        stream: "stdout",
      },
    ]);

    const events = await collectOpenCode(new OpenCodeRunner({ credential, model: ZEN_MODEL }), {
      prompt: "Implement it",
      sandbox,
      sessionId: "s",
    });

    expect(events.at(-1)).toEqual({
      type: "completion",
      taskComplete: true,
      summary: "OpenCode session: ses_perm_recover",
      finalOutput: "Completed deliverable.",
      usage: { inputTokens: 20, outputTokens: 5, provenance: "measured" },
    });
  });

  it("includes cache reads and writes in normalized input usage", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data:
          `${JSON.stringify({ type: "step_finish", part: { tokens: { input: 10, output: 4, cache: { read: 800, write: 100 } } } })}\n` +
          JSON.stringify({
            type: "step_finish",
            part: { tokens: { input: 7, output: 3, cache: { read: 0, write: 100 } } },
          }),
        stream: "stdout",
      },
    ]);

    const runner = new OpenCodeRunner({ credential, model: "opencode/gpt-5.6-sol" });
    const events = [];
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" })) {
      events.push(event);
    }

    expect(events).toEqual([
      {
        type: "completion",
        taskComplete: true,
        summary: "OpenCode session completed",
        usage: { inputTokens: 1_017, outputTokens: 7, provenance: "measured" },
      },
    ]);
  });

  it("marks aggregate cache/token overflow unavailable", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data:
          `${JSON.stringify({ type: "step_finish", part: { tokens: { input: Number.MAX_SAFE_INTEGER, output: 1, cache: { read: 0, write: 0 } } } })}\n` +
          JSON.stringify({ type: "step_finish", part: { tokens: { input: 1, output: 1 } } }),
        stream: "stdout",
      },
    ]);

    const runner = new OpenCodeRunner({ credential, model: "opencode/gpt-5.6-sol" });
    const events = [];
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" })) {
      events.push(event);
    }

    expect(events[0]).toMatchObject({ type: "completion", taskComplete: true });
    expect(events[0]).not.toHaveProperty("usage");
  });

  it("aggregates multi-step provider costs, including an explicit zero", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data:
          `${JSON.stringify({ type: "step_finish", part: { cost: 0, tokens: { input: 0, output: 0 } } })}\n` +
          JSON.stringify({
            type: "step_finish",
            part: { cost: 0.125, tokens: { input: 5, output: 2 } },
          }),
        stream: "stdout",
      },
    ]);

    const events = [];
    for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
      prompt: "p",
      sandbox,
      sessionId: "s",
    }))
      events.push(event);

    expect(events).toEqual([
      {
        type: "completion",
        taskComplete: true,
        summary: "OpenCode session completed",
        usage: {
          inputTokens: 5,
          outputTokens: 2,
          provenance: "measured",
          costUsd: 0.125,
          costProvenance: "measured",
        },
      },
    ]);
  });

  it("omits total cost when any usage-bearing step has missing or invalid cost", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data: [
          { cost: 0.1, tokens: { input: 1, output: 1 } },
          { tokens: { input: 2, output: 3 } },
          { cost: -1, tokens: { input: 4, output: 5 } },
        ]
          .map((part) => JSON.stringify({ type: "step_finish", part }))
          .join("\n"),
        stream: "stdout",
      },
    ]);

    const events = [];
    for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
      prompt: "p",
      sandbox,
      sessionId: "s",
    }))
      events.push(event);

    expect(events).toEqual([
      {
        type: "completion",
        taskComplete: true,
        summary: "OpenCode session completed",
        usage: { inputTokens: 7, outputTokens: 9, provenance: "measured" },
      },
    ]);
  });

  it("makes the entire token total unavailable when any step is malformed", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data: [
          { tokens: { input: 10, output: 4 } },
          { tokens: { input: -1, output: 2 } },
          { tokens: { input: 3 } },
        ]
          .map((part) => JSON.stringify({ type: "step_finish", part }))
          .join("\n"),
        stream: "stdout",
      },
    ]);

    const events = [];
    for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
      prompt: "p",
      sandbox,
      sessionId: "s",
    }))
      events.push(event);

    expect(events).toEqual([
      {
        type: "completion",
        taskComplete: true,
        summary: "OpenCode session completed",
      },
    ]);
  });

  it("preserves valid usage before a later CLI failure without marking task completion", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      isRun,
      [
        {
          data: JSON.stringify({
            type: "step_finish",
            part: { cost: 0.25, tokens: { input: 10, output: 4 } },
          }),
          stream: "stdout",
        },
        { data: "provider failed", stream: "stderr" },
      ],
      { exitCode: 7 },
    );

    const events = [];
    for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
      prompt: "p",
      sandbox,
      sessionId: "s",
    }))
      events.push(event);

    expect(events).toEqual([
      {
        type: "completion",
        taskComplete: false,
        summary: "OpenCode session ended unsuccessfully",
        usage: {
          inputTokens: 10,
          outputTokens: 4,
          provenance: "measured",
          costUsd: 0.25,
          costProvenance: "measured",
        },
      },
      {
        type: "error",
        message: "opencode CLI exited with code 7: provider failed",
      },
    ]);
  });

  it("writes the custom provider key into auth.json and redacts it", async () => {
    const providerSecret = "opencode-go-secret-key-1234567890";
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data: `{"type":"text","part":{"text":"${providerSecret}"}}\n`,
        stream: "stdout",
      },
    ]);

    const runner = new OpenCodeRunner({
      model: "opencode-go/glm-5.3",
      providerCredentials: { "opencode-go": { secret: providerSecret } },
    });
    const events = [];
    for await (const event of runner.start({
      prompt: "Implement it",
      runId: "run-go",
      sandbox,
      sessionId: "session-1",
    })) {
      events.push(event);
    }

    expect(events).toContainEqual({ type: "progress", text: "[REDACTED]" });
    expect(JSON.stringify(events)).not.toContain(providerSecret);

    const authPath = harnessPath(sandbox, "data/opencode/auth.json");
    expect(await sandbox.readFile(authPath)).toBe(
      `${JSON.stringify({ "opencode-go": { type: "api", key: providerSecret } })}\n`,
    );
    expect(launches(sandbox)[0].args[1]).toContain("'--model' 'opencode-go/glm-5.3'");
    expect(JSON.stringify(runnerCalls(sandbox).map(({ opts }) => opts))).not.toContain(
      providerSecret,
    );
  });

  it("keeps the Zen entry when a custom provider model also has a Zen key", async () => {
    const providerSecret = "opencode-go-secret-key-1234567890";
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      { data: `{"type":"text","part":{"text":"ok"}}\n`, stream: "stdout" },
    ]);

    const runner = new OpenCodeRunner({
      credential,
      model: "opencode-go/glm-5.3",
      providerCredentials: { "opencode-go": { secret: providerSecret } },
    });
    for await (const event of runner.start({
      prompt: "p",
      runId: "run-both",
      sandbox,
      sessionId: "s",
    })) {
      void event;
    }

    expect(await sandbox.readFile(harnessPath(sandbox, "data/opencode/auth.json"))).toBe(
      `${JSON.stringify({
        opencode: { type: "api", key: credential.secret },
        "opencode-go": { type: "api", key: providerSecret },
      })}\n`,
    );
  });

  it("labels nonterminal snapshots and missing results without inventing successful output", () => {
    expect(
      parseOpenCodeLine(
        `{"type":"tool_use","part":{"tool":"read","state":{"status":"pending","input":{}}}}`,
      ),
    ).toEqual({
      events: [{ type: "capture_gap", reason: "unsupported_event" }],
      sessionId: undefined,
    });
    expect(
      parseOpenCodeLine(
        `{"type":"tool_use","part":{"tool":"read","state":{"status":"error","input":{"path":"x"}}}}`,
      ),
    ).toEqual({
      events: [
        { type: "tool_use", tool: "read", input: `{"path":"x"}` },
        { type: "capture_gap", reason: "unsupported_event" },
        { type: "capture_gap", reason: "missing_tool_result" },
      ],
      sessionId: undefined,
    });
  });

  it.each([
    {
      state: { status: "completed", output: "observed result" },
      status: "success",
      output: "observed result",
    },
    {
      state: { status: "error", error: "observed failure" },
      status: "error",
      output: "observed failure",
    },
    { state: { status: "completed", output: "" }, status: "success", output: "" },
  ])("captures explicit tool output with $status status", ({ state, status, output }) => {
    expect(
      parseOpenCodeLine(
        JSON.stringify({
          type: "tool_use",
          part: { callID: "call-read", tool: "read", state: { ...state, input: { path: "a.ts" } } },
        }),
      )?.events,
    ).toEqual([
      { type: "tool_use", callId: "call-read", tool: "read", input: '{"path":"a.ts"}' },
      { type: "tool_result", callId: "call-read", tool: "read", output, status },
    ]);
  });

  it("compacts bulky tool input before emitting it", () => {
    const secret = "tool-input-secret";
    const parsed = parseOpenCodeLine(
      JSON.stringify({
        type: "tool_use",
        part: {
          tool: "write",
          state: {
            status: "completed",
            input: {
              content: `${secret}${"x".repeat(20_000)}`,
              note: `${secret}${"y".repeat(20_000)}`,
              path: "src/large.ts",
            },
          },
        },
      }),
      [secret],
    );

    expect(parsed?.events).toEqual([
      {
        type: "tool_use",
        tool: "write",
        captureTruncated: true,
        input: JSON.stringify({
          note: `[REDACTED]${"y".repeat(490)}…`,
          path: "src/large.ts",
        }),
      },
      { type: "capture_gap", reason: "unsupported_event" },
      { type: "capture_gap", reason: "missing_tool_result" },
    ]);
    expect(JSON.stringify(parsed)).not.toContain(secret);
    expect(JSON.stringify(parsed)).not.toContain("x".repeat(100));

    const bounded = parseOpenCodeLine(
      JSON.stringify({
        type: "tool_use",
        part: {
          tool: "custom",
          state: {
            status: "completed",
            input: Object.fromEntries(
              Array.from({ length: 20 }, (_, index) => [`field${index}`, "z".repeat(2_000)]),
            ),
          },
        },
      }),
    );
    const boundedInput = (bounded?.events[0] as { input: string }).input;
    expect(boundedInput.length).toBeLessThanOrEqual(4_096);
    expect(boundedInput.endsWith("…[truncated]")).toBe(true);
  });

  it.each([
    {
      name: "intact strings and arrays",
      input: { note: "x".repeat(500), files: Array(20).fill("x") },
      truncated: false,
    },
    { name: "long strings", input: { note: "x".repeat(501) }, truncated: true },
    { name: "long arrays", input: { files: Array(21).fill("x") }, truncated: true },
    ...[
      "afterFullFileContent",
      "content",
      "diffString",
      "directoryTreeRoot",
      "fileText",
      "parsingResult",
    ].map((field) => ({
      name: `omitted ${field}`,
      input: { [field]: "omitted", path: "a.ts" },
      truncated: true,
    })),
    {
      name: "total payload limit",
      input: Object.fromEntries(
        Array.from({ length: 10 }, (_, index) => [`field${index}`, "x".repeat(450)]),
      ),
      truncated: true,
    },
  ])("marks actual capture loss for $name", ({ input, truncated }) => {
    const event = parseOpenCodeLine(
      JSON.stringify({
        type: "tool_use",
        part: { tool: "custom", state: { status: "completed", input } },
      }),
    )?.events[0];
    expect(event?.type).toBe("tool_use");
    if (event?.type !== "tool_use") throw new Error("Expected tool event");
    expect(event.captureTruncated).toBe(truncated ? true : undefined);
    expect(event.input.length).toBeLessThanOrEqual(4096);
  });

  it("redacts unknown credential patterns before clipping tool input", () => {
    const secret = `sk-${"a".repeat(60)}`;
    const event = parseOpenCodeLine(
      JSON.stringify({
        type: "tool_use",
        part: {
          tool: "custom",
          state: {
            status: "completed",
            input: { note: `${"x".repeat(490)} ${secret} ${"y".repeat(100)}` },
          },
        },
      }),
    )?.events[0];
    expect(event).toMatchObject({ type: "tool_use", captureTruncated: true });
    expect(JSON.stringify(event)).not.toContain("sk-");
  });

  it.each([500, 501])(
    "marks stderr clipped beyond the 500-character boundary (%i)",
    async (length) => {
      const sandbox = new FakeSandbox();
      sandbox.scriptExec(isRun, [{ data: "x".repeat(length), stream: "stderr" }], { exitCode: 1 });
      const runner = new OpenCodeRunner({ credential, model: ZEN_MODEL });
      const events = [];
      for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" }))
        events.push(event);
      expect(events).toEqual([
        {
          type: "error",
          message: `opencode CLI exited with code 1: ${"x".repeat(500)}`,
          ...(length > 500 ? { captureTruncated: true } : {}),
        },
      ]);
    },
  );

  it("redacts unknown credentials before clipping stderr", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      isRun,
      [{ data: `${"x".repeat(490)} sk-${"a".repeat(60)} ${"y".repeat(100)}`, stream: "stderr" }],
      { exitCode: 1 },
    );
    const runner = new OpenCodeRunner({ credential, model: ZEN_MODEL });
    const events = [];
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" }))
      events.push(event);
    expect(events[0]).toMatchObject({ type: "error", captureTruncated: true });
    expect(JSON.stringify(events)).not.toContain("sk-");
  });

  it("emits a useful clipped non-zero error without exposing the credential", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      isRun,
      [{ data: `${"x".repeat(600)} ${credential.secret}`, stream: "stderr" }],
      { exitCode: 9 },
    );

    const runner = new OpenCodeRunner({ credential, model: ZEN_MODEL });
    const events = [];
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" })) {
      events.push(event);
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", captureTruncated: true });
    const message = (events[0] as { message: string }).message;
    expect(message).toContain("exited with code 9");
    expect(message).not.toContain(credential.secret);
    expect(message.length).toBeLessThan(550);
  });

  it("surfaces JSON error events and redacts the credential", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data: `${JSON.stringify({ type: "error", error: { message: `bad ${credential.secret}` } })}\n`,
        stream: "stdout",
      },
    ]);

    const runner = new OpenCodeRunner({ credential, model: ZEN_MODEL });
    const events = [];
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" })) {
      events.push(event);
    }

    expect(events).toEqual([{ type: "error", message: "bad [REDACTED]" }]);
  });

  describe("model catalog refresh", () => {
    const finalStep = [
      { type: "text", part: { id: "text", messageID: "final", text: "Done" } },
      { type: "step_finish", part: { messageID: "final", reason: "stop" } },
    ]
      .map((event) => JSON.stringify(event))
      .join("\n");
    const completion = expect.objectContaining({ type: "completion", taskComplete: true });

    it("fills the run's catalog cache before OpenCode resolves the model", async () => {
      const sandbox = new FakeSandbox();
      sandbox.scriptExec(isRun, [{ data: finalStep, stream: "stdout" }]);

      const events = await collectOpenCode(
        new OpenCodeRunner({
          model: "openrouter/google/gemini-4-neon",
          providerCredentials: { openrouter: { secret: "openrouter-secret-key-1234567890" } },
        }),
        { prompt: "p", sandbox, sessionId: "s" },
      );

      expect(events).toContainEqual(completion);
      const [refresh, run] = runnerCalls(sandbox);
      // One explicit fetch, through the isolation check, home and credential of the run.
      expect(refresh?.args[1]).toMatch(
        /^set -e\n[\s\S]*Wallie requires an isolated OpenCode MCP configuration\.[\s\S]*\nOPENCODE_DISABLE_MODELS_FETCH=1 opencode models 'openrouter' --refresh$/,
      );
      const home = harnessPath(sandbox, "").replace(/\/$/, "");
      expect(refresh?.args[1]).toContain(`export HOME='${home}' TMPDIR='${home}'`);
      expect(run?.args[1]).toContain("opencode 'run' ");
      expect(refresh?.opts.env).toEqual(run?.opts.env);
      expect(refresh?.opts.env).toMatchObject({ XDG_CACHE_HOME: harnessPath(sandbox, "cache") });
      expect(refresh?.opts.cwd).toBe(sandbox.repoPath);
      expect(runnerCalls(sandbox)).toHaveLength(2);
    });

    it.each(["fails", "cannot be started"] as const)(
      "starts the run when the refresh %s",
      async (failure) => {
        const sandbox = new FakeSandbox();
        sandbox.scriptExec(isRun, [{ data: finalStep, stream: "stdout" }]);
        if (failure === "fails") {
          sandbox.scriptExec(isRefresh, [{ data: "catalog unreachable", stream: "stderr" }], {
            exitCode: 1,
          });
        } else {
          const exec = sandbox.exec.bind(sandbox);
          vi.spyOn(sandbox, "exec").mockImplementation(async (cmd, args, opts) => {
            if (isRefresh({ args })) throw new Error("sandbox command failed");
            return exec(cmd, args, opts);
          });
        }

        const events = await collectOpenCode(new OpenCodeRunner({ credential, model: ZEN_MODEL }), {
          prompt: "p",
          sandbox,
          sessionId: "s",
        });

        expect(events).toContainEqual(completion);
      },
    );

    it("stops a refresh that outlives its deadline and starts the run", async () => {
      const sandbox = new FakeSandbox();
      sandbox.scriptExec(isRun, [{ data: finalStep, stream: "stdout" }]);
      const deadline = new AbortController();
      const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
      const kill = vi.fn(async () => undefined);
      const exec = sandbox.exec.bind(sandbox);
      vi.spyOn(sandbox, "exec").mockImplementation(async (cmd, args, opts) => {
        if (!isRefresh({ args })) return exec(cmd, args, opts);
        queueMicrotask(() => deadline.abort(new Error("deadline")));
        return {
          logs: async function* () {},
          output: () => new Promise<never>(() => undefined),
          exitCode: new Promise<never>(() => undefined),
          kill,
        };
      });

      try {
        const events = await collectOpenCode(new OpenCodeRunner({ credential, model: ZEN_MODEL }), {
          prompt: "p",
          sandbox,
          sessionId: "s",
        });

        expect(events).toContainEqual(completion);
        expect(timeout).toHaveBeenCalledWith(30_000);
        expect(kill).toHaveBeenCalledWith("SIGKILL");
      } finally {
        timeout.mockRestore();
      }
    });

    it("stops the refresh and never starts OpenCode when the run is canceled", async () => {
      const sandbox = new FakeSandbox();
      const controller = new AbortController();
      const kill = vi.fn(async () => undefined);
      const exec = sandbox.exec.bind(sandbox);
      vi.spyOn(sandbox, "exec").mockImplementation(async (cmd, args, opts) => {
        if (!isRefresh({ args })) return exec(cmd, args, opts);
        queueMicrotask(() => controller.abort(new Error("run canceled")));
        return {
          logs: async function* () {},
          output: () => new Promise<never>(() => undefined),
          exitCode: new Promise<never>(() => undefined),
          kill,
        };
      });

      await expect(
        collectOpenCode(new OpenCodeRunner({ credential, model: ZEN_MODEL }), {
          prompt: "p",
          sandbox,
          sessionId: "s",
          signal: controller.signal,
        }),
      ).rejects.toThrow();
      expect(kill).toHaveBeenCalledWith("SIGKILL");
      expect(launches(sandbox)).toHaveLength(0);
    });
  });

  describe("when OpenCode fails before any model step", () => {
    // Verbatim from `opencode run --format json` 1.19.6 given a model it cannot
    // resolve: the cause is withheld, stderr is empty, and the exit code is 1.
    const opaqueFailure = `${JSON.stringify({
      type: "error",
      timestamp: 1796105046533,
      sessionID: "ses_dcfcbf9d3ffe8UhQOWNhmtY88P",
      error: {
        name: "UnknownError",
        data: {
          message: "Unexpected server error. Check server logs for details.",
          ref: "err_67071667",
        },
      },
    })}\n`;
    const configured = "openrouter/deepseek/deepseek-flash-latest";
    const alias = "openrouter/~deepseek/deepseek-flash-latest";
    const originalFailure = [
      { type: "error", message: "Unexpected server error. Check server logs for details." },
      { type: "error", message: "opencode CLI exited with code 1: (no stderr)" },
    ];

    async function failBeforeFirstStep(
      catalog: { stdout: string; exitCode?: number } | "unavailable",
      model = configured,
    ) {
      const sandbox = new FakeSandbox();
      sandbox.scriptExec(isRun, [{ data: opaqueFailure, stream: "stdout" }], { exitCode: 1 });
      if (catalog === "unavailable") {
        const exec = sandbox.exec.bind(sandbox);
        vi.spyOn(sandbox, "exec").mockImplementation(async (cmd, args, opts) => {
          if (isLookup({ args })) throw new Error("sandbox command failed");
          return exec(cmd, args, opts);
        });
      } else {
        sandbox.scriptExec(isLookup, [{ data: catalog.stdout, stream: "stdout" }], {
          exitCode: catalog.exitCode,
        });
      }
      const events = await collectOpenCode(
        new OpenCodeRunner({
          model,
          providerCredentials: { openrouter: { secret: "openrouter-secret-key-1234567890" } },
        }),
        { prompt: "p", sandbox, sessionId: "s" },
      );
      return { events, sandbox };
    }

    it("names a model the provider catalog does not list and offers its alias", async () => {
      const { events, sandbox } = await failBeforeFirstStep({
        stdout: `${alias}\nopenrouter/deepseek/deepseek-v4-flash\n`,
      });

      expect(events).toEqual([
        {
          type: "error",
          message: `OpenCode does not recognize model "${configured}". Did you mean "${alias}"?`,
        },
      ]);
      // The catalog is read through the same isolated home and credential as the run.
      const [run, models] = launches(sandbox);
      const home = harnessPath(sandbox, "").replace(/\/$/, "");
      expect(models?.args[1]).toContain(`export HOME='${home}' TMPDIR='${home}'`);
      expect(models?.args[1]).toMatch(/\nopencode models 'openrouter'$/);
      // The lookup can read the staged credential, so it passes the same isolation check.
      expect(models?.args[1]).toMatch(
        /^set -e\n[\s\S]*Wallie requires an isolated OpenCode MCP configuration\.[\s\S]*\nopencode models /,
      );
      expect(models?.opts.env).toEqual(run?.opts.env);
      expect(models?.opts.cwd).toBe(sandbox.repoPath);
    });

    it("points at the catalog when no alias matches", async () => {
      const { events } = await failBeforeFirstStep({
        stdout: "openrouter/deepseek/deepseek-v4-flash\n",
      });

      expect(events).toEqual([
        {
          type: "error",
          message: `OpenCode does not recognize model "${configured}". Choose a model that "opencode models openrouter" lists.`,
        },
      ]);
    });

    it.each([
      ["lists the model", { stdout: `${configured}\n${alias}\n` }],
      ["is empty", { stdout: "" }],
      ["fails", { stdout: `${alias}\n`, exitCode: 1 }],
      ["cannot be read", "unavailable"],
    ] as const)("keeps the original failure when the catalog %s", async (_label, catalog) => {
      const { events } = await failBeforeFirstStep(catalog);

      expect(events).toEqual(originalFailure);
    });

    it("launches an aliased model as one literal argument", async () => {
      const { events, sandbox } = await failBeforeFirstStep({ stdout: `${alias}\n` }, alias);

      expect(events).toEqual(originalFailure);
      expect(launches(sandbox)[0]?.args[1]).toContain(`'--model' '${alias}'`);
    });
  });

  it("does not start OpenCode again after the isolation check refuses the launch", async () => {
    const sandbox = new FakeSandbox();
    const refusal = "Wallie requires an isolated OpenCode MCP configuration.";
    sandbox.scriptExec(isRun, [{ data: `${refusal}\n`, stream: "stderr" }], { exitCode: 1 });
    // A catalog that omits the model must not be able to replace the refusal.
    sandbox.scriptExec(isLookup, [{ data: "opencode/other-model\n", stream: "stdout" }]);

    const events = await collectOpenCode(new OpenCodeRunner({ credential, model: ZEN_MODEL }), {
      prompt: "p",
      sandbox,
      sessionId: "s",
    });

    expect(events).toEqual([
      { type: "error", message: `opencode CLI exited with code 1: ${refusal}` },
    ]);
    expect(launches(sandbox)).toHaveLength(1);
  });

  it("stops a catalog lookup that is still running when the run is canceled", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      isRun,
      [{ data: JSON.stringify({ type: "error", message: "provider stopped" }), stream: "stdout" }],
      { exitCode: 1 },
    );
    const controller = new AbortController();
    const kill = vi.fn(async () => undefined);
    const exec = sandbox.exec.bind(sandbox);
    vi.spyOn(sandbox, "exec").mockImplementation(async (cmd, args, opts) => {
      if (!isLookup({ args })) return exec(cmd, args, opts);
      queueMicrotask(() => controller.abort(new Error("run canceled")));
      return {
        logs: async function* () {},
        output: () => new Promise<never>(() => undefined),
        exitCode: new Promise<never>(() => undefined),
        kill,
      };
    });

    await expect(
      collectOpenCode(new OpenCodeRunner({ credential, model: ZEN_MODEL }), {
        prompt: "p",
        sandbox,
        sessionId: "s",
        signal: controller.signal,
      }),
    ).rejects.toThrow();
    expect(kill).toHaveBeenCalledWith("SIGKILL");
  });

  it("does not consult the model catalog once a model step has run", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      isRun,
      [
        {
          data:
            `${JSON.stringify({ type: "step_start", part: { messageID: "m1" } })}\n` +
            JSON.stringify({ type: "error", message: "provider stopped" }),
          stream: "stdout",
        },
      ],
      { exitCode: 1 },
    );

    const events = await collectOpenCode(new OpenCodeRunner({ credential, model: ZEN_MODEL }), {
      prompt: "p",
      sandbox,
      sessionId: "s",
    });

    expect(events.at(0)).toEqual({ type: "error", message: "provider stopped" });
    expect(launches(sandbox)).toHaveLength(1);
  });

  it("delivers failed-run usage before a deferred JSON error", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data:
          `${JSON.stringify({ type: "step_finish", part: { tokens: { input: 3, output: 2 } } })}\n` +
          JSON.stringify({ type: "error", message: "provider stopped" }),
        stream: "stdout",
      },
    ]);

    const events = [];
    for await (const event of new OpenCodeRunner({ credential, model: ZEN_MODEL }).start({
      prompt: "p",
      sandbox,
      sessionId: "s",
    }))
      events.push(event);

    expect(events).toEqual([
      {
        type: "completion",
        taskComplete: false,
        summary: "OpenCode session ended unsuccessfully",
        usage: { inputTokens: 3, outputTokens: 2, provenance: "measured" },
      },
      { type: "error", message: "provider stopped" },
    ]);
  });

  it("redacts credentials echoed in text and tool input events", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data:
          `{"type":"text","part":{"text":"${credential.secret}"}}\n` +
          `{"type":"tool_use","part":{"tool":"echo","state":{"status":"completed","input":{"key":"${credential.secret}"}}}}\n`,
        stream: "stdout",
      },
    ]);

    const runner = new OpenCodeRunner({ credential, model: ZEN_MODEL });
    const events = [];
    for await (const event of runner.start({ prompt: "p", sandbox, sessionId: "s" })) {
      events.push(event);
    }

    expect(events).toContainEqual({ type: "progress", text: "[REDACTED]" });
    expect(events).toContainEqual({
      type: "tool_use",
      tool: "echo",
      input: '{"key":"[REDACTED]"}',
    });
    expect(JSON.stringify(events)).not.toContain(credential.secret);
  });

  it("redacts caller-supplied secrets from streamed output", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(isRun, [
      {
        data: `{"type":"text","part":{"text":"github-secret"}}\n`,
        stream: "stdout",
      },
    ]);

    const runner = new OpenCodeRunner({ credential, model: ZEN_MODEL });
    const events = [];
    for await (const event of runner.start({
      prompt: "p",
      sandbox,
      secrets: ["github-secret"],
      sessionId: "s",
    })) {
      events.push(event);
    }

    expect(events).toContainEqual({ type: "progress", text: "[REDACTED]" });
  });
});

describe("parseOpenCodeLine", () => {
  it.each([
    '{"type":"tool_use","private":"secret"',
    '[{"private":"secret"}]',
    '{"type":"unknown-provider-event","private":"secret"}',
    '{"type":"tool_use","part":{"tool":"read","state":{"status":"unknown","private":"secret"}}}',
    '{"type":"tool_use","part":{"state":{"status":"completed","input":{},"output":"secret"}}}',
    '{"type":"reasoning","part":{"text":"secret"}}',
    '{"type":"text","part":{"text":{"private":"secret"}}}',
  ])("marks unknown output as a metadata-only gap: %s", (line) => {
    expect(parseOpenCodeLine(line)?.events).toEqual([
      { type: "capture_gap", reason: "unsupported_event" },
    ]);
  });

  it("does not serialize an unknown error envelope", () => {
    expect(parseOpenCodeLine('{"type":"error","error":{"private":"secret"}}')?.events).toEqual([
      { type: "capture_gap", reason: "unsupported_event" },
      { type: "error", message: "OpenCode session failed." },
    ]);
  });

  it("ignores blank lines and labels malformed output without retaining it", () => {
    expect(parseOpenCodeLine("not json")).toEqual({
      events: [{ type: "capture_gap", reason: "unsupported_event" }],
    });
    expect(parseOpenCodeLine("   ")).toBeNull();
  });

  it("parses nested error messages", () => {
    expect(
      parseOpenCodeLine(
        `{"type":"error","sessionID":"s1","error":{"data":{"message":"provider unavailable"}}}`,
      ),
    ).toEqual({
      events: [{ type: "error", message: "provider unavailable" }],
      sessionId: "s1",
    });
  });

  it("parses measured per-step usage and cost without converting zero to absence", () => {
    expect(
      parseOpenCodeLine(
        JSON.stringify({
          type: "step_finish",
          part: { cost: 0, tokens: { input: 0, output: 0 } },
        }),
      ),
    ).toEqual({
      events: [],
      sessionId: undefined,
      messageId: undefined,
      step: { kind: "finish", reason: "" },
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        provenance: "measured",
        costUsd: 0,
        costProvenance: "measured",
      },
    });
  });

  it.each([
    {},
    { tokens: {} },
    { tokens: { input: 1 } },
    { tokens: { output: 1 } },
    { tokens: { input: -1, output: 1 } },
    { tokens: { input: 1, output: -1 } },
    { tokens: { input: 1.5, output: 1 } },
    { tokens: { input: Number.MAX_SAFE_INTEGER + 1, output: 1 } },
    { tokens: { input: Number.NaN, output: 1 } },
    { tokens: { input: 1, output: Number.POSITIVE_INFINITY } },
    { tokens: { input: "1", output: 1 } },
    { tokens: { input: 1, output: 1, cache: { read: -1, write: 0 } } },
    { tokens: { input: 1, output: 1, cache: { read: 0, write: 1.5 } } },
    { tokens: { input: 1, output: 1, cache: { read: Number.MAX_SAFE_INTEGER, write: 1 } } },
  ])("marks malformed or partial OpenCode token telemetry invalid: %j", (part) => {
    expect(parseOpenCodeLine(JSON.stringify({ type: "step_finish", part }))).toEqual({
      events: [],
      sessionId: undefined,
      messageId: undefined,
      step: { kind: "finish", reason: "" },
      usageInvalid: true,
    });
  });

  it.each([-0.01, Number.NaN, Number.POSITIVE_INFINITY, "0.1", null])(
    "omits invalid per-step cost %j without manufacturing zero",
    (cost) => {
      expect(
        parseOpenCodeLine(
          JSON.stringify({
            type: "step_finish",
            part: { cost, tokens: { input: 2, output: 3 } },
          }),
        ),
      ).toEqual({
        events: [],
        sessionId: undefined,
        messageId: undefined,
        step: { kind: "finish", reason: "" },
        usage: { inputTokens: 2, outputTokens: 3, provenance: "measured" },
      });
    },
  );

  it("captures session ids from event parts and top-level error messages", () => {
    expect(
      parseOpenCodeLine(`{"type":"text","part":{"sessionID":"part-session","text":"hello"}}`),
    ).toEqual({
      events: [{ type: "progress", text: "hello" }],
      sessionId: "part-session",
    });
    expect(parseOpenCodeLine(`{"type":"error","message":"failed"}`)).toEqual({
      events: [{ type: "error", message: "failed" }],
      sessionId: undefined,
    });
  });
});
