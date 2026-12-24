import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";

import { ClaudeCodeRunner } from "./claude-code";
import { OpenCodeRunner } from "./opencode";
import { PiRunner } from "./pi";
import { isOpenCodeCatalogRefresh } from "./test-helpers";
import type { AgentEvent, AgentRunner } from "./types";

const credential = { secret: "synthetic-provider-credential" };
type Step = { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown };

const providers: Record<
  "claude-code" | "opencode" | "pi",
  {
    runner: () => AgentRunner;
    /** Whether the adapter reads an explicit null cache count as "no cache use". */
    nullCacheIsZero: boolean;
    lines: (steps: Step[], reportsError: boolean) => unknown[];
  }
> = {
  "claude-code": {
    runner: () => new ClaudeCodeRunner({ credential }),
    nullCacheIsZero: true,
    // Claude reports one total for the run, so only the first step is used.
    lines: ([step], reportsError) => [
      {
        type: "result",
        subtype: reportsError ? "error_during_execution" : "success",
        result: "done",
        usage: {
          input_tokens: step?.input,
          output_tokens: step?.output,
          cache_read_input_tokens: step?.cacheRead,
          cache_creation_input_tokens: step?.cacheWrite,
        },
      },
    ],
  },
  opencode: {
    runner: () => new OpenCodeRunner({ credential, model: "opencode/model" }),
    nullCacheIsZero: true,
    lines: (steps, reportsError) => [
      ...steps.map(({ input, output, cacheRead, cacheWrite }) => ({
        type: "step_finish",
        part: {
          reason: "stop",
          tokens: { input, output, cache: { read: cacheRead, write: cacheWrite } },
        },
      })),
      ...(reportsError ? [{ type: "error", error: { message: "provider failed" } }] : []),
    ],
  },
  pi: {
    runner: () => new PiRunner({ credential }),
    nullCacheIsZero: false,
    lines: (steps) =>
      steps.map(({ input, output, cacheRead, cacheWrite }) => ({
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "done" }],
          stopReason: "stop",
          usage: { input, output, cacheRead, cacheWrite },
        },
      })),
  },
};

const count = fc.oneof(
  { weight: 12, arbitrary: fc.nat(1_000_000) },
  { weight: 1, arbitrary: fc.constant(Number.MAX_SAFE_INTEGER) },
);
const malformed = fc.constantFrom<unknown>(undefined, null, "12", -1, 1.5, 2 ** 60, true, {});
const required = fc.oneof({ weight: 12, arbitrary: count }, { weight: 1, arbitrary: malformed });
const step = fc.record({
  input: required,
  output: required,
  cacheRead: fc.oneof({ weight: 6, arbitrary: count }, { weight: 1, arbitrary: malformed }),
  cacheWrite: fc.oneof({ weight: 6, arbitrary: count }, { weight: 1, arbitrary: malformed }),
});

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Exact totals, or undefined as soon as one reported count is not a count. */
function expectedUsage(steps: Step[], nullCacheIsZero: boolean) {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const { input, output, cacheRead, cacheWrite } of steps) {
    const cache = [cacheRead, cacheWrite].map((value) =>
      value === undefined || (value === null && nullCacheIsZero) ? 0 : value,
    );
    for (const value of [input, ...cache]) {
      if (!isCount(value)) return undefined;
      inputTokens += value;
    }
    if (!isCount(output)) return undefined;
    outputTokens += output;
  }
  return isCount(inputTokens) && isCount(outputTokens) ? { inputTokens, outputTokens } : undefined;
}

describe("reported usage", () => {
  // Fix: d48bd775 (#601)
  it("is the exact sum of valid counts or absent, and a failed run reports the same usage", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("claude-code" as const, "opencode" as const, "pi" as const),
        fc.array(step, { minLength: 1, maxLength: 3 }),
        fc.constantFrom("success", "reported error", "nonzero exit"),
        async (provider, generated, requested) => {
          const { runner, lines, nullCacheIsZero } = providers[provider];
          const steps = provider === "claude-code" ? generated.slice(0, 1) : generated;
          // Pi has no error event of its own; its failures are exit codes here.
          const outcome =
            provider === "pi" && requested === "reported error" ? "nonzero exit" : requested;
          const sandbox = new FakeSandbox();
          sandbox.scriptExec(
            (call) => call.cmd === "bash" && !isOpenCodeCatalogRefresh(call),
            [
              {
                stream: "stdout",
                data: lines(steps, outcome === "reported error")
                  .map((line) => JSON.stringify(line))
                  .join("\n"),
              },
            ],
            { exitCode: outcome === "nonzero exit" ? 1 : 0 },
          );
          const events: AgentEvent[] = [];
          for await (const event of runner().start({ sandbox, sessionId: "s", prompt: "p" }))
            events.push(event);

          const completions = events.filter((event) => event.type === "completion");
          const reported = completions.flatMap(({ usage }) =>
            usage ? [{ inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }] : [],
          );
          const expected = expectedUsage(steps, nullCacheIsZero);
          expect(reported).toEqual(expected ? [expected] : []);
          expect(events.some((event) => event.type === "error")).toBe(outcome !== "success");
          for (const completion of completions)
            expect(completion.taskComplete).toBe(outcome === "success");
        },
      ),
      { numRuns: 400 },
    );
  });
});
