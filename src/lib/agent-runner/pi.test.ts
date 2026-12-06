import { describe, expect, it, vi } from "vitest";

import { unavailableMcpAdapterReason } from "@/lib/factory-mcp/adapter-readiness";
import { shellQuote } from "@/lib/sandbox/command";
import { FakeSandbox } from "@/lib/sandbox/fake";
import { harnessPath, runnerCalls } from "./test-helpers";
import type { AgentEvent } from "./types";

import { PiRunner, parsePiJsonLine } from "./pi";

// Records shaped like `pi --mode json` 1.8 output, trimmed to the fields Wallie reads.
const line = (value: unknown) => ({
  data: `${JSON.stringify(value)}\n`,
  stream: "stdout" as const,
});
const usage = (input: number, output: number, cacheRead = 0, total = 0) => ({
  input,
  output,
  cacheRead,
  cacheWrite: 0,
  totalTokens: input + output + cacheRead,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total },
});
const assistant = (
  content: unknown[],
  stopReason: string,
  messageUsage: unknown,
  extra: object = {},
) =>
  line({
    type: "message_end",
    message: { role: "assistant", content, stopReason, usage: messageUsage, ...extra },
  });

async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const collected: AgentEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

describe("PiRunner", () => {
  it("runs pi with a private agent directory and publishes only the final assistant message", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("bash", [
      line({ type: "session", version: 3, id: "pi-session-1", cwd: "/vercel/sandbox" }),
      line({ type: "agent_start" }),
      line({
        type: "message_end",
        message: { role: "user", content: [{ type: "text", text: "Plan it" }] },
      }),
      line({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Let" } }),
      assistant(
        [
          { type: "thinking", thinking: "private reasoning" },
          { type: "text", text: "Let me check." },
          { type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls" } },
        ],
        "toolUse",
        usage(100, 20, 50, 0.01),
      ),
      line({
        type: "tool_execution_start",
        toolCallId: "call_1",
        toolName: "bash",
        args: { command: "ls" },
      }),
      line({
        type: "tool_execution_update",
        toolCallId: "call_1",
        toolName: "bash",
        partialResult: {},
      }),
      line({
        type: "tool_execution_end",
        toolCallId: "call_1",
        toolName: "bash",
        result: { content: [{ type: "text", text: "README.md\n" }] },
        isError: false,
      }),
      assistant([{ type: "text", text: "# Plan\n\nShip it." }], "stop", usage(200, 30, 0, 0.02)),
      line({ type: "agent_end", messages: [] }),
      line({ type: "agent_settled", aborted: false }),
    ]);
    const loadCredential = vi.fn(async () => ({ secret: "!key$HOME" }));
    const runner = new PiRunner({
      model: "anthropic/claude-opus-4-8",
      effort: "max",
      loadCredential,
    });

    const events = await collect(runner.start({ sessionId: "s1", prompt: "Plan it", sandbox }));

    expect(events).toEqual([
      { type: "progress", text: "Let me check." },
      { type: "tool_use", tool: "bash", callId: "call_1", input: '{"command":"ls"}' },
      {
        type: "tool_result",
        tool: "bash",
        callId: "call_1",
        output: "README.md\n",
        status: "success",
      },
      { type: "progress", text: "# Plan\n\nShip it." },
      {
        type: "completion",
        taskComplete: true,
        summary: "Pi session: pi-session-1",
        finalOutput: "# Plan\n\nShip it.",
        usage: {
          inputTokens: 350,
          outputTokens: 50,
          provenance: "measured",
          costUsd: 0.03,
          costProvenance: "measured",
        },
      },
    ]);

    const agentDir = harnessPath(sandbox, "agent");
    const auth = sandbox.files.get(`${agentDir}/auth.json`);
    // Pi would run a leading "!" as a command and expand "$HOME"; the key must stay literal.
    expect(JSON.parse(auth?.data.toString() ?? "")).toEqual({
      anthropic: { type: "api_key", key: "$!key$$HOME" },
    });
    expect(auth?.mode).toBe(0o600);

    const [launch] = runnerCalls(sandbox);
    const script = launch.args[1];
    const args = [
      ...["--mode", "json", "--no-session", "--agent-dir", agentDir, "--no-approve", "--no-mcp"],
      ...["--model", "anthropic/claude-opus-4-8", "--thinking", "max"],
    ];
    expect(script).toContain(
      `exec pi ${args.map(shellQuote).join(" ")} $skills < ${shellQuote(harnessPath(sandbox, "prompt.txt"))}`,
    );
    expect(script).toContain('skills="--skill .agents/skills"');
    expect(`${script}${JSON.stringify(launch.opts.env)}`).not.toContain("!key");
    expect(launch.opts.cwd).toBe(sandbox.repoPath);
  });

  it("fails without an artifact when the last response is a provider error", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("bash", [
      line({ type: "session", id: "pi-session-2" }),
      assistant([], "error", usage(0, 0), { errorMessage: "401: invalid key secret-key" }),
      line({ type: "agent_settled", aborted: false }),
    ]);
    const runner = new PiRunner({
      model: "openai/gpt-5.6-sol",
      credential: { secret: "secret-key" },
    });

    const events = await collect(runner.start({ sessionId: "s2", prompt: "Go", sandbox }));

    // Zero placeholder usage on a failed request is unknown, so no usage is reported.
    expect(events).toEqual([{ type: "error", message: "401: invalid key [REDACTED]" }]);
  });

  it("reports no usage when a measured turn is followed by a failed response", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("bash", [
      assistant([{ type: "text", text: "Checking." }], "toolUse", usage(100, 20, 0, 0.01)),
      assistant([], "error", usage(0, 0), { errorMessage: "529 overloaded" }),
      line({ type: "agent_settled", aborted: false }),
    ]);
    const runner = new PiRunner({ credential: { secret: "zen-key" } });

    const events = await collect(runner.start({ sessionId: "s6", prompt: "Go", sandbox }));

    // The failed turn's consumption is unknown, so partial totals must not read as measured.
    expect(events).toEqual([
      { type: "progress", text: "Checking." },
      { type: "error", message: "529 overloaded" },
    ]);
  });

  it("does not publish text cut off at the output token limit and keeps its usage", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec("bash", [
      assistant([{ type: "text", text: "# Partial" }], "length", usage(10, 5)),
      line({ type: "agent_settled", aborted: false }),
    ]);
    const runner = new PiRunner({ credential: { secret: "zen-key" } });

    const events = await collect(runner.start({ sessionId: "s3", prompt: "Go", sandbox }));

    expect(events).toEqual([
      { type: "progress", text: "# Partial" },
      {
        type: "completion",
        taskComplete: false,
        summary: "Pi session ended unsuccessfully",
        usage: { inputTokens: 10, outputTokens: 5, provenance: "measured" },
      },
      { type: "error", message: "Pi stopped at the model's output token limit." },
    ]);
    expect(events.some((event) => event.type === "completion" && event.finalOutput)).toBe(false);
  });

  it("reports a nonzero exit with redacted stderr even after a successful response", async () => {
    const sandbox = new FakeSandbox();
    sandbox.scriptExec(
      "bash",
      [
        assistant([{ type: "text", text: "done" }], "stop", usage(1, 1)),
        { data: "crashed using zen-key\n", stream: "stderr" },
      ],
      { exitCode: 1 },
    );
    const runner = new PiRunner({ credential: { secret: "zen-key" } });

    const events = await collect(runner.start({ sessionId: "s4", prompt: "Go", sandbox }));

    expect(events.at(-1)).toEqual({
      type: "error",
      message: "pi CLI exited with code 1: crashed using [REDACTED]",
    });
    expect(events.some((event) => event.type === "completion" && event.taskComplete)).toBe(false);
  });

  it("rejects pinned MCP operations before setup or credential release", async () => {
    const sandbox = new FakeSandbox();
    const loadCredential = vi.fn(async () => ({ secret: "zen-key" }));
    const runner = new PiRunner({ loadCredential });
    const events = runner.start({
      sessionId: "s5",
      prompt: "Go",
      sandbox,
      scopedCredential: true,
      mcp: {
        loadCredentials: async () => new Map(),
        manifest: {
          agentId: "11111111-1111-4111-8111-111111111111",
          servers: [
            {
              toolRevisionId: "33333333-3333-4333-8333-333333333333",
              serverId: "44444444-4444-4444-8444-444444444444",
              serverSlug: "fixture",
              revisionNumber: 1,
              endpoint: "https://approved.example.test/mcp",
              operations: ["read_item"],
              auth: { kind: "none" },
            },
          ],
        },
      },
    });

    await expect(events[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      name: "McpAdapterError",
      message: unavailableMcpAdapterReason("pi"),
    });
    expect(loadCredential).not.toHaveBeenCalled();
    expect(sandbox.calls).toEqual([]);
  });

  it("rejects a model without a provider id", () => {
    expect(() => new PiRunner({ model: "gpt-5.6-sol", credential: { secret: "k" } })).toThrow(
      '"<provider-id>/<model-id>"',
    );
  });
});

describe("parsePiJsonLine", () => {
  it("records unknown events as capture gaps and maps failed tool results", () => {
    expect(parsePiJsonLine('{"type":"brand_new_event"}')?.events).toEqual([
      { type: "capture_gap", reason: "unsupported_event" },
    ]);
    expect(parsePiJsonLine("not json")?.events).toEqual([
      { type: "capture_gap", reason: "unsupported_event" },
    ]);
    expect(
      parsePiJsonLine(
        JSON.stringify({
          type: "tool_execution_end",
          toolCallId: "call_9",
          toolName: "edit",
          result: { content: [{ type: "text", text: "old text not found" }] },
          isError: true,
        }),
      )?.events,
    ).toEqual([
      {
        type: "tool_result",
        tool: "edit",
        callId: "call_9",
        output: "old text not found",
        status: "error",
      },
    ]);
  });
});
