import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { AGENT_EFFORT_LEVELS } from "@/lib/agent-config/contracts";
import type { SandboxLogEntry } from "@/lib/sandbox/types";

import { ClaudeCodeRunner, parseStreamJsonLine } from "./claude-code";
import {
  approvedMcp,
  collectEvents,
  findLaunch,
  sandboxAt,
  stdout,
  transport,
} from "./runner-launch.fixtures";
import type { AgentEvent, AgentRunnerStartInput } from "./types";

const SECRET = "anthropic-api-key";
const isCli = ({ args }: { args: string[] }) => args.some((arg) => /\bclaude /.test(arg));

async function runClaude(logs: SandboxLogEntry[], exitCode: number) {
  const sandbox = sandboxAt("/workspace");
  sandbox.scriptExec(isCli, logs, { exitCode });
  const outcome = await collectEvents(
    new ClaudeCodeRunner({ credential: { secret: SECRET } }),
    sandbox,
  );
  expect(outcome.error).toBeUndefined();
  return outcome.events;
}

const words = fc
  .array(fc.stringMatching(/^[a-z]{2,8}$/), { maxLength: 4, minLength: 1 })
  .map((parts) => parts.join(" "));

type Block = { event: AgentEvent; wire: Record<string, unknown> };
/** Supported content blocks, each with a call id of its own. */
const blocks = (options: fc.ArrayConstraints): fc.Arbitrary<Block[]> =>
  fc
    .array(
      fc.oneof(
        words.map((text) => ({ text })),
        fc.record({
          input: fc.dictionary(fc.constantFrom("command", "path"), words, {
            noNullPrototype: true,
          }),
          tool: fc.constantFrom("Bash", "Read", "Edit"),
        }),
      ),
      options,
    )
    .map((items) =>
      items.map((item, index): Block => {
        if ("text" in item) {
          return {
            event: { text: item.text, type: "progress" },
            wire: { text: item.text, type: "text" },
          };
        }
        const callId = `call-${index}`;
        return {
          event: { callId, input: JSON.stringify(item.input), tool: item.tool, type: "tool_use" },
          wire: { id: callId, input: item.input, name: item.tool, type: "tool_use" },
        };
      }),
    );
const assistant = (wire: unknown[]) =>
  JSON.stringify({ message: { content: wire }, session_id: "claude-session", type: "assistant" });

type Result = { failed: boolean; line: string; output: string };
const result: fc.Arbitrary<Result> = fc
  .record({
    isError: fc.constantFrom(undefined, false, false, true),
    output: words,
    subtype: fc.oneof(
      { arbitrary: fc.constant("success"), weight: 3 },
      {
        arbitrary: fc.constantFrom(
          undefined,
          "error_max_turns",
          "error_during_execution",
          "error_max_budget_usd",
        ),
        weight: 2,
      },
    ),
  })
  .map(({ isError, output, subtype }) => ({
    failed: isError === true || subtype !== "success",
    line: JSON.stringify({ is_error: isError, result: output, subtype, type: "result" }),
    output,
  }));
const activityLine = fc.oneof(
  blocks({ maxLength: 3, minLength: 1 }).map((items) => assistant(items.map(({ wire }) => wire))),
  fc.constant(JSON.stringify({ session_id: "claude-session", subtype: "init", type: "system" })),
  words,
);

describe("the Claude Code command line", () => {
  // Flags of `claude --help`, with the number of values each one takes here.
  const FLAGS: Record<string, 0 | 1> = {
    "--add-dir": 1,
    "--bare": 0,
    "--continue": 0,
    "--effort": 1,
    "--mcp-config": 1,
    "--model": 1,
    "--no-chrome": 0,
    "--no-session-persistence": 0,
    "--output-format": 1,
    "--permission-mode": 1,
    "--print": 0,
    "--resume": 1,
    "--setting-sources": 1,
    "--strict-mcp-config": 0,
    "--verbose": 0,
  };

  function parseFlags(argv: readonly string[]) {
    const flags = new Map<string, string | true>();
    const unsupported: string[] = [];
    for (let index = 0; index < argv.length; index += 1) {
      const values = FLAGS[argv[index]];
      if (values === undefined) unsupported.push(argv[index]);
      else flags.set(argv[index], values ? argv[++index] : true);
    }
    return { flags, unsupported };
  }

  const settings = fc.record(
    {
      effort: fc.constantFrom(...AGENT_EFFORT_LEVELS),
      model: fc.stringMatching(/^[a-z0-9[\].-]{1,20}$/),
    },
    { requiredKeys: [] },
  );
  const inputs: fc.Arbitrary<Partial<AgentRunnerStartInput> & { servers: number }> = fc.oneof(
    fc
      .record({ continueSessionId: fc.option(fc.uuid(), { nil: undefined }), prompt: fc.string() })
      .map((input) => ({ ...input, servers: 0 })),
    fc.integer({ max: 3, min: 1 }).map((servers) => ({ ...approvedMcp(servers), servers })),
  );

  async function launch(
    options: { effort?: (typeof AGENT_EFFORT_LEVELS)[number]; model?: string },
    input: Partial<AgentRunnerStartInput>,
  ) {
    const sandbox = sandboxAt("/workspace");
    await collectEvents(
      new ClaudeCodeRunner({ credential: { secret: SECRET }, ...options }),
      sandbox,
      input,
    );
    const started = findLaunch(sandbox.calls, "claude");
    if (!started) throw new Error("Claude Code was not launched.");
    return { ...parseFlags(started.argv), sandbox, started };
  }

  // Fix: 7b699201 (#110)
  it("has only supported flags, bypasses permission prompts, resumes by id and carries the API key", async () => {
    await fc.assert(
      fc.asyncProperty(settings, inputs, async (options, { servers, ...input }) => {
        const { flags, sandbox, started, unsupported } = await launch(options, input);
        expect(unsupported).toEqual([]);
        expect(flags.get("--permission-mode")).toBe("bypassPermissions");
        expect(flags.get("--resume")).toBe(input.continueSessionId);
        expect(flags.has("--continue")).toBe(false);
        const delivered = servers
          ? [...sandbox.files.values()].map(({ data }) => data.toString())
          : Object.entries(started.call.opts.env ?? {}).map((entry) => entry.join("="));
        expect(delivered.join("\n")).toMatch(new RegExp(`ANTHROPIC_API_KEY='?${SECRET}`));
      }),
    );
  });

  // Fix: 43b4c232 (#352)
  it("ignores ambient configuration and names no MCP server except the approved ones", async () => {
    await fc.assert(
      fc.asyncProperty(settings, inputs, async (options, { servers, ...input }) => {
        const { flags } = await launch(options, input);
        expect(flags.get("--bare")).toBe(true);
        expect(flags.get("--no-chrome")).toBe(true);
        expect(flags.get("--strict-mcp-config")).toBe(true);
        const config = JSON.parse(String(flags.get("--mcp-config") ?? "null"));
        expect(Object.keys(config?.mcpServers ?? { missing: true })).toEqual(
          Array.from({ length: servers }, (_, index) => `wallie${index + 1}`),
        );
      }),
    );
  });
});

describe("the Claude Code event stream", () => {
  // Fix: 7b699201 (#110)
  it("gives the same events however it is split into chunks and whether or not it ends with a newline", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            activityLine,
            result.map(({ line }) => line),
          ),
          { maxLength: 6 },
        ),
        fc.oneof(
          activityLine,
          result.map(({ line }) => line),
        ),
        fc.constantFrom(0, 0, 1),
        transport,
        async (lines, last, exitCode, split) => {
          const whole = [...lines, last].map((line) => ({
            data: `${line}\n`,
            stream: "stdout" as const,
          }));
          expect(await runClaude(stdout([...lines, last], split), exitCode)).toEqual(
            await runClaude(whole, exitCode),
          );
        },
      ),
    );
  });

  // Fix: de94f57a (#558)
  it("is a completed task only when a success result was seen, no result failed and the exit code is 0", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(activityLine, { maxLength: 3 }),
        fc.array(result, { maxLength: 2 }),
        fc.constantFrom(0, 0, 1, 137),
        transport,
        async (activity, results, exitCode, split) => {
          const lines = [...activity, ...results.map(({ line }) => line)];
          const events = await runClaude(stdout(lines, split), exitCode);
          const outputs = events.flatMap((event) =>
            event.type === "completion" && event.taskComplete ? [event.finalOutput] : [],
          );
          const succeeded =
            exitCode === 0 && results.length > 0 && results.every(({ failed }) => !failed);

          expect(outputs).toEqual(succeeded ? [results.at(-1)!.output] : []);
          expect(events.some((event) => event.type === "error")).toBe(!succeeded);
        },
      ),
      { numRuns: 300 },
    );
  });

  // Fix: de94f57a (#558)
  it("yields one event per non-empty text or tool block of an assistant message, in order", () => {
    fc.assert(
      fc.property(blocks({ maxLength: 8 }), (items) => {
        expect(parseStreamJsonLine(assistant(items.map(({ wire }) => wire)))).toEqual(
          items.map(({ event }) => event),
        );
      }),
    );
  });
});
