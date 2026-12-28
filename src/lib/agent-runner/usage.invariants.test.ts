import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FakeSandbox } from "@/lib/sandbox/fake";

import { ClaudeCodeRunner } from "./claude-code";
import { OpenCodeRunner } from "./opencode";
import { PiRunner } from "./pi";
import { isOpenCodeCatalogRefresh } from "./test-helpers";
import type { AgentEvent, AgentRunner } from "./types";

const credential = { secret: "synthetic-provider-credential" };
type Counts = { input: unknown; output: unknown; cacheRead: unknown; cacheWrite: unknown };
/** One reported step, or something other than an object where its counts belong. */
type Step = Counts | { instead: unknown };

const reported = (step: Step, shape: (counts: Counts) => object) =>
  "instead" in step ? step.instead : shape(step);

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
    runner: () => new ClaudeCodeRunner({ loadCredential: async () => credential }),
    nullCacheIsZero: true,
    // Claude reports one total for the run, so it gets a single step.
    lines: (steps, reportsError) =>
      steps.map((step) => ({
        type: "result",
        subtype: reportsError ? "error_during_execution" : "success",
        result: "done",
        usage: reported(step, ({ input, output, cacheRead, cacheWrite }) => ({
          input_tokens: input,
          output_tokens: output,
          cache_read_input_tokens: cacheRead,
          cache_creation_input_tokens: cacheWrite,
        })),
      })),
  },
  opencode: {
    runner: () => new OpenCodeRunner({ credential, model: "opencode/model" }),
    nullCacheIsZero: true,
    lines: (steps, reportsError) => [
      ...steps.map((step) => ({
        type: "step_finish",
        part: {
          reason: "stop",
          tokens: reported(step, ({ input, output, cacheRead, cacheWrite }) => ({
            input,
            output,
            cache: { read: cacheRead, write: cacheWrite },
          })),
        },
      })),
      ...(reportsError ? [{ type: "error", error: { message: "provider failed" } }] : []),
    ],
  },
  pi: {
    runner: () => new PiRunner({ loadCredential: async () => credential }),
    nullCacheIsZero: false,
    lines: (steps) =>
      steps.map((step) => ({
        type: "message_end",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "done" }],
          stopReason: "stop",
          usage: reported(step, (counts) => counts),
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
const counts = fc.record({
  input: required,
  output: required,
  cacheRead: fc.oneof({ weight: 6, arbitrary: count }, { weight: 1, arbitrary: malformed }),
  cacheWrite: fc.oneof({ weight: 6, arbitrary: count }, { weight: 1, arbitrary: malformed }),
});

const step = fc.oneof(
  { weight: 9, arbitrary: counts },
  {
    weight: 1,
    arbitrary: fc.record({ instead: fc.constantFrom<unknown>(undefined, null, "12", 12, []) }),
  },
);

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Exact totals, or undefined as soon as one step has no counts or an invalid one. */
function expectedUsage(steps: Step[], nullCacheIsZero: boolean) {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const step of steps) {
    if ("instead" in step) return undefined;
    const { input, output, cacheRead, cacheWrite } = step;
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
  it("is the exact sum of valid counts, or absent when any step has none, in failed runs too", async () => {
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

          const usages = events.flatMap((event) =>
            (event.type === "completion" || event.type === "usage") && event.usage
              ? [{ inputTokens: event.usage.inputTokens, outputTokens: event.usage.outputTokens }]
              : [],
          );
          const expected = expectedUsage(steps, nullCacheIsZero);
          expect(usages).toEqual(expected ? [expected] : []);
          expect(events.some((event) => event.type === "error")).toBe(outcome !== "success");
          // A failed run ends with its error alone.
          expect(events.flatMap((event) => (event.type === "completion" ? [event] : []))).toEqual(
            outcome === "success" ? [expect.objectContaining({ taskComplete: true })] : [],
          );
        },
      ),
      { numRuns: 400 },
    );
  });
});
